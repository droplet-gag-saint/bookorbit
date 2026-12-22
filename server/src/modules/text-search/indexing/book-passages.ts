import type { TocLabel } from '../../position-converter/epub-zip';
import { collapsedRangeToCfi, type ChapterDocument } from '../../position-converter/position-converter.core';
import { chapterBlocks } from './chapter-blocks';
import { packPassages } from './passages';

/** Raise when the passage rules change, so every file is read again. */
export const TEXT_SEARCH_INDEX_VERSION = 1;

/** A book is indexed up to this much text; an omnibus past it is searchable up to that point. */
export const MAX_INDEXED_CHARS = 30_000_000;

export interface BookPassage {
  seq: number;
  section: number;
  startCp: number;
  endCp: number;
  words: number;
  chapterTitle: string | null;
  cfi: string | null;
  body: string;
}

// Soft hyphens, zero-width spaces, word joiners, byte order marks and NULs: invisible in the reader, and they split words.
// eslint-disable-next-line no-control-regex -- removing NUL is part of the intent
const INVISIBLE = /[\u00ad\u200b\u2060\ufeff\u0000]/g;

/**
 * The passage text that is searched and shown. NFC, because queries are NFC too: a book that spells
 * "café" with a combining accent would otherwise never match it typed.
 */
export function cleanPassageText(text: string): string {
  return text.normalize('NFC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
}

/**
 * Collects a book's passages section by section, in reading order. Sections that are a table of
 * contents are skipped, chapter titles carry from one section to the next, and each passage gets
 * the range CFI the reader opens it at.
 */
export class BookPassageBuilder {
  readonly passages: BookPassage[] = [];
  private chapter: string | null = null;
  private chars = 0;

  get full(): boolean {
    return this.chars >= MAX_INDEXED_CHARS;
  }

  get words(): number {
    return this.passages.reduce((total, passage) => total + passage.words, 0);
  }

  add(section: number, doc: ChapterDocument, labels: readonly TocLabel[] = []): void {
    if (this.full) return;
    const read = chapterBlocks(doc, this.chapter, labels);
    this.chapter = read.chapterAtEnd;
    if (read.contents) return;
    this.chars += read.text.length;
    for (const span of packPassages(read.text, read.blocks)) {
      const body = cleanPassageText(read.text.slice(span.start, span.end));
      if (!body) continue;
      const startCp = read.codePointAt(span.start);
      const endCp = read.codePointAt(span.end);
      this.passages.push({
        seq: this.passages.length,
        section,
        startCp,
        endCp,
        words: span.words,
        chapterTitle: span.chapter === null ? null : cleanPassageText(span.chapter) || null,
        cfi: collapsedRangeToCfi(doc, section, startCp, endCp),
        body,
      });
    }
  }
}
