import { openAsBlob } from 'fs';

import { parseChapterDocument } from '../../position-converter/position-converter.core';
import { BOOK_TEXT_LIMITS, type BookTextLimits } from '../../story-guides/text/book-text-limits';
import { textWorkerFile } from '../../story-guides/text/book-text-reader';
import { FOLIATE_DIR, installFoliateGlobals, openBook, sectionTitles } from '../../story-guides/text/foliate-book-text';
import { startTextWorker, textWorkerAnswer } from '../../story-guides/text/text-worker';
import { BookPassageBuilder, type BookPassage } from './book-passages';

/** What reading one book gave the index. */
export interface ReadPassages {
  passages: BookPassage[];
  words: number;
  /** The book reached the indexed text limit and was read only up to it. */
  full: boolean;
}

const XHTML = 'application/xhtml+xml';
const HTML = 'text/html';

interface Parser {
  parseFromString(text: string, type: string): Document;
}

/**
 * Makes foliate parse sections as its reader loads them, so CFIs are counted over the same tree the
 * reader shows: a KF8 section that is not valid XHTML is read as HTML, and so is every section after it.
 */
function parseAsTheReaderLoads(book: object): void {
  const holder = book as { parser?: Parser };
  const parser = holder.parser;
  if (!parser) return;
  let html = false;
  holder.parser = {
    parseFromString(text: string, type: string): Document {
      if (type !== XHTML) return parser.parseFromString(text, type);
      if (!html) {
        const doc = parser.parseFromString(text, type);
        if (!doc.querySelector('parsererror') && doc.documentElement?.namespaceURI) return doc;
        html = true;
      }
      return parser.parseFromString(text, HTML);
    },
  };
}

/**
 * Reads a MOBI, AZW3 or AZW book's passages with foliate-js, the way the web reader opens it, so each
 * passage's CFI lands where the reader puts it. Runs inside a text worker. Throws `BookTextError` with
 * `too-large` for a file past `limits`.
 */
export async function readFoliatePassages(
  absolutePath: string,
  foliateDir: string = FOLIATE_DIR,
  limits: BookTextLimits = BOOK_TEXT_LIMITS,
): Promise<ReadPassages> {
  installFoliateGlobals();
  const { book } = await openBook(await openAsBlob(absolutePath), foliateDir, limits);
  parseAsTheReaderLoads(book);
  const titles = await sectionTitles(book);
  const serializer = new XMLSerializer();
  const builder = new BookPassageBuilder();
  for (const [index, section] of book.sections.entries()) {
    if (builder.full) break;
    try {
      const doc = section.createDocument ? await section.createDocument() : null;
      if (doc) builder.add(index, parseChapterDocument(serializer.serializeToString(doc)), titles.get(index)?.[0] ?? null);
    } catch {
      // A section foliate cannot build is one the reader cannot show either.
    }
  }
  return { passages: builder.passages, words: builder.words, full: builder.full };
}

/** `readFoliatePassages` in a worker thread, so a large or hostile file cannot stall the server. */
export async function readFoliatePassagesInWorker(absolutePath: string): Promise<ReadPassages> {
  const file = await textWorkerFile(absolutePath);
  return await textWorkerAnswer<ReadPassages>(startTextWorker(__dirname, 'foliate-passages.worker', file));
}
