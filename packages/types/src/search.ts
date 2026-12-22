import type { AuthorSummary } from "./author";
import type { BookCard } from "./book";
import type { SeriesSummary } from "./series";

export type GlobalSearchMatchField = "title" | "author" | "series" | "narrator" | "name";

export type GlobalSearchHit<T> = {
  item: T;
  matchedField: GlobalSearchMatchField;
  matchedText: string | null;
};

export type GlobalSearchSection<T> = {
  items: GlobalSearchHit<T>[];
  total: number;
};

export type GlobalSearchResponse = {
  query: string;
  books: GlobalSearchSection<BookCard>;
  authors: GlobalSearchSection<AuthorSummary>;
  series: GlobalSearchSection<SeriesSummary>;
};

export type TextSearchGroup = "book" | "passage";

/** A passage of a book's text that matched a full-text search. */
export type TextSearchHit = {
  /** `<fileId>:<seq>`: the passage's place in its file, stable until the file is indexed again. */
  passageId: string;
  bookId: number;
  fileId: number;
  /** The file's format, for opening it in the reader. */
  format: string;
  book: BookCard;
  /** Zero-based index of the passage's section: its spine item, or for a PDF its page. */
  section: number;
  chapterTitle: string | null;
  /** HTML-escaped text with the matched words in `<mark>` tags, and no other markup. */
  snippet: string;
  /** The passage as an EPUB CFI range, for opening the reader there; null for a PDF, which opens at its page. */
  cfi: string | null;
  /** Passages in this book that matched, when grouped by book; 1 otherwise. */
  matchCount: number;
  score: number;
};

export type TextSearchResponse = {
  query: string;
  group: TextSearchGroup;
  /** Matching books when grouped by book, matching passages otherwise. */
  total: number;
  tookMs: number;
  hits: TextSearchHit[];
  /** Words found in no book, each with the spellings searched in its place. */
  corrections: Record<string, string[]>;
  /** At least one library the user can see has full-text search on. */
  available: boolean;
};

/** How far the full-text index has got in one library. */
export type TextSearchLibraryStatus = {
  libraryId: number;
  /** Book files the index covers: EPUB and KEPUB content files. */
  files: number;
  indexed: number;
  failed: number;
  /** Read, but PDFs of pictures with no text to search until it is recognised. Counted in `indexed` too. */
  scanned: number;
  passages: number;
  /** Files of this library waiting in the indexer's queue, counting the one being read. */
  queued: number;
  /** This library's share of the passages on disk, text and search index together; an estimate. */
  bytes: number;
  /** When a file of this library was last read; null before the first. */
  lastIndexedAt: string | null;
};

/** The indexer's current pass through its queue, from the first file queued until the queue empties. */
export type TextSearchIndexRun = {
  startedAt: string;
  /** Files read in this pass, unreadable ones included. */
  done: number;
  /** Files queued in this pass so far; grows when more are queued while it runs. */
  total: number;
  /** Files in this pass that could not be read. */
  failed: number;
  /** The book being read now. */
  current: { libraryId: number; bookId: number; title: string } | null;
};

export type TextSearchStatus = {
  libraries: TextSearchLibraryStatus[];
  /** Files waiting to be read. */
  pending: number;
  /** The whole index on disk: passages, the per-file table and the word counts every library shares. */
  bytes: number;
  /** Null while the indexer is idle. */
  run: TextSearchIndexRun | null;
};
