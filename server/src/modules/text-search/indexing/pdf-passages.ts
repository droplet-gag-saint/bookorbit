import { spawn } from 'child_process';
import { StringDecoder } from 'string_decoder';

import { BookTextError } from '../../story-guides/text/book-text.types';
import { BookTextTimeout } from '../../story-guides/text/text-worker';
import { cleanPassageText, MAX_INDEXED_CHARS, type BookPassage } from './book-passages';
import type { ReadPassages } from './foliate-passages';
import { countWords, packPassages, type TextSpan } from './passages';
import { ReaderUnavailableError } from './read-errors';

/** A PDF that poppler cannot read in this time counts as unreadable. */
const PDF_TEXT_TIMEOUT_MS = 5 * 60 * 1000;
const PAGE_BREAK = '\f';
/** A line that is nothing but a page number, printed in the margin rather than part of the text. */
const PAGE_NUMBER_LINE = /^\s*(?:\d{1,4}|[ivxlcdm]{1,7})\s*$/i;
// A hyphen, or the Unicode hyphen that typesetting software breaks words with.
const BROKEN_WORD = /\p{L}[-\u2010]$/u;
const STARTS_LOWERCASE = /^\p{Ll}/u;

/** A PDF's text, page by page, from poppler's `pdftotext`. Stops reading once past `maxChars`. */
export function readPdfPages(absolutePath: string, maxChars = MAX_INDEXED_CHARS): Promise<{ pages: string[]; full: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn('pdftotext', ['-q', '-enc', 'UTF-8', absolutePath, '-'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const decoder = new StringDecoder('utf8');
    let text = '';
    let full = false;
    let settled = false;
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback();
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(() => reject(new BookTextTimeout()));
    }, PDF_TEXT_TIMEOUT_MS);
    timer.unref?.();
    child.stdout.on('data', (chunk: Buffer) => {
      if (full) return;
      text += decoder.write(chunk);
      if (text.length >= maxChars) {
        full = true;
        child.kill('SIGKILL');
      }
    });
    child.on('error', (error) => finish(() => reject(new ReaderUnavailableError(error.message))));
    child.on('close', (code) => {
      if (!full && code !== 0) {
        finish(() => reject(new BookTextError('unreadable', `pdftotext exited with code ${code}`)));
        return;
      }
      text += decoder.end();
      const pages = text.split(PAGE_BREAK);
      // pdftotext ends every page with a form feed, so the last piece is what follows the last page.
      if (!full && pages.length > 1 && pages[pages.length - 1]!.trim() === '') pages.pop();
      finish(() => resolve({ pages, full }));
    });
  });
}

/**
 * One page's paragraphs as text and blocks. pdftotext leaves a blank line between paragraphs and
 * breaks lines where the page did, so lines are joined with a space, and a word hyphenated across
 * two lines is joined back up.
 */
export function pageBlocks(page: string): { text: string; blocks: TextSpan[] } {
  const paragraphs: string[] = [];
  let current = '';
  for (const raw of page.split('\n')) {
    const line = raw.trim();
    if (!line || PAGE_NUMBER_LINE.test(line)) {
      if (current) paragraphs.push(current);
      current = '';
    } else if (!current) {
      current = line;
    } else if (BROKEN_WORD.test(current) && STARTS_LOWERCASE.test(line)) {
      current = current.slice(0, -1) + line;
    } else {
      current += ' ' + line;
    }
  }
  if (current) paragraphs.push(current);
  const blocks: TextSpan[] = [];
  let text = '';
  for (const paragraph of paragraphs) {
    if (text) text += ' ';
    blocks.push({ start: text.length, end: text.length + paragraph.length, words: countWords(paragraph), chapter: null });
    text += paragraph;
  }
  return { text, blocks };
}

/** A page with fewer characters than this holds no more than a page number or a stamp. */
const MIN_PAGE_CHARS = 50;
/** Below this share of pages with text, a PDF is a scan, if maybe one with a typed cover. */
const MIN_TEXT_PAGES_SHARE = 0.1;

export function isScannedPdf(pages: readonly string[]): boolean {
  return pages.filter((page) => page.trim().length >= MIN_PAGE_CHARS).length < pages.length * MIN_TEXT_PAGES_SHARE;
}

function codePoints(text: string, end: number): number {
  return [...text.slice(0, end)].length;
}

/**
 * A PDF's passages, one page at a time so each opens at its page: `section` is the zero-based page
 * and the offsets count code points into that page's text. A PDF of scanned images has no text and
 * gives none.
 */
export function pdfPassages(pages: readonly string[], full: boolean): ReadPassages {
  const passages: BookPassage[] = [];
  let words = 0;
  for (const [page, raw] of pages.entries()) {
    const { text, blocks } = pageBlocks(raw);
    for (const span of packPassages(text, blocks)) {
      const body = cleanPassageText(text.slice(span.start, span.end));
      if (!body) continue;
      passages.push({
        seq: passages.length,
        section: page,
        startCp: codePoints(text, span.start),
        endCp: codePoints(text, span.end),
        words: span.words,
        chapterTitle: null,
        cfi: null,
        body,
      });
      words += span.words;
    }
  }
  return { passages, words, full };
}

export async function readPdfPassages(absolutePath: string): Promise<ReadPassages> {
  const { pages, full } = await readPdfPages(absolutePath);
  return { ...pdfPassages(pages, full), pages: pages.length, scanned: !full && isScannedPdf(pages) };
}
