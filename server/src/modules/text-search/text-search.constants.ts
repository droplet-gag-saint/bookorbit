/** The Postgres text search configuration passages are indexed under: whole words, lowercase, without accents. */
export const TEXT_SEARCH_CONFIG = 'public.bookorbit_text';

/**
 * Formats the index reads, best first. A book with several content files is indexed from the first
 * format it has, so the same text is never stored twice and a hit opens the copy that reads best.
 */
export const TEXT_SEARCH_FORMATS = ['epub', 'kepub', 'azw3', 'mobi', 'azw', 'pdf'] as const;

/** Formats read through foliate-js, as the web reader opens them, so every passage gets a CFI. */
export const FOLIATE_TEXT_FORMATS: ReadonlySet<string> = new Set(['azw3', 'mobi', 'azw']);
