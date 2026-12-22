import { openAsBlob } from 'fs';

import { parseChapterDocument } from '../../position-converter/position-converter.core';
import { BOOK_TEXT_LIMITS, type BookTextLimits } from '../../story-guides/text/book-text-limits';
import { BookTextError } from '../../story-guides/text/book-text.types';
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
  /** Pages of a PDF. */
  pages?: number;
  /** A PDF whose pages are pictures: it has next to no text to index. */
  scanned?: boolean;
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

const MOBI_MAGIC_OFFSET = 60;
const MOBI_MAGIC = 'BOOKMOBI';
const FIRST_RECORD_OFFSET = 78;
const ENCRYPTION_FIELD = 12;

/**
 * The encryption field of the PalmDOC header, which opens a Kindle file's first record. foliate never
 * looks at it and would hand back a protected book's text still scrambled.
 */
export async function isEncryptedMobi(blob: Blob): Promise<boolean> {
  if ((await blob.slice(MOBI_MAGIC_OFFSET, MOBI_MAGIC_OFFSET + MOBI_MAGIC.length).text()) !== MOBI_MAGIC) return false;
  const view = async (at: number, length: number) => new DataView(await blob.slice(at, at + length).arrayBuffer());
  const record = await view(FIRST_RECORD_OFFSET, 4);
  if (record.byteLength < 4) return false;
  const field = await view(record.getUint32(0) + ENCRYPTION_FIELD, 2);
  return field.byteLength === 2 && field.getUint16(0) !== 0;
}

/**
 * Reads a MOBI, AZW3 or AZW book's passages with foliate-js, the way the web reader opens it, so each
 * passage's CFI lands where the reader puts it. Runs inside a text worker. Throws `BookTextError` with
 * `too-large` for a file past `limits`, and `unreadable` for a copy-protected one.
 */
export async function readFoliatePassages(
  absolutePath: string,
  foliateDir: string = FOLIATE_DIR,
  limits: BookTextLimits = BOOK_TEXT_LIMITS,
): Promise<ReadPassages> {
  installFoliateGlobals();
  const blob = await openAsBlob(absolutePath);
  if (await isEncryptedMobi(blob)) throw new BookTextError('unreadable', 'the book is copy-protected');
  const { book } = await openBook(blob, foliateDir, limits);
  parseAsTheReaderLoads(book);
  const titles = await sectionTitles(book);
  const serializer = new XMLSerializer();
  const builder = new BookPassageBuilder();
  for (const [index, section] of book.sections.entries()) {
    if (builder.full) break;
    try {
      const doc = section.createDocument ? await section.createDocument() : null;
      if (doc)
        builder.add(
          index,
          parseChapterDocument(serializer.serializeToString(doc)),
          (titles.get(index) ?? []).map((label) => ({ label, fragment: null })),
        );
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
