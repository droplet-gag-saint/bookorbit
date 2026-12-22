import { LETTERS_END, WORD } from '../letters';

export const PASSAGE_TARGET_WORDS = 250;
export const PASSAGE_MIN_WORDS = 100;
export const PASSAGE_MAX_WORDS = 400;

/** A run of a section's text, by UTF-16 offsets `[start, end)`. */
export interface TextSpan {
  start: number;
  end: number;
  words: number;
  chapter: string | null;
}

// A sentence ends at . ! ? or …, then any closing quotes or brackets, then space before what can start one.
const SENTENCE_END = new RegExp(String.raw`(?<=[.!?…])["'”’)\]]*\s+(?=["'“‘([]?[\p{Lu}\p{N}])|${LETTERS_END}`, 'gu');

export function countWords(text: string, start = 0, end = text.length): number {
  return text.slice(start, end).match(WORD)?.length ?? 0;
}

/** Word start offsets within `[start, end)`. */
function wordStarts(text: string, start: number, end: number): number[] {
  return [...text.slice(start, end).matchAll(WORD)].map((match) => start + match.index);
}

/** `[start, end)` cut into sentences, each trimmed of the space between them. */
export function sentenceSpans(text: string, start: number, end: number): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const slice = text.slice(start, end);
  let from = 0;
  for (const match of slice.matchAll(SENTENCE_END)) {
    const closing = Math.max(match[0].search(/\s/u), 0);
    spans.push([start + from, start + match.index + closing]);
    from = match.index + match[0].length;
  }
  spans.push([start + from, end]);
  return spans.filter(([a, b]) => text.slice(a, b).trim().length > 0);
}

function greedy(pieces: TextSpan[], breakBefore: (current: TextSpan[], next: TextSpan) => boolean): TextSpan[][] {
  const groups: TextSpan[][] = [];
  let current: TextSpan[] = [];
  for (const piece of pieces) {
    if (current.length > 0 && breakBefore(current, piece)) {
      groups.push(current);
      current = [];
    }
    current.push(piece);
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

const wordsIn = (spans: TextSpan[]): number => spans.reduce((total, span) => total + span.words, 0);

/** Whether adding `next` takes a group further from the target than stopping here. */
function fullEnough(current: TextSpan[], next: TextSpan): boolean {
  const words = wordsIn(current);
  return (
    words + next.words > PASSAGE_MAX_WORDS ||
    (words >= PASSAGE_MIN_WORDS && Math.abs(words - PASSAGE_TARGET_WORDS) <= Math.abs(words + next.words - PASSAGE_TARGET_WORDS))
  );
}

function joined(group: TextSpan[]): TextSpan {
  return { start: group[0].start, end: group[group.length - 1].end, words: wordsIn(group), chapter: group[0].chapter };
}

/** A block longer than a passage, cut at sentence ends, or every target-many words where there are none. */
function explode(text: string, block: TextSpan): TextSpan[] {
  if (block.words <= PASSAGE_MAX_WORDS) return [block];
  const pieces: TextSpan[] = [];
  for (const [start, end] of sentenceSpans(text, block.start, block.end)) {
    const words = countWords(text, start, end);
    if (words <= PASSAGE_MAX_WORDS) {
      pieces.push({ start, end, words, chapter: block.chapter });
      continue;
    }
    const starts = wordStarts(text, start, end);
    for (let i = 0; i < starts.length; i += PASSAGE_TARGET_WORDS) {
      const pieceEnd = i + PASSAGE_TARGET_WORDS < starts.length ? starts[i + PASSAGE_TARGET_WORDS] : end;
      pieces.push({ start: starts[i], end: pieceEnd, words: Math.min(PASSAGE_TARGET_WORDS, starts.length - i), chapter: block.chapter });
    }
  }
  return greedy(pieces, fullEnough).map(joined);
}

/**
 * Packs one section's blocks into passages of about `PASSAGE_TARGET_WORDS` words: never more than
 * `PASSAGE_MAX_WORDS` unless one sentence is, and a new chapter heading always starts a new passage.
 * A short last passage joins the one before it when they fit together.
 */
export function packPassages(text: string, blocks: readonly TextSpan[]): TextSpan[] {
  const pieces = blocks.filter((block) => block.words > 0).flatMap((block) => explode(text, block));
  const passages = greedy(pieces, (current, next) => fullEnough(current, next) || next.chapter !== current[current.length - 1].chapter).map(joined);
  if (passages.length >= 2) {
    const [before, last] = passages.slice(-2);
    if (last.words < PASSAGE_MIN_WORDS && before.words + last.words <= PASSAGE_MAX_WORDS && before.chapter === last.chapter) {
      passages.splice(-2, 2, joined([before, last]));
    }
  }
  return passages;
}
