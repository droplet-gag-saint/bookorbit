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
    /** `indexed`, `unreadable` or `too-large`. */
    outcome: varchar('outcome', { length: 16 }).notNull(),
    passages: integer('passages').notNull().default(0),
    words: integer('words').notNull().default(0),
    indexedAt: timestamp('indexed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('text_search_files_book_idx').on(t.bookId),
    check('text_search_files_outcome_chk', sql`${t.outcome} in ('indexed', 'unreadable', 'too-large')`),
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
    // Must match TEXT_SEARCH_TSVECTOR in the search repository, or the planner cannot use it.
    index('text_search_passages_tsv_idx').using('gin', sql`to_tsvector('english'::regconfig, ${t.body})`),
  ],
);

/** How many passages each stemmed word appears in: the rarity the ranking weighs words by. */
export const textSearchLexemes = pgTable('text_search_lexemes', {
  lexeme: text('lexeme').primaryKey(),
  ndoc: integer('ndoc').notNull(),
});

/** Every unstemmed word of three or more letters and its passage count, for spelling suggestions. */
export const textSearchVocab = pgTable(
  'text_search_vocab',
  {
    word: text('word').primaryKey(),
    ndoc: integer('ndoc').notNull(),
  },
  (t) => [index('text_search_vocab_word_trgm_idx').using('gin', t.word.op('gin_trgm_ops'))],
);

export type TextSearchFileRow = typeof textSearchFiles.$inferSelect;
export type NewTextSearchFileRow = typeof textSearchFiles.$inferInsert;
export type NewTextSearchPassageRow = typeof textSearchPassages.$inferInsert;
