import type { TextSearchHit } from '@bookorbit/types'
import type { RouteLocationRaw } from 'vue-router'
import { parseSnippet } from './snippet'

/** Words the reader marks at most, so a long query cannot turn the page into outlines. */
export const READER_MARK_MAX_TERMS = 8
const MIN_TERM_LENGTH = 2

/**
 * The words the snippet highlights, as they are spelt in the book: the server matched them by stem,
 * so the reader looks for the forms that are really there rather than what was typed.
 */
export function snippetTerms(snippet: string): string[] {
  const terms = new Set<string>()
  for (const part of parseSnippet(snippet)) {
    if (!part.mark) continue
    for (const word of part.text.split(/\s+/)) {
      const term = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').toLowerCase()
      if (term.length >= MIN_TERM_LENGTH) terms.add(term)
      if (terms.size === READER_MARK_MAX_TERMS) return [...terms]
    }
  }
  return [...terms]
}

/**
 * Opens the reader on a matching passage in Peek mode, so looking something up leaves the reading
 * position and status alone, with the matched words to mark there. A PDF opens at the passage's page.
 * Without either the reader opens where the reader left off.
 */
export function textSearchReaderRoute(hit: Pick<TextSearchHit, 'bookId' | 'fileId' | 'format' | 'section' | 'cfi' | 'snippet'>): RouteLocationRaw {
  const query: Record<string, string> = { format: hit.format, mode: 'peek' }
  if (hit.format === 'pdf') {
    query.page = String(hit.section + 1)
  } else if (hit.cfi) {
    query.cfi = hit.cfi
    const terms = snippetTerms(hit.snippet)
    if (terms.length > 0) query.hl = terms.join(' ')
  }
  return { name: 'reader', params: { bookId: hit.bookId, fileId: hit.fileId }, query }
}

/** Where in the book a passage is: its chapter, or for a PDF its page. */
export function passagePlace(
  hit: Pick<TextSearchHit, 'format' | 'section' | 'chapterTitle'>,
  t: (key: string, values: Record<string, unknown>) => string,
): string | null {
  if (hit.chapterTitle) return hit.chapterTitle
  return hit.format === 'pdf' ? t('textSearch.page', { page: hit.section + 1 }) : null
}

export function textSearchPageRoute(q: string): RouteLocationRaw {
  return { name: 'text-search', query: { q } }
}
