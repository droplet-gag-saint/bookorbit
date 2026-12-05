import { describe, expect, it } from 'vitest'
import { parseSnippet } from '../lib/snippet'

describe('parseSnippet', () => {
  it('splits marked words from the text around them', () => {
    expect(parseSnippet('forty-two barrels of <mark>pickled</mark> <mark>herring</mark> on the quay')).toEqual([
      { text: 'forty-two barrels of ', mark: false },
      { text: 'pickled', mark: true },
      { text: ' ', mark: false },
      { text: 'herring', mark: true },
      { text: ' on the quay', mark: false },
    ])
  })

  it('gives back the escaped characters as text, so markup in a book never renders', () => {
    expect(parseSnippet('&lt;b&gt;Tom &amp; <mark>Jerry</mark>&lt;/b&gt; &amp;lt;')).toEqual([
      { text: '<b>Tom & ', mark: false },
      { text: 'Jerry', mark: true },
      { text: '</b> &lt;', mark: false },
    ])
  })

  it('reads a snippet with nothing marked as one run', () => {
    expect(parseSnippet('Call me Ishmael.')).toEqual([{ text: 'Call me Ishmael.', mark: false }])
    expect(parseSnippet('')).toEqual([])
  })
})
