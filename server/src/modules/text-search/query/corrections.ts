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

/**
 * Up to three words at the nearest edit distance among the candidates, commonest first. Only the
 * nearest: "ltunick" is one swap from "lutnick" and two edits from "tunic", and letting the farther,
 * commoner word in fills the results with tunics.
 */
export function pickCorrections(word: string, candidates: readonly VocabCandidate[]): string[] {
  const limit = maxCorrectionDistance(word);
  const scored = candidates
    .filter((candidate) => candidate.word !== word)
    .map((candidate) => ({ ...candidate, distance: osaDistance(word, candidate.word) }))
    .filter((candidate) => candidate.distance <= limit)
    .sort((a, b) => a.distance - b.distance || b.ndoc - a.ndoc || a.word.localeCompare(b.word));
  if (scored.length === 0) return [];
  const nearest = scored[0].distance;
  return scored
    .filter((candidate) => candidate.distance === nearest)
    .slice(0, 3)
    .map((candidate) => candidate.word);
}
