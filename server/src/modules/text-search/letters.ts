/**
 * Scripts written without spaces between words, and Korean, which glues particles to them. Postgres
 * reads a run of these as one long word, so they are indexed letter by letter and a word is searched
 * as its letters in a row: no dictionary, and nothing a wrong guess at a word could hide.
 */
const SPACED_BY_PHRASE = String.raw`\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Hangul}`;
const LETTER = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー${SPACED_BY_PHRASE}]`;

const ANY_LETTER = new RegExp(LETTER, 'u');
const LETTER_EDGE = new RegExp(String.raw`(?<=${LETTER})(?=\S)|(?<=\S)(?=${LETTER})`, 'gu');
/** The unit separator: no text holds it, and Postgres reads it as a gap, which it does not for a zero-width space. */
export const LETTER_SEPARATOR = '\u001f';

/** What counts as a word: a letter of these scripts, or a run of anything else between spaces. */
export const WORD = new RegExp(String.raw`${LETTER}|(?:(?!${LETTER})\S)+`, 'gu');
/** Where these scripts can be cut: after a full stop, which no space follows, or at a space where there is no full stop. */
export const LETTERS_END = String.raw`(?<=[。！？][」』）”’]*)(?![。！？」』）”’])|(?<=[${SPACED_BY_PHRASE}])\s+`;

export function hasLetters(text: string): boolean {
  return ANY_LETTER.test(text);
}

export function separateLetters(text: string): string {
  return text.replace(LETTER_EDGE, LETTER_SEPARATOR);
}

/** The words of a typed run of these scripts. Other text stays whole. */
export function splitWords(typed: string): string[] {
  if (!hasLetters(typed)) return [typed];
  const segments = [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(typed)];
  return segments.filter((segment) => segment.isWordLike).map((segment) => segment.segment);
}

/** Undoes `separateLetters` in a snippet, with `words`, each given as its letters, marked whole rather than letter by letter. */
export function joinLetters(snippet: string, words: readonly string[][], start: string, stop: string): string {
  const plain = snippet.replace(new RegExp(`${start}(${LETTER})${stop}`, 'gu'), '$1').replaceAll(LETTER_SEPARATOR, '');
  if (words.length === 0) return plain;
  // Postgres drops some vowel and tone signs, so any may stand between two letters.
  const patterns = words.map((letters) => letters.map((letter) => letter.replace(/[^\p{L}\p{N}\p{M}]/gu, '\\$&')).join(String.raw`\p{M}*`));
  const longestFirst = patterns.sort((a, b) => b.length - a.length).join('|');
  return plain.replace(new RegExp(String.raw`(?:${longestFirst})\p{M}*`, 'giu'), `${start}$&${stop}`).replaceAll(`${stop}${start}`, '');
}
