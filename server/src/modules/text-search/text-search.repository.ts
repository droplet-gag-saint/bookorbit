import { Inject, Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

import { DB } from '../../db';
import * as schema from '../../db/schema';
import type { TsQueryText } from './query/tsquery';
import type { VocabCandidate } from './query/corrections';

type Db = NodePgDatabase<typeof schema>;
export type SearchTx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The indexed expression, written exactly as the GIN index is, or the planner cannot use the index. */
const TSVECTOR = sql.raw(`to_tsvector('english'::regconfig, p.body)`);
const HIGHLIGHT_START = '\u0002';
const HIGHLIGHT_STOP = '\u0003';
const HEADLINE_OPTIONS = `StartSel=${HIGHLIGHT_START}, StopSel=${HIGHLIGHT_STOP}, MaxWords=35, MinWords=15, ShortWord=3, MaxFragments=2, FragmentDelimiter=" … "`;
/** A search that takes longer than this is cut off rather than holding a connection. */
const STATEMENT_TIMEOUT_MS = 10_000;
/** Passages ranked for one book when results are grouped by book. */
const CANDIDATES_PER_BOOK = 3;
const TRIGRAM_THRESHOLD = 0.25;
/** Passages with some form of a word that are looked through for the word exactly as spelled. */
const SPELLING_CHECK_PASSAGES = 200;

/** One way a passage can match, worth `weight` towards its coverage when it does. */
export interface SearchBranch {
  tsquery: TsQueryText;
  weight: number;
}

export interface StageQuery {
  branches: SearchBranch[];
  /** `sum`: a passage's coverage adds up every branch it matches. `max`: only its best one counts. */
  combine: 'sum' | 'max';
  rankQuery: TsQueryText;
  highlightQuery: TsQueryText;
  /** How many of the best candidates are parsed again and ranked by word nearness; more when the page needs more. */
  rerank: number;
  group: 'book' | 'passage';
  limit: number;
  offset: number;
  /** Who may see what, over `books`. */
  visible: SQL | undefined;
  libraryIds: number[];
  bookIds: number[];
}

export interface StageRow {
  fileId: number;
  format: string;
  seq: number;
  bookId: number;
  matchCount: number;
  score: number;
  total: number;
  section: number;
  chapterTitle: string | null;
  cfi: string | null;
  snippet: string;
}

function intList(ids: readonly number[]): SQL {
  return sql.join(
    ids.map((id) => sql`${id}::int`),
    sql`, `,
  );
}

/** Escapes a snippet for HTML and turns the highlight markers into `<mark>` tags: the only markup it carries. */
export function snippetHtml(raw: string | null): string {
  if (!raw) return '';
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll(HIGHLIGHT_START, '<mark>')
    .replaceAll(HIGHLIGHT_STOP, '</mark>');
}

@Injectable()
export class TextSearchRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Runs a whole search in one read-only transaction with a time limit. */
  async read<T>(work: (tx: SearchTx) => Promise<T>): Promise<T> {
    return await this.db.transaction(
      async (tx) => {
        await tx.execute(
          sql`select set_config('statement_timeout', ${String(STATEMENT_TIMEOUT_MS)}, true), set_config('pg_trgm.similarity_threshold', ${String(TRIGRAM_THRESHOLD)}, true)`,
        );
        return await work(tx);
      },
      { accessMode: 'read only' },
    );
  }

  /** Each word or phrase as Postgres' own English tsquery text, in order: empty for a stop word. */
  async toTsQueries(tx: SearchTx, words: readonly string[]): Promise<TsQueryText[]> {
    if (words.length === 0) return [];
    const result = await tx.execute<{ q: string }>(
      sql`select phraseto_tsquery('english'::regconfig, w)::text as q from unnest(array[${sql.join(
        words.map((word) => sql`${word}::text`),
        sql`, `,
      )}]) with ordinality t(w, i) order by i`,
    );
    return result.rows.map((row) => row.q);
  }

  async lexemeCounts(tx: SearchTx, lexemes: readonly string[]): Promise<Map<string, number>> {
    if (lexemes.length === 0) return new Map();
    const result = await tx.execute<{ lexeme: string; ndoc: number }>(
      sql`select lexeme, ndoc from text_search_lexemes where lexeme in (${sql.join(
        lexemes.map((lexeme) => sql`${lexeme}`),
        sql`, `,
      )})`,
    );
    return new Map(result.rows.map((row) => [row.lexeme, Number(row.ndoc)]));
  }

  async totalPassages(tx: SearchTx): Promise<number> {
    const result = await tx.execute<{ n: number }>(sql`select coalesce(sum(passages), 0)::int as n from text_search_files`);
    return Number(result.rows[0]?.n ?? 0);
  }

  /** Words in the books that look like `word`, by trigram similarity. */
  async vocabCandidates(tx: SearchTx, word: string): Promise<VocabCandidate[]> {
    const result = await tx.execute<{ word: string; ndoc: number }>(
      sql`select word, ndoc from text_search_vocab where word % ${word} and word <> ${word} order by similarity(word, ${word}) desc limit 50`,
    );
    return result.rows.map((row) => ({ word: row.word, ndoc: Number(row.ndoc) }));
  }

  /** Whether a passage the user can see matches. */
  async anyVisible(tx: SearchTx, tsquery: TsQueryText, visible: SQL | undefined): Promise<boolean> {
    const result = await tx.execute<{ found: boolean }>(sql`select exists (${this.visiblePassages(tsquery, visible)}) as found`);
    return result.rows[0]?.found === true;
  }

  /**
   * Whether a passage the user can see holds `word` spelled exactly so. `tsquery` is the word's own, which
   * also finds its other forms; a stop word has none, and is in every book.
   */
  async spelledInVisible(tx: SearchTx, word: string, tsquery: TsQueryText, visible: SQL | undefined): Promise<boolean> {
    if (!tsquery) return true;
    const result = await tx.execute<{ found: boolean }>(sql`
      with some_form as materialized (${this.visiblePassages(tsquery, visible)} limit ${SPELLING_CHECK_PASSAGES})
      select exists (
        select 1 from some_form join text_search_passages p using (file_id, seq)
        where to_tsvector('simple'::regconfig, p.body) @@ phraseto_tsquery('simple'::regconfig, ${word}::text)) as found`);
    return result.rows[0]?.found === true;
  }

  private visiblePassages(tsquery: TsQueryText, visible: SQL | undefined): SQL {
    return sql`
      select p.file_id, p.seq from text_search_passages p
      join books on books.id = p.book_id
      join libraries l on l.id = books.library_id and l.full_text_search
      where ${TSVECTOR} @@ ${tsquery}::tsquery${visible ? sql` and ${visible}` : sql``}`;
  }

  /**
   * One stage of a search. Candidates and their coverage come from the GIN index alone; only the best
   * `rerank` of them, at most three a book when grouping by book, are parsed again for `ts_rank_cd`.
   */
  async runStage(tx: SearchTx, stage: StageQuery): Promise<StageRow[]> {
    const bookFilter = stage.bookIds.length > 0 ? sql` and p.book_id in (${intList(stage.bookIds)})` : sql``;
    const arms = sql.join(
      stage.branches.map(
        (branch) =>
          sql`select p.file_id, p.seq, p.book_id, ${branch.weight}::float8 as w from text_search_passages p where ${TSVECTOR} @@ ${branch.tsquery}::tsquery${bookFilter}`,
      ),
      sql` union all `,
    );
    const libraryFilter = stage.libraryIds.length > 0 ? sql` and books.library_id in (${intList(stage.libraryIds)})` : sql``;
    const visible = stage.visible ? sql` and ${stage.visible}` : sql``;
    const combine = stage.combine === 'max' ? sql.raw('max') : sql.raw('sum');
    // Enough candidates for every row the page needs, or later pages of a long result list come up empty.
    const wanted = stage.offset + stage.limit;
    const candidates = Math.max(stage.rerank, stage.group === 'book' ? wanted * CANDIDATES_PER_BOOK : wanted);
    const perBook = stage.group === 'book' ? CANDIDATES_PER_BOOK : candidates;
    const ranked =
      stage.group === 'passage'
        ? sql`select file_id, seq, book_id, 1 as match_count, score from scored`
        : sql`select distinct on (book_id) file_id, seq, book_id, book_n as match_count, score from scored order by book_id, score desc, file_id, seq`;
    const total = stage.group === 'passage' ? sql`select count(*) from cov` : sql`select count(distinct book_id) from cov`;

    const result = await tx.execute<{
      file_id: number;
      format: string | null;
      seq: number;
      book_id: number;
      match_count: number;
      score: number;
      total: number;
      section: number;
      chapter_title: string | null;
      cfi: string | null;
      snippet: string | null;
    }>(sql`
      with hits as (${arms}),
      cov as (
        select h.file_id, h.seq, h.book_id, ${combine}(h.w) as coverage
        from hits h
        join books on books.id = h.book_id
        join libraries l on l.id = books.library_id and l.full_text_search
        -- A missing book keeps its passages, so it is searchable again the moment its file comes back.
        where books.status = 'present'${libraryFilter}${visible}
        group by h.file_id, h.seq, h.book_id),
      dens as (
        select c.*, count(*) over (partition by book_id) as book_n,
               row_number() over (partition by book_id order by coverage desc, file_id, seq) as rn
        from cov c),
      -- A few candidates a book, so one book with a hundred matching passages cannot take every rerank slot.
      cand as (
        select * from dens where rn <= ${perBook}
        order by coverage + 0.1 * ln(1 + book_n) desc, file_id, seq
        limit ${candidates}),
      scored as (
        select c.file_id, c.seq, c.book_id, c.book_n, c.coverage + ts_rank_cd(${TSVECTOR}, ${stage.rankQuery}::tsquery) as score
        from cand c join text_search_passages p using (file_id, seq)),
      page as (
        select * from (${ranked}) r
        order by score desc, book_id, file_id, seq
        limit ${stage.limit} offset ${stage.offset})
      select page.file_id, page.seq, page.book_id, page.match_count::int as match_count, page.score::float8 as score,
             (${total})::int as total, p.section, p.chapter_title, p.cfi, f.format,
             ts_headline('english'::regconfig, p.body, ${stage.highlightQuery}::tsquery, ${HEADLINE_OPTIONS}) as snippet
      from page join text_search_passages p using (file_id, seq) join book_files f on f.id = page.file_id
      order by page.score desc, page.book_id, page.file_id, page.seq`);

    return result.rows.map((row) => ({
      fileId: Number(row.file_id),
      format: row.format ?? 'epub',
      seq: Number(row.seq),
      bookId: Number(row.book_id),
      matchCount: Number(row.match_count),
      score: Number(row.score),
      total: Number(row.total),
      section: Number(row.section),
      chapterTitle: row.chapter_title,
      cfi: row.cfi,
      snippet: snippetHtml(row.snippet),
    }));
  }

  /** Libraries with full-text search on. */
  async enabledLibraryIds(): Promise<number[]> {
    const result = await this.db.execute<{ id: number }>(sql`select id from libraries where full_text_search order by id`);
    return result.rows.map((row) => Number(row.id));
  }
}
