import { countWords, packPassages, PASSAGE_MAX_WORDS, sentenceSpans, type TextSpan } from './passages';

// From A Study in Scarlet, chapter II (public domain).
const PARAGRAPH =
  'His ignorance was as remarkable as his knowledge. Of contemporary literature, philosophy and politics he appeared to know next to nothing. Upon my quoting Thomas Carlyle, he inquired in the naivest way who he might be and what he had done. My surprise reached a climax, however, when I found incidentally that he was ignorant of the Copernican Theory and of the composition of the Solar System.';

function blocksOf(text: string, paragraphs: string[], chapter: string | null = null): TextSpan[] {
  const spans: TextSpan[] = [];
  let at = 0;
  for (const paragraph of paragraphs) {
    const start = text.indexOf(paragraph, at);
    spans.push({ start, end: start + paragraph.length, words: countWords(paragraph), chapter });
    at = start + paragraph.length;
  }
  return spans;
}

describe('sentenceSpans', () => {
  it('cuts at sentence ends, closing quotes included, and nowhere else', () => {
    const text = '“You have been in Afghanistan, I perceive.” “How on earth did you know that?” I asked in astonishment. Mr. Holmes smiled.';
    expect(sentenceSpans(text, 0, text.length).map(([a, b]) => text.slice(a, b))).toEqual([
      '“You have been in Afghanistan, I perceive.”',
      '“How on earth did you know that?”',
      'I asked in astonishment.',
      'Mr.',
      'Holmes smiled.',
    ]);
  });
});

describe('packPassages', () => {
  it('counts letters where no spaces part the words, and cuts at the end of a sentence', () => {
    const text = '船长在黎明前数了四十二桶腌鲱鱼。他说：“够了！”'.repeat(60);
    const passages = packPassages(text, blocksOf(text, [text]));
    expect(passages.length).toBeGreaterThan(3);
    expect(passages.every((passage) => passage.words <= PASSAGE_MAX_WORDS)).toBe(true);
    expect(passages.map((passage) => text.slice(passage.start, passage.end)).join('')).toBe(text);
    expect(passages.every((passage) => /[。”]$/.test(text.slice(passage.start, passage.end)))).toBe(true);
  });

  it('fills passages towards the target and never past the maximum', () => {
    const paragraphs = Array.from({ length: 20 }, () => PARAGRAPH);
    const text = paragraphs.join(' ');
    const passages = packPassages(text, blocksOf(text, paragraphs));
    expect(passages.every((passage) => passage.words <= PASSAGE_MAX_WORDS)).toBe(true);
    expect(passages.reduce((total, passage) => total + passage.words, 0)).toBe(countWords(text));
    expect(passages.slice(0, -1).every((passage) => passage.words >= 200)).toBe(true);
  });

  it('cuts a paragraph longer than a passage at its sentence ends', () => {
    const long = Array.from({ length: 12 }, () => PARAGRAPH).join(' ');
    const passages = packPassages(long, [{ start: 0, end: long.length, words: countWords(long), chapter: null }]);
    expect(passages.length).toBeGreaterThan(1);
    for (const passage of passages) {
      expect(passage.words).toBeLessThanOrEqual(PASSAGE_MAX_WORDS);
      expect(long.slice(passage.start, passage.end)).toMatch(/^[A-Z].*[.!?]$/);
    }
  });

  it('starts a new passage at a new chapter', () => {
    const text = `${PARAGRAPH} ${PARAGRAPH}`;
    const [first, second] = blocksOf(text, [PARAGRAPH, PARAGRAPH]);
    const passages = packPassages(text, [first, { ...second, chapter: 'CHAPTER III.' }]);
    expect(passages.map((passage) => passage.chapter)).toEqual([null, 'CHAPTER III.']);
  });

  it('joins a short last passage to the one before', () => {
    const text = `${PARAGRAPH} ${PARAGRAPH} ${PARAGRAPH} Mr. Holmes smiled.`;
    const passages = packPassages(text, blocksOf(text, [PARAGRAPH, PARAGRAPH, PARAGRAPH, 'Mr. Holmes smiled.']));
    expect(passages).toHaveLength(1);
    expect(passages[0].end).toBe(text.length);
  });
});
