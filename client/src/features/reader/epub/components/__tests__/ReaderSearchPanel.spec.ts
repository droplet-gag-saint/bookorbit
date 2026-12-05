import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TextSearchResponse } from '@bookorbit/types'
import ReaderSearchPanel from '../ReaderSearchPanel.vue'
import { MIN_SEARCH_QUERY_LENGTH } from '../../composables/useSearch'

const fetchTextSearch = vi.hoisted(() => vi.fn<(params: { q: string }) => Promise<TextSearchResponse>>())
vi.mock('@/features/text-search/api/textSearchApi', () => ({ fetchTextSearch }))

function textResponse(q: string, total: number, available = true): TextSearchResponse {
  return { query: q, group: 'book', total, tookMs: 5, hits: [], corrections: {}, available }
}

const globalStubs = {
  stubs: {
    Tooltip: { template: '<div><slot /></div>' },
    TooltipTrigger: { template: '<div><slot /></div>' },
    TooltipContent: { template: '<div><slot /></div>' },
  },
}

describe('ReaderSearchPanel', () => {
  beforeEach(() => {
    fetchTextSearch.mockReset()
    fetchTextSearch.mockImplementation((params) => Promise.resolve(textResponse(params.q, 0, false)))
  })

  describe('searching every book', () => {
    async function typed(query: string, response: (q: string) => TextSearchResponse) {
      vi.useFakeTimers()
      fetchTextSearch.mockImplementation((params) => Promise.resolve(response(params.q)))
      const wrapper = mount(ReaderSearchPanel, { props: { results: [], isSearching: false }, global: globalStubs })
      await wrapper.get('input').setValue(query)
      await vi.advanceTimersByTimeAsync(600)
      await flushPromises()
      return wrapper
    }

    // Vue ignores a click older than its listener, so the clock stays fake until the test ends.
    afterEach(() => {
      vi.useRealTimers()
    })

    it('offers the words in other books, with how many hold them, and asks for a count only', async () => {
      const wrapper = await typed('babel fish', (q) => textResponse(q, 35))
      expect(fetchTextSearch).toHaveBeenCalledWith({ q: 'babel fish', group: 'book', limit: 1 }, expect.any(AbortSignal))
      const row = wrapper.get('[data-testid="reader-search-all-books"]')
      expect(row.text()).toContain('Search all books')
      expect(row.text()).toContain('Found in 35 books')
      await row.trigger('click')
      expect(wrapper.emitted('searchAllBooks')).toEqual([['babel fish']])
    })

    it('offers nothing where no library has full-text search on, or no book holds the words', async () => {
      const off = await typed('babel fish', (q) => textResponse(q, 35, false))
      expect(off.find('[data-testid="reader-search-all-books"]').exists()).toBe(false)
      const none = await typed('babel fish', (q) => textResponse(q, 0))
      expect(none.find('[data-testid="reader-search-all-books"]').exists()).toBe(false)
    })

    it('does not ask for words shorter than full-text search takes', async () => {
      await typed('ab', (q) => textResponse(q, 3))
      expect(fetchTextSearch).not.toHaveBeenCalled()
    })
  })

  it('debounces search input and emits trimmed query', async () => {
    vi.useFakeTimers()

    const wrapper = mount(ReaderSearchPanel, {
      props: {
        results: [],
        isSearching: false,
      },
      global: globalStubs,
    })

    await wrapper.get('input').setValue('  dragons  ')

    vi.advanceTimersByTime(599)
    expect(wrapper.emitted('search')).toBeUndefined()

    vi.advanceTimersByTime(1)
    expect(wrapper.emitted('search')?.[0]).toEqual(['dragons'])

    vi.useRealTimers()
  })

  it('requires minimum query length before searching', async () => {
    vi.useFakeTimers()

    const wrapper = mount(ReaderSearchPanel, {
      props: {
        results: [],
        isSearching: false,
      },
      global: globalStubs,
    })

    await wrapper.get('input').setValue('x'.repeat(MIN_SEARCH_QUERY_LENGTH - 1))

    vi.advanceTimersByTime(700)
    expect(wrapper.emitted('search')).toBeUndefined()
    expect(wrapper.emitted('clear')?.length).toBe(1)
    expect(wrapper.text()).toContain(`Type at least ${MIN_SEARCH_QUERY_LENGTH} characters`)

    vi.useRealTimers()
  })

  it('emits clear when input becomes empty and when clear button is clicked', async () => {
    const wrapper = mount(ReaderSearchPanel, {
      props: {
        results: [],
        isSearching: false,
      },
      global: globalStubs,
    })

    await wrapper.get('input').setValue('abc')
    await wrapper.get('input').setValue('')

    expect(wrapper.emitted('clear')?.length).toBe(1)

    await wrapper.get('input').setValue('again')
    await wrapper.get('button[class*="w-6"]').trigger('click')

    expect(wrapper.emitted('clear')?.length).toBe(3)
  })

  it('emits navigate and close actions from UI interactions', async () => {
    const wrapper = mount(ReaderSearchPanel, {
      props: {
        initialQuery: 'dragons',
        isSearching: false,
        results: [
          {
            cfi: 'epubcfi(/6/4)',
            sectionTitle: 'Chapter 1',
            excerpt: { pre: 'A ', match: 'dragon', post: ' appears' },
          },
        ],
      },
      global: globalStubs,
    })

    await wrapper.get('li').trigger('click')
    expect(wrapper.emitted('navigate')?.[0]).toEqual(['epubcfi(/6/4)'])

    const dismissOverlay = wrapper.find('.fixed.inset-0.z-50.flex.justify-end > .flex-1')
    expect(dismissOverlay.exists()).toBe(true)
    await dismissOverlay.trigger('click')
    expect(wrapper.emitted('close')?.length).toBe(1)
  })

  it('does not emit navigate when navigation is locked', async () => {
    const wrapper = mount(ReaderSearchPanel, {
      props: {
        initialQuery: 'dragons',
        isSearching: false,
        navigationLocked: true,
        results: [
          {
            cfi: 'epubcfi(/6/4)',
            sectionTitle: 'Chapter 1',
            excerpt: { pre: 'A ', match: 'dragon', post: ' appears' },
          },
        ],
      },
      global: globalStubs,
    })

    await wrapper.get('li').trigger('click')
    expect(wrapper.emitted('navigate')).toBeUndefined()
  })
})
