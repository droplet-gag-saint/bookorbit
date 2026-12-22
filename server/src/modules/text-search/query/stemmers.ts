import { normaliseLanguage } from '../../story-guides/text/story-language';

/** Used when no book says what language it is in. */
export const FALLBACK_STEMMER = 'english_stem';

/** Book languages, in any spelling, as the names Postgres gives its stemming dictionaries, whether or not it has one. */
export function stemmerNames(languages: readonly string[]): string[] {
  const names = new Intl.DisplayNames(['en'], { type: 'language' });
  // Metadata can hold anything, and Intl throws on what is not a language code.
  const codes = languages.map(normaliseLanguage).filter((code) => code !== null && /^[a-z]{2,3}$/.test(code)) as string[];
  return [...new Set(codes)].map((code) => `${names.of(code)?.toLowerCase()}_stem`);
}
