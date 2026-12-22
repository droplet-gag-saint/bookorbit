import { EventEmitter } from 'events';
import { PassThrough } from 'stream';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('child_process', () => ({ spawn }));

import { isScannedPdf, pageBlocks, pdfPassages, readPdfPages } from './pdf-passages';

/** A pdftotext that writes `output` and exits with `code`. */
function fakePdftotext(output: string, code = 0) {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: vi.fn() });
  spawn.mockImplementation(() => {
    setImmediate(() => {
      child.stdout.end(Buffer.from(output, 'utf8'));
      child.stdout.on('end', () => child.emit('close', code));
      child.stdout.resume();
    });
    return child;
  });
  return child;
}

const SENTENCE = 'The lawyer walked along the quiet street before the shops had opened for the day. ';

describe('pageBlocks', () => {
  it('joins lines into paragraphs, joins words hyphenated across lines, and drops page numbers', () => {
    const { text, blocks } = pageBlocks(
      'Mr. Utterson was a man of a rugged counten‐\nance that was never lighted.\n\nA second para-\ngraph, and a well-\nKnown name.\n17\n',
    );
    expect(text).toBe('Mr. Utterson was a man of a rugged countenance that was never lighted. A second paragraph, and a well- Known name.');
    expect(blocks.map((block) => text.slice(block.start, block.end))).toEqual([
      'Mr. Utterson was a man of a rugged countenance that was never lighted.',
      'A second paragraph, and a well- Known name.',
    ]);
  });
});

describe('pdfPassages', () => {
  it('keeps each passage on one page, numbered from zero, with no CFI', () => {
    const page = SENTENCE.repeat(20);
    const read = pdfPassages(['', page, page], false);
    expect(read.passages.map((passage) => passage.section)).toEqual([1, 2]);
    expect(read.passages.map((passage) => passage.seq)).toEqual([0, 1]);
    expect(read.passages.every((passage) => passage.cfi === null && passage.chapterTitle === null)).toBe(true);
    expect(read.passages[0]).toMatchObject({ startCp: 0, endCp: page.trim().length });
    expect(read.words).toBe(2 * 20 * 15);
  });

  it('gives nothing for a scanned PDF with no text', () => {
    expect(pdfPassages(['\n', '  \n'], false)).toEqual({ passages: [], words: 0, full: false });
  });
});

describe('readPdfPages', () => {
  beforeEach(() => spawn.mockReset());

  it('splits poppler output at form feeds, without the empty piece after the last page', async () => {
    fakePdftotext('first page\n\fsecond page\n\f');
    await expect(readPdfPages('/books/a.pdf')).resolves.toEqual({ pages: ['first page\n', 'second page\n'], full: false });
    expect(spawn).toHaveBeenCalledWith('pdftotext', ['-q', '-enc', 'UTF-8', '/books/a.pdf', '-'], expect.anything());
  });

  it('stops reading past the limit and says the book is full', async () => {
    const child = fakePdftotext('a'.repeat(50) + '\f' + 'b'.repeat(50));
    const read = await readPdfPages('/books/a.pdf', 40);
    expect(read.full).toBe(true);
    expect(child.kill).toHaveBeenCalled();
  });

  it('counts a PDF poppler cannot read as unreadable', async () => {
    fakePdftotext('', 1);
    await expect(readPdfPages('/books/locked.pdf')).rejects.toMatchObject({ reason: 'unreadable' });
  });
});

describe('isScannedPdf', () => {
  const text = 'A page of a real book, with enough words on it to be worth searching.';

  it('tells a scan with a typed cover from a book with picture pages', () => {
    expect(isScannedPdf([text, ...Array<string>(30).fill('\n12\n')])).toBe(true);
    expect(isScannedPdf([text, '', '', text, ''])).toBe(false);
  });
});
