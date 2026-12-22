import * as unzipper from 'unzipper';

import {
  findInZip,
  loadChapterFromZip,
  normalizeZipPath,
  readEncryptedPaths,
  readEpubSpine,
  readEpubTocLabels,
  ZipEntryTooLarge,
  type TocLabel,
} from '../../position-converter/epub-zip';
import type { ChapterDocument } from '../../position-converter/position-converter.core';
import { BOOK_TEXT_LIMITS, type BookTextLimits } from '../../story-guides/text/book-text-limits';
import { textWorkerFile } from '../../story-guides/text/book-text-reader';
import { BookTextError } from '../../story-guides/text/book-text.types';
import { startTextWorker, textWorkerAnswer } from '../../story-guides/text/text-worker';
import { BookPassageBuilder } from './book-passages';
import type { ReadPassages } from './foliate-passages';

export type VisitChapter = (section: number, doc: ChapterDocument, labels: TocLabel[]) => void;

/**
 * Parses each spine document of the EPUB or KEPUB at `absolutePath` in spine order, as the web
 * reader sees it, with the contents entries that point into it. One is held at a time, until `done`
 * says no more are wanted. The navigation document and missing documents are skipped. Throws
 * `BookTextError` for a book past `limits`, checked before anything is parsed, or a protected one.
 */
export async function forEachEpubChapter(
  absolutePath: string,
  visit: VisitChapter,
  limits: BookTextLimits = BOOK_TEXT_LIMITS,
  done: () => boolean = () => false,
): Promise<void> {
  const zip = await unzipper.Open.file(absolutePath);
  if (zip.files.length > limits.maxEntries) throw new BookTextError('too-large', `the zip has ${zip.files.length} entries`);
  try {
    const spine = await readEpubSpine(zip, limits.maxDocumentBytes);
    await refuseUnreadableSpine(zip, spine.hrefs, limits);
    const labels = spine.tocHref
      ? await readEpubTocLabels(zip, spine.tocHref, limits.maxDocumentBytes).catch(() => new Map<string, TocLabel[]>())
      : new Map<string, TocLabel[]>();
    for (const [section, href] of spine.hrefs.entries()) {
      if (done()) return;
      if (href === spine.tocHref) continue;
      const doc = await loadChapterFromZip(zip, href, false, limits.maxDocumentBytes);
      if (doc) visit(section, doc, labels.get(href) ?? []);
    }
  } catch (error) {
    if (error instanceof ZipEntryTooLarge) throw new BookTextError('too-large', error.message);
    throw error;
  }
}

async function refuseUnreadableSpine(zip: unzipper.CentralDirectory, hrefs: readonly string[], limits: BookTextLimits): Promise<void> {
  const encrypted = await readEncryptedPaths(zip, limits.maxDocumentBytes);
  let total = 0;
  for (const href of new Set(hrefs)) {
    const entry = findInZip(zip.files, href);
    if (!entry) continue;
    if (encrypted.has(normalizeZipPath(entry.path))) throw new BookTextError('unreadable', 'the book is copy-protected');
    if (entry.uncompressedSize > limits.maxDocumentBytes) {
      throw new BookTextError('too-large', `a section unpacks to ${entry.uncompressedSize} bytes`);
    }
    total += entry.uncompressedSize;
  }
  if (total > limits.maxTextBytes) throw new BookTextError('too-large', `the sections unpack to ${total} bytes`);
}

/** Reads an EPUB's or KEPUB's passages. Runs inside a text worker. */
export async function readEpubPassages(absolutePath: string, limits: BookTextLimits = BOOK_TEXT_LIMITS): Promise<ReadPassages> {
  const builder = new BookPassageBuilder();
  await forEachEpubChapter(
    absolutePath,
    (section, doc, labels) => builder.add(section, doc, labels),
    limits,
    () => builder.full,
  );
  return { passages: builder.passages, words: builder.words, full: builder.full };
}

/** `readEpubPassages` in a worker thread, so a large or hostile file cannot stall the server. */
export async function readEpubPassagesInWorker(absolutePath: string): Promise<ReadPassages> {
  const file = await textWorkerFile(absolutePath);
  return await textWorkerAnswer<ReadPassages>(startTextWorker(__dirname, 'epub-passages.worker', file));
}
