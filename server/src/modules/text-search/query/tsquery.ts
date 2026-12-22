/** The text of a `tsquery`, as Postgres prints it. Only ever built from Postgres' own output. */
export type TsQueryText = string;

const LEXEME = /'((?:[^']|'')*)'/g;

/** The lexemes a printed tsquery mentions, in order. */
export function tsqueryLexemes(tsquery: TsQueryText): string[] {
  return [...tsquery.matchAll(LEXEME)].map((match) => match[1].replaceAll("''", "'"));
}

/** The lexemes of each alternative of an `orTsQuery`. */
export function alternativesOf(tsquery: TsQueryText): string[][] {
  return tsquery.split(' | ').map(tsqueryLexemes);
}

/** A word already in the index, as a tsquery. */
export function wordTsQuery(word: string): TsQueryText {
  return `'${word.replaceAll('\\', '\\\\').replaceAll("'", "''")}'`;
}

/** Each part right after the one before it. Only alternatives are bracketed: a bracketed phrase would count its gap from its last word. */
export function followedByTsQuery(parts: readonly TsQueryText[]): TsQueryText {
  return parts
    .filter(Boolean)
    .map((part) => (part.includes(' | ') ? `( ${part} )` : part))
    .join(' <-> ');
}

export function andTsQuery(parts: readonly TsQueryText[]): TsQueryText {
  return parts
    .filter(Boolean)
    .map((part) => `( ${part} )`)
    .join(' & ');
}

export function orTsQuery(parts: readonly TsQueryText[]): TsQueryText {
  return parts
    .filter(Boolean)
    .map((part) => `( ${part} )`)
    .join(' | ');
}

export function notTsQuery(part: TsQueryText): TsQueryText {
  return `!( ${part} )`;
}

/** Every way of leaving `k` items out of `items`, in order. */
export function leaveOut<T>(items: readonly T[], k: number): T[][] {
  const out: T[][] = [];
  const walk = (from: number, left: number, kept: T[]): void => {
    if (items.length - from === left) {
      out.push(kept);
      return;
    }
    if (left > 0) walk(from + 1, left - 1, kept);
    walk(from + 1, left, [...kept, items[from]]);
  };
  walk(0, k, []);
  return out;
}

/** BM25's inverse document frequency: rare words weigh more. */
export function idf(totalPassages: number, passagesWithWord: number): number {
  return Math.log(1 + (Math.max(totalPassages - passagesWithWord, 0) + 0.5) / (passagesWithWord + 0.5));
}
