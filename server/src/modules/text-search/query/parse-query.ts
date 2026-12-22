import { splitWords } from '../letters';

/** A search box query split into its parts: plain words, "quoted phrases" and -excluded ones. */
export interface ParsedTextQuery {
  terms: string[];
  phrases: string[];
  excludedTerms: string[];
  excludedPhrases: string[];
}

const TOKEN = /(-?)"([^"]*)"?|(\S+)/gu;
/** Phones and word processors type curly quotes, which mean the same. */
const CURLY_QUOTES = /[\u201c-\u201f\uff02]/gu;
/** Elided and compound words are searched as their parts, which the index holds too: "d'amande" also finds "amandes". */
const WORD_JOINER = /['’]|(?<=\p{L})[-\u2010](?=[\p{L}\p{N}])/u;
const EDGE_PUNCTUATION = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

/**
 * The same syntax `websearch_to_tsquery` reads. The query is parsed here rather than handed to it
 * because the looser stages need each word on its own. An unclosed quote runs to the end.
 */
export function parseTextQuery(q: string): ParsedTextQuery {
  const parsed: ParsedTextQuery = { terms: [], phrases: [], excludedTerms: [], excludedPhrases: [] };
  for (const match of q.normalize('NFC').replace(CURLY_QUOTES, '"').matchAll(TOKEN)) {
    const [, minus, phrase, word] = match;
    if (phrase !== undefined) {
      const words = phrase.split(/\s+/u).filter(Boolean).join(' ');
      if (words) (minus ? parsed.excludedPhrases : parsed.phrases).push(words);
      continue;
    }
    const excluded = word.length > 1 && word.startsWith('-');
    const clean = (excluded ? word.slice(1) : word).replace(EDGE_PUNCTUATION, '');
    if (!clean) continue;
    // Left whole: leaving out "d'amande" must not leave out every "d".
    if (excluded) parsed.excludedTerms.push(clean);
    else parsed.terms.push(...clean.split(WORD_JOINER).filter(Boolean).flatMap(splitWords));
  }
  return parsed;
}

export function isEmptyTextQuery(parsed: ParsedTextQuery): boolean {
  return parsed.terms.length === 0 && parsed.phrases.length === 0;
}
