import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, pgTable, primaryKey, smallint, text, timestamp, varchar } from 'drizzle-orm/pg-core';

/**
 * One row per book file the full-text index has read, indexed or not, so the indexer can tell a file
 * it has already seen from a new or changed one without reading it again.
 *
 * `file_id` is a `book_files` id without a foreign key on purpose. The shared word counts have to come
 * down by the words of every file that leaves, which takes too long to do inside a delete of a whole
 * library. The rows of a deleted file stay until the indexer's next check takes them out, counts
 * included; until then no search returns them, as every search joins the books that exist.
 */
export const textSearchFiles = pgTable(
  'text_search_files',
  {
    fileId: integer('file_id').primaryKey(),
    bookId: integer('book_id').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    mtime: timestamp('mtime', { withTimezone: true }),
    /** The passage rules the file was read under; a newer version reads every file again. */
    indexVersion: smallint('index_version').notNull(),
    /** `indexed`, `unreadable`, `too-large`, or `scanned`: a PDF of pictures, which has no text until it is recognised. */
    outcome: varchar('outcome', { length: 16 }).notNull(),
    /** Pages of a PDF, so text recognition knows when it has read them all. */
    pages: integer('pages'),
    passages: integer('passages').notNull().default(0),
    words: integer('words').notNull().default(0),
    indexedAt: timestamp('indexed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('text_search_files_book_idx').on(t.bookId),
    check('text_search_files_outcome_chk', sql`${t.outcome} in ('indexed', 'unreadable', 'too-large', 'scanned')`),
  ],
);

/**
 * About 250 words of one file, never crossing a section: a spine item, or a page of a PDF. `startCp`
 * and `endCp` are code point offsets into the section's collapsed text, and `cfi` is the same span as
 * a range CFI the reader opens; a PDF passage has none and opens at its page.
 */
export const textSearchPassages = pgTable(
  'text_search_passages',
  {
    fileId: integer('file_id')
      .notNull()
      .references(() => textSearchFiles.fileId, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    bookId: integer('book_id').notNull(),
    section: integer('section').notNull(),
    startCp: integer('start_cp').notNull(),
    endCp: integer('end_cp').notNull(),
    words: integer('words').notNull(),
    chapterTitle: text('chapter_title'),
    cfi: text('cfi'),
    body: text('body').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.fileId, t.seq] }),
    index('text_search_passages_book_idx').on(t.bookId),
    // Must match TSVECTOR in the search repository, or the planner cannot use it. Words are kept whole, without
    // accents and in no particular language; `bookorbit_text` is created with the Postgres extensions.
    index('text_search_passages_tsv_idx').using('gin', sql`to_tsvector('public.bookorbit_text'::regconfig, ${t.body})`),
  ],
);

/** Every word in the passages, lowercase and without accents, and how many passages hold it: for ranking, word forms and spelling. */
export const textSearchWords = pgTable(
  'text_search_words',
  {
    word: text('word').primaryKey(),
    ndoc: integer('ndoc').notNull(),
  },
  (t) => [index('text_search_words_trgm_idx').using('gin', t.word.op('gin_trgm_ops'))],
);

/** Text recognised on the pages of scanned PDFs, kept so a restart or a new index version never reads them twice. */
export const textSearchOcrPages = pgTable(
  'text_search_ocr_pages',
  {
    fileId: integer('file_id').notNull(),
    /** Counted from 1. */
    page: integer('page').notNull(),
    /** The file's size when the page was read: text of a replaced file is not used. */
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    text: text('text').notNull(),
  },
  (t) => [primaryKey({ columns: [t.fileId, t.page] })],
);

export type TextSearchFileRow = typeof textSearchFiles.$inferSelect;
export type NewTextSearchFileRow = typeof textSearchFiles.$inferInsert;
export type NewTextSearchPassageRow = typeof textSearchPassages.$inferInsert;
