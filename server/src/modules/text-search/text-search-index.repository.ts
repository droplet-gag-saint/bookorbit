import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, not, or, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import {
  bookFiles,
  bookMetadata,
  books,
  libraries,
  textSearchFiles,
  textSearchPassages,
  type NewTextSearchFileRow,
  type NewTextSearchPassageRow,
} from '../../db/schema';
import { TEXT_SEARCH_FORMATS } from './text-search.constants';

type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Rows per insert: ten columns each, well under Postgres' limit on bound parameters. */
const INSERT_BATCH = 500;
/** One writer at a time keeps the word counts in step with the passages. */
const STATS_LOCK = sql`select pg_advisory_xact_lock(7461, 1)`;

export interface TextSearchFile {
  id: number;
  bookId: number;
  libraryId: number;
  /** The book's title, or its file name when it has none, for showing what is being read. */
  title: string;
  absolutePath: string;
  sizeBytes: number | null;
  mtime: Date | null;
  format: string | null;
  /** The file's library has full-text search turned on. */
  enabled: boolean;
}

export interface LibraryIndexCounts {
  libraryId: number;
  files: number;
  indexed: number;
  failed: number;
  passages: number;
  lastIndexedAt: Date | null;
}

/** A file to read and the library it belongs to, so the queue can say how much each library has waiting. */
export interface QueuedFile {
  id: number;
  libraryId: number;
}

/** Bytes on disk: the passages with their search index, and everything else the index keeps. */
export interface IndexSizes {
  passages: number;
  other: number;
}

const FORMAT_ORDER = sql.raw(`array[${TEXT_SEARCH_FORMATS.map((format) => `'${format}'`).join(', ')}]::text[]`);

/** No other content file of the same book is in a better format, or in the same one with a lower id. */
const bestOfItsBook = sql`not exists (
  select 1 from book_files better
  where better.book_id = ${bookFiles.bookId} and better.role = 'content' and better.id <> ${bookFiles.id}
    and (array_position(${FORMAT_ORDER}, better.format::text), better.id)
      < (array_position(${FORMAT_ORDER}, ${bookFiles.format}::text), ${bookFiles.id}))`;

/** The file rows the index covers: book content in a format it reads, one file a book. */
const eligible = and(eq(bookFiles.role, 'content'), inArray(bookFiles.format, [...TEXT_SEARCH_FORMATS]), bestOfItsBook)!;

@Injectable()
export class TextSearchIndexRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async findFile(fileId: number): Promise<TextSearchFile | null> {
    const [row] = await this.db
      .select({
        id: bookFiles.id,
        bookId: bookFiles.bookId,
        libraryId: books.libraryId,
        title: sql<string>`coalesce(nullif(${bookMetadata.title}, ''), regexp_replace(${bookFiles.absolutePath}, '^.*/', ''))`,
        absolutePath: bookFiles.absolutePath,
        sizeBytes: bookFiles.sizeBytes,
        mtime: bookFiles.mtime,
        format: bookFiles.format,
        enabled: libraries.fullTextSearch,
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraries, eq(libraries.id, books.libraryId))
      .leftJoin(bookMetadata, eq(bookMetadata.bookId, books.id))
      .where(and(eq(bookFiles.id, fileId), eligible))
      .limit(1);
    return row ?? null;
  }

