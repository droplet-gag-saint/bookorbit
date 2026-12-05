import { describe, expect, it, vi } from 'vitest'
import { LINKED_MARK_MAX_MATCHES, linkedTerms, useLinkedTermMarks, type TermMarkView } from '../useLinkedTermMarks'

/** A view whose chapter 3 holds each word at the CFIs given. */
function fakeView(matches: Record<string, string[]>) {
  type SearchOpts = { query: string; index: number; matchWholeWords: boolean }
  const view = {
    resolveNavigation: vi.fn<(target: string) => Promise<{ index: number }>>(() => Promise.resolve({ index: 3 })),
    search: vi.fn<(opts: SearchOpts) => AsyncGenerator<unknown>>(async function* ({ query }) {
      for (const cfi of matches[query] ?? []) yield { cfi, excerpt: {} }
      yield 'done'
    }),
    clearSearch: vi.fn<() => void>(),
    addAnnotation: vi.fn<(annotation: { value: string }) => void>(),
    deleteAnnotation: vi.fn<(annotation: { value: string }) => void>(),
  }
  return view satisfies TermMarkView
}

describe('linkedTerms', () => {
  it('splits the link words on spaces, once each, leaving out what is too short or too long', () => {
    expect(linkedTerms(' Babel  fish babel a ' + 'x'.repeat(51))).toEqual(['babel', 'fish'])
    expect(linkedTerms(undefined)).toEqual([])
    expect(linkedTerms(['babel'])).toEqual([])
  })
})

describe('useLinkedTermMarks', () => {
  it('outlines every word it finds in the chapter the link opened at, after the last search', async () => {
    const view = fakeView({ babel: ['c1', 'c2'], fish: ['c2', 'c3'] })
    await useLinkedTermMarks().mark(view, 'epubcfi(/6/8!/4/2)', ['babel', 'fish'])

    expect(view.resolveNavigation).toHaveBeenCalledWith('epubcfi(/6/8!/4/2)')
    expect(view.search).toHaveBeenCalledWith({ query: 'babel', index: 3, matchWholeWords: true })
    expect(view.search).toHaveBeenCalledWith({ query: 'fish', index: 3, matchWholeWords: true })
    expect(view.clearSearch.mock.invocationCallOrder[0]).toBeLessThan(view.addAnnotation.mock.invocationCallOrder[0]!)
    expect(view.addAnnotation.mock.calls.map(([annotation]) => annotation.value)).toEqual([
      'foliate-search:c1',
      'foliate-search:c2',
      'foliate-search:c3',
    ])
  })

  it('removes its outlines when cleared, such as when the reader searches the book itself', async () => {
    const view = fakeView({ babel: ['c1'] })
    const marks = useLinkedTermMarks()
    await marks.mark(view, 'cfi', ['babel'])
    marks.clear(view)
    expect(view.deleteAnnotation).toHaveBeenCalledWith({ value: 'foliate-search:c1' })
  })

  it('stops at a limit, so a common word cannot outline a whole chapter', async () => {
    const view = fakeView({ the: Array.from({ length: LINKED_MARK_MAX_MATCHES + 50 }, (_, i) => `c${i}`) })
    await useLinkedTermMarks().mark(view, 'cfi', ['the'])
    expect(view.addAnnotation).toHaveBeenCalledTimes(LINKED_MARK_MAX_MATCHES)
  })
})
