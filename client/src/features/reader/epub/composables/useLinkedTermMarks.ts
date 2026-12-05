/** Foliate draws annotations with this prefix as outlines, the way in-book search marks its matches. */
const SEARCH_PREFIX = 'foliate-search:'
/** Matches marked at most, so a common word cannot outline a whole chapter. */
export const LINKED_MARK_MAX_MATCHES = 200
const MAX_TERMS = 8
const MAX_TERM_LENGTH = 50

interface SectionSearchResult {
  cfi?: string
}

/** The parts of foliate's view this needs. */
export interface TermMarkView {
  resolveNavigation(target: string): Promise<{ index?: number } | undefined> | { index?: number } | undefined
  search(opts: { query: string; index: number; matchWholeWords: boolean }): AsyncIterable<unknown>
  clearSearch?(): void
  addAnnotation(annotation: { value: string }): unknown
  deleteAnnotation(annotation: { value: string }): unknown
}

/** The words a link asks to mark: `hl`, split on spaces, each kept once, within limits. */
export function linkedTerms(raw: unknown): string[] {
  if (typeof raw !== 'string') return []
  const terms = new Set<string>()
  for (const word of raw.split(/\s+/)) {
    const term = word.trim().toLowerCase()
    if (term.length >= 2 && term.length <= MAX_TERM_LENGTH) terms.add(term)
    if (terms.size === MAX_TERMS) break
  }
  return [...terms]
}

function hasCfi(result: unknown): result is SectionSearchResult & { cfi: string } {
  return typeof result === 'object' && result !== null && typeof (result as SectionSearchResult).cfi === 'string'
}

/**
 * Outlines the words a full-text search matched, in the chapter a link opened at. Foliate's search
 * clears the last search's outlines each time it runs, so each word is searched in turn and every
 * match is outlined once all have been found. The outlines stay until the reader searches the book
 * itself, or the chapter is laid out again.
 */
export function useLinkedTermMarks() {
  let drawn: string[] = []
  let generation = 0

  function clear(view: TermMarkView | null): void {
    generation += 1
    if (view) for (const value of drawn) void view.deleteAnnotation({ value })
    drawn = []
  }

  async function mark(view: TermMarkView, cfi: string, terms: readonly string[]): Promise<void> {
    clear(view)
    if (terms.length === 0) return
    const started = generation
    const index = (await view.resolveNavigation(cfi))?.index
    if (typeof index !== 'number') return
    const found = new Set<string>()
    for (const term of terms) {
      for await (const result of view.search({ query: term, index, matchWholeWords: true })) {
        if (started !== generation) return
        if (hasCfi(result)) found.add(result.cfi)
        if (found.size >= LINKED_MARK_MAX_MATCHES) break
      }
      if (found.size >= LINKED_MARK_MAX_MATCHES) break
    }
    // Drops foliate's record of the last word's search, which would otherwise be all it redraws.
    view.clearSearch?.()
    if (started !== generation) return
    drawn = [...found].map((match) => SEARCH_PREFIX + match)
    for (const value of drawn) void view.addAnnotation({ value })
  }

  return { mark, clear }
}
