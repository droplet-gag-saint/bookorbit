import { describe, expect, it } from 'vitest'
import { passagePlace, READER_MARK_MAX_TERMS, snippetTerms, textSearchReaderRoute } from '../lib/textSearchReaderRoute'

describe('textSearchReaderRoute', () => {
  it('opens the passage in Peek mode, in its own format, with the matched words to mark', () => {
    expect(
      textSearchReaderRoute({
        bookId: 4,
        fileId: 12,
        format: 'kepub',
        section: 3,
        cfi: 'epubcfi(/6/8!/4/2,/1:0,/3:57)',
        snippet: 'put the <mark>Babel</mark> <mark>fish</mark> in your <mark>ear</mark>',
      }),
    ).toEqual({
      name: 'reader',
      params: { bookId: 4, fileId: 12 },
      query: { format: 'kepub', mode: 'peek', cfi: 'epubcfi(/6/8!/4/2,/1:0,/3:57)', hl: 'babel fish ear' },
    })
  })

  it('opens the book without a position or marks when the passage has none', () => {
    expect(textSearchReaderRoute({ bookId: 4, fileId: 12, format: 'epub', section: 0, cfi: null, snippet: 'the <mark>fish</mark>' })).toEqual({
      name: 'reader',
      params: { bookId: 4, fileId: 12 },
      query: { format: 'epub', mode: 'peek' },
    })
  })

  it("opens a PDF at the passage's page", () => {
    expect(textSearchReaderRoute({ bookId: 4, fileId: 12, format: 'pdf', section: 41, cfi: null, snippet: 'the <mark>fish</mark>' })).toEqual({
      name: 'reader',
      params: { bookId: 4, fileId: 12 },
      query: { format: 'pdf', mode: 'peek', page: '42' },
    })
  })
})

describe('passagePlace', () => {
  const t = (key: string, values: Record<string, unknown>) => `${key}:${String(values.page)}`

  it('names the chapter, or for a PDF without one the page', () => {
    expect(passagePlace({ format: 'mobi', section: 4, chapterTitle: 'Chapter V' }, t)).toBe('Chapter V')
    expect(passagePlace({ format: 'pdf', section: 41, chapterTitle: null }, t)).toBe('textSearch.page:42')
    expect(passagePlace({ format: 'epub', section: 4, chapterTitle: null }, t)).toBeNull()
  })
})

describe('snippetTerms', () => {
  it('takes each marked word once, as spelt in the book, without the punctuation around it', () => {
    expect(snippetTerms('<mark>Running</mark>, he ran. <mark>running!</mark> &amp; <mark>“Ishmael”</mark>')).toEqual(['running', 'ishmael'])
  })

  it('leaves out one-letter marks and stops at the limit', () => {
    const snippet = Array.from({ length: 12 }, (_, i) => `<mark>word${i}</mark>`).join(' ') + ' <mark>a</mark>'
    expect(snippetTerms(snippet)).toHaveLength(READER_MARK_MAX_TERMS)
    expect(snippetTerms('<mark>a</mark> <mark>to</mark>')).toEqual(['to'])
  })
})
