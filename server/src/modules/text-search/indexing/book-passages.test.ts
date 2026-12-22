import { join } from 'path';

import { cfiRangeToCollapsed, parseChapterDocument, type ChapterDocument } from '../../position-converter/position-converter.core';
import { BookPassageBuilder, cleanPassageText, type BookPassage } from './book-passages';
import { forEachEpubChapter } from './epub-passages';
import { PASSAGE_MAX_WORDS, PASSAGE_MIN_WORDS } from './passages';

const FIXTURE = join(__dirname, '../../story-guides/test-fixtures/a-study-in-scarlet.epub');

describe('BookPassageBuilder on A Study in Scarlet', () => {
  const docs = new Map<number, ChapterDocument>();
  let passages: BookPassage[] = [];

  beforeAll(async () => {
    const builder = new BookPassageBuilder();
    await forEachEpubChapter(FIXTURE, (section, doc, labels) => {
      docs.set(section, doc);
      builder.add(section, doc, labels);
    });
    passages = builder.passages;
  });

  it('packs the whole book into passages of about 250 words, in reading order', () => {
    expect(passages.length).toBeGreaterThan(150);
    expect(passages.map((passage) => passage.seq)).toEqual(passages.map((_, i) => i));
    expect(passages.every((passage) => passage.words <= PASSAGE_MAX_WORDS)).toBe(true);
    const inRange = passages.filter((passage) => passage.words >= PASSAGE_MIN_WORDS).length;
    expect(inRange / passages.length).toBeGreaterThan(0.9);
    for (let i = 1; i < passages.length; i++) {
      const [before, after] = [passages[i - 1], passages[i]];
      expect(after.section > before.section || (after.section === before.section && after.startCp >= before.endCp)).toBe(true);
    }
  });

  it('names each passage after the contents entry that points into its section', () => {
    const opening = passages.find((passage) => passage.body.includes('On the very day that I had come to this conclusion'));
    expect(opening?.chapterTitle).toBe('CHAPTER I. MR. SHERLOCK HOLMES.');
    const deduction = passages.find((passage) => passage.body.includes('His ignorance was as remarkable as his knowledge.'));
    expect(deduction?.chapterTitle).toMatch(/^CHAPTER II\./);
  });

  it('gives every passage a range CFI that opens on exactly its own text', () => {
    for (const passage of passages) {
      expect(passage.cfi).toMatch(/^epubcfi\(\/6\/\d+!/);
      const doc = docs.get(passage.section)!;
      expect(cfiRangeToCollapsed(doc, passage.cfi!)).toEqual({ startCp: passage.startCp, endCp: passage.endCp });
    }
  });

  it('keeps the text as the reader shows it, on whole words', () => {
    const passage = passages.find((candidate) => candidate.body.includes('You have been in Afghanistan, I perceive.'));
    expect(passage).toBeDefined();
    expect(passage!.body).not.toMatch(/^\s|\s$|\s{2}/);
    const raw = [...docs.get(passage!.section)!.index.collapsed].slice(passage!.startCp, passage!.endCp).join('');
    expect(raw.replace(/\s+/g, ' ').trim()).toBe(passage!.body);
  });
});

describe('BookPassageBuilder chapter titles', () => {
  it('cleans a title as it does the text, so Postgres never gets a NUL', () => {
    const builder = new BookPassageBuilder();
    builder.add(0, parseChapterDocument('<html><body><p>They sailed.</p></body></html>'), [{ label: 'Chap\u0000ter\u00ad 1', fragment: null }]);
    expect(builder.passages.map((passage) => passage.chapterTitle)).toEqual(['Chapter 1']);
  });
});

describe('cleanPassageText', () => {
  it('composes accents the way a typed query has them and drops invisible characters', () => {
    expect(cleanPassageText('the cafe\u0301 on the cor\u00adner')).toBe('the caf\u00e9 on the corner');
    expect(cleanPassageText('  zero\u200bwidth \n\t space\ufeff ')).toBe('zerowidth space');
  });
});