  /**
   * Files in libraries with full-text search on that have no row under the current rules, or whose
   * bytes or book changed since they were read, in file order. A missing book waits until it is back. `among` narrows it to those files.
   */
  async staleFiles(indexVersion: number, afterFileId: number, limit: number, among?: readonly number[]): Promise<QueuedFile[]> {
    if (among?.length === 0) return [];
    return this.db
      .select({ id: bookFiles.id, libraryId: books.libraryId })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraries, and(eq(libraries.id, books.libraryId), eq(libraries.fullTextSearch, true)))
      .leftJoin(textSearchFiles, eq(textSearchFiles.fileId, bookFiles.id))
      .where(
        and(
          eligible,
          eq(books.status, 'present'),
          gt(bookFiles.id, afterFileId),
          among ? inArray(bookFiles.id, [...among]) : undefined,
          or(
            isNull(textSearchFiles.fileId),
            ne(textSearchFiles.indexVersion, indexVersion),
            ne(textSearchFiles.bookId, bookFiles.bookId),
            sql`${textSearchFiles.sizeBytes} is distinct from ${bookFiles.sizeBytes}`,
            sql`${textSearchFiles.mtime} is distinct from ${bookFiles.mtime}`,
          ),
        ),
      )
      .orderBy(asc(bookFiles.id))
      .limit(limit);
  }

  /**
   * Indexed files that no longer belong: they were deleted, their library turned full-text search off,
   * they changed format or role, or their book gained a file in a better format.
   */
  async unwantedFileIds(afterFileId: number, limit: number): Promise<number[]> {
    const rows = await this.db
      .select({ id: textSearchFiles.fileId })
      .from(textSearchFiles)
      .leftJoin(bookFiles, eq(bookFiles.id, textSearchFiles.fileId))
      .leftJoin(books, eq(books.id, bookFiles.bookId))
      .leftJoin(libraries, eq(libraries.id, books.libraryId))
      .where(and(gt(textSearchFiles.fileId, afterFileId), or(isNull(libraries.id), eq(libraries.fullTextSearch, false), not(eligible))))
      .orderBy(asc(textSearchFiles.fileId))
      .limit(limit);
    return rows.map((row) => row.id);
  }

  async fileIdsOfBooks(bookIds: readonly number[]): Promise<number[]> {
    if (bookIds.length === 0) return [];
    const rows = await this.db
      .select({ id: bookFiles.id })
      .from(bookFiles)
      .where(and(inArray(bookFiles.bookId, [...bookIds]), eligible));
    return rows.map((row) => row.id);
  }

  /** Replaces everything indexed for one file, word counts included, in one transaction. */
  async replaceFile(file: NewTextSearchFileRow, passages: readonly NewTextSearchPassageRow[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(STATS_LOCK);
      await this.subtractCounts(tx, file.fileId);
      await tx.delete(textSearchPassages).where(eq(textSearchPassages.fileId, file.fileId));
      await tx
        .insert(textSearchFiles)
        .values(file)
        .onConflictDoUpdate({ target: textSearchFiles.fileId, set: { ...file, indexedAt: new Date() } });
      for (let from = 0; from < passages.length; from += INSERT_BATCH) {
        await tx.insert(textSearchPassages).values(passages.slice(from, from + INSERT_BATCH));
      }
      await this.addCounts(tx, file.fileId);
    });
  }

  async removeFile(fileId: number): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.execute(STATS_LOCK);
      await this.subtractCounts(tx, fileId);
      await tx.delete(textSearchFiles).where(eq(textSearchFiles.fileId, fileId));
    });
  }

  /**
   * Per library: files the index covers, how many are indexed or could not be read, and their passages.
   * A missing book counts only when it was indexed before it went missing.
   */
  async libraryCounts(): Promise<LibraryIndexCounts[]> {
    const rows = await this.db
      .select({
        libraryId: books.libraryId,
        files: sql<number>`count(*)::int`,
        indexed: sql<number>`count(*) filter (where ${textSearchFiles.outcome} in ('indexed', 'too-large'))::int`,
        failed: sql<number>`count(*) filter (where ${textSearchFiles.outcome} = 'unreadable')::int`,
        passages: sql<number>`coalesce(sum(${textSearchFiles.passages}), 0)::int`,
        lastIndexedAt: sql<Date | null>`max(${textSearchFiles.indexedAt})`.mapWith((value: string | Date) => new Date(value)),
      })
      .from(bookFiles)
      .innerJoin(books, eq(books.id, bookFiles.bookId))
      .innerJoin(libraries, and(eq(libraries.id, books.libraryId), eq(libraries.fullTextSearch, true)))
      .leftJoin(textSearchFiles, eq(textSearchFiles.fileId, bookFiles.id))
      .where(and(eligible, or(eq(books.status, 'present'), isNotNull(textSearchFiles.fileId))))
      .groupBy(books.libraryId);
    return rows;
  }

  /**
   * What the index takes on disk, from the relation sizes Postgres keeps, so it costs nothing to ask.
   * Space freed by removed passages stays counted until Postgres reuses it.
   */
  async sizes(): Promise<IndexSizes> {
    const result = await this.db.execute<{ passages: string; other: string }>(sql`
      select pg_total_relation_size('text_search_passages')::bigint as passages,
        (pg_total_relation_size('text_search_files') + pg_total_relation_size('text_search_lexemes')
          + pg_total_relation_size('text_search_vocab'))::bigint as other`);
    const row = result.rows[0];
    return { passages: Number(row?.passages ?? 0), other: Number(row?.other ?? 0) };
  }

  // ts_stat takes the text of a query, so the file id is written into it; it is always an integer.
  private fileTsStat(fileId: number, vector: 'english' | 'simple'): ReturnType<typeof sql.raw> {
    if (!Number.isSafeInteger(fileId)) throw new TypeError('file id must be an integer');
    const filter = vector === 'simple' ? ` where word ~ '^[[:alpha:]]{3,}$'` : '';
    return sql.raw(
      `select word, ndoc from ts_stat('select to_tsvector(''${vector}''::regconfig, body) from text_search_passages where file_id = ${fileId}')${filter}`,
    );
  }

  private async addCounts(tx: Tx, fileId: number): Promise<void> {
    await tx.execute(sql`
      insert into text_search_lexemes (lexeme, ndoc) ${this.fileTsStat(fileId, 'english')}
      on conflict (lexeme) do update set ndoc = text_search_lexemes.ndoc + excluded.ndoc`);
    await tx.execute(sql`
      insert into text_search_vocab (word, ndoc) ${this.fileTsStat(fileId, 'simple')}
      on conflict (word) do update set ndoc = text_search_vocab.ndoc + excluded.ndoc`);
  }

  private async subtractCounts(tx: Tx, fileId: number): Promise<void> {
    await tx.execute(sql`
      with s as (${this.fileTsStat(fileId, 'english')})
      update text_search_lexemes t set ndoc = t.ndoc - s.ndoc from s where t.lexeme = s.word`);
    await tx.execute(sql`
      delete from text_search_lexemes where ndoc <= 0 and lexeme in (select word from (${this.fileTsStat(fileId, 'english')}) s)`);
    await tx.execute(sql`
      with s as (${this.fileTsStat(fileId, 'simple')})
      update text_search_vocab t set ndoc = t.ndoc - s.ndoc from s where t.word = s.word`);
    await tx.execute(sql`
      delete from text_search_vocab where ndoc <= 0 and word in (select word from (${this.fileTsStat(fileId, 'simple')}) s)`);
  }
}
