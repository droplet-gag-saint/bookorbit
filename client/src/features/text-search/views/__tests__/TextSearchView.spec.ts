import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import type { TextSearchHit, TextSearchResponse } from '@bookorbit/types'
import type { TextSearchParams } from '../../api/textSearchApi'
import TextSearchView from '../TextSearchView.vue'

const fetchTextSearch = vi.hoisted(() => vi.fn<(params: TextSearchParams) => Promise<TextSearchResponse>>())
vi.mock('../../api/textSearchApi', () => ({ fetchTextSearch }))

function hit(passageId: string, snippet: string): TextSearchHit {
  const book = { id: 4, title: 'Herring', authors: [], files: [], coverVersion: null }
  return {
    passageId,
    bookId: 4,
    fileId: 12,
    format: 'epub',
    book,
    section: 0,
    chapterTitle: null,
    snippet,
    cfi: null,
    matchCount: 2,
    score: 1,
  } as never
}

async function setup() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/search', name: 'text-search', component: TextSearchView },
      { path: '/books/:bookId', name: 'book-detail', component: { template: '<p>book</p>' } },
      {
        path: '/read/:bookId/:fileId?',
        name: 'reader',
        component: () => new Promise((resolve) => setTimeout(() => resolve({ template: '<p>reader</p>' }), 600)),
      },
    ],
  })
  await router.push({ name: 'text-search', query: { q: 'pickled herring' } })
  const wrapper = mount(RouterView, {
    global: {
      plugins: [router],
      stubs: { BookCoverImage: true, PageTitleRow: true, TextSearchPassage: { props: ['hit'], template: '<q>{{ hit.snippet }}</q>' } },
    },
  })
  await flushPromises()
  return { router, wrapper }
}

describe('TextSearchView', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    fetchTextSearch.mockReset()
    fetchTextSearch.mockImplementation(({ q, group }) =>
      Promise.resolve({
        query: q,
        group: group ?? 'book',
        total: 1,
        tookMs: 1,
        hits: group === 'passage' ? [hit('12:3', `best for ${q}`), hit('12:9', `also for ${q}`)] : [hit('12:3', `best for ${q}`)],
        corrections: {},
        available: true,
      }),
    )
  })
  // Vue ignores a click older than its listener, so the clock stays fake until the test ends.
  afterEach(() => void vi.useRealTimers())

  it('leaves the next page alone when a result is opened right after typing', async () => {
    const { router, wrapper } = await setup()
    await wrapper.get('input').setValue('pickled herrings')
    const opening = router.push({ name: 'reader', params: { bookId: 4 }, query: { mode: 'peek' } })
    await vi.advanceTimersByTimeAsync(1_000)
    await opening
    expect(router.currentRoute.value.fullPath).toBe('/read/4?mode=peek')
  })

  it('searches after a pause in typing, still on its own page', async () => {
    const { router, wrapper } = await setup()
    await wrapper.get('input').setValue('barrels')
    await vi.advanceTimersByTimeAsync(500)
    expect(router.currentRoute.value.fullPath).toBe('/search?q=barrels')
  })

  it('drops the passages of the search before when a new one finds the same best passage', async () => {
    const { router, wrapper } = await setup()
    await wrapper.get('button[aria-expanded]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('also for pickled herring')

    await router.push({ name: 'text-search', query: { q: 'herring barrels' } })
    await flushPromises()
    expect(wrapper.text()).toContain('best for herring barrels')
    expect(wrapper.text()).not.toContain('pickled')
    expect(wrapper.get('button[aria-expanded]').attributes('aria-expanded')).toBe('false')
  })
})
