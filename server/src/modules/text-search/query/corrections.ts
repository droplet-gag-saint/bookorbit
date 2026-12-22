/** Edit distance in which swapping two neighbouring letters is one edit, not two (optimal string alignment). */
export function osaDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d = Array.from({ length: rows }, (_, i) => {
    const row = new Array<number>(cols).fill(0);
    row[0] = i;
    return row;
  });
  for (let j = 0; j < cols; j++) d[0][j] = j;
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** The most edits a word of this length may be from a suggestion. */
export function maxCorrectionDistance(word: string): number {
  return word.length <= 5 ? 1 : 2;
}

/** A word worth looking up alternatives for: a few letters long and letters only. */
export function isCorrectable(word: string): boolean {
  return word.length >= 4 && /^\p{L}+$/u.test(word);
}

export interface VocabCandidate {
  word: string;
  /** Passages the word appears in. */
  ndoc: number;
}

/** The most suggestions made for one word. */
const MAX_CORRECTIONS = 3;
/** The most suggestions looked up to see whether the user may be shown them. */
const MAX_CHECKED = 12;

/**
 * Up to three words at the nearest edit distance among the candidates, commonest first. Only the
 * nearest: "ltunick" is one swap from "lutnick" and two edits from "tunic", and letting the farther,
 * commoner word in fills the results with tunics. The vocabulary is shared by every library, so
 * `mayShow` says whether a word is in a book the user can see; one that is not is passed over as if
 * it were in no book.
 */
export async function pickCorrections(
  word: string,
  candidates: readonly VocabCandidate[],
  mayShow: (word: string) => Promise<boolean> = () => Promise.resolve(true),
): Promise<string[]> {
  const limit = maxCorrectionDistance(word);
  const scored = candidates
    .filter((candidate) => candidate.word !== word)
    .map((candidate) => ({ ...candidate, distance: osaDistance(word, candidate.word) }))
    .filter((candidate) => candidate.distance <= limit)
    .sort((a, b) => a.distance - b.distance || b.ndoc - a.ndoc || a.word.localeCompare(b.word));
  const picked: typeof scored = [];
  for (const candidate of scored.slice(0, MAX_CHECKED)) {
    if (picked.length === MAX_CORRECTIONS || (picked.length > 0 && candidate.distance !== picked[0].distance)) break;
    if (await mayShow(candidate.word)) picked.push(candidate);
  }
  return picked.map((candidate) => candidate.word);
}
