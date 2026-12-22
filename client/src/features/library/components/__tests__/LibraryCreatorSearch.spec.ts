import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TextSearchLibraryStatus, TextSearchStatus } from '@bookorbit/types'

import LibraryCreatorSearch from '../LibraryCreatorSearch.vue'

const fetchTextSearchStatus = vi.hoisted(() => vi.fn<() => Promise<TextSearchStatus>>())
vi.mock('@/features/text-search/api/textSearchApi', () => ({ fetchTextSearchStatus }))
vi.mock('@/features/jobs/lib/jobs-socket', () => ({ listenToJobs: () => () => undefined }))

function statusOf(library: Partial<TextSearchLibraryStatus> | null, run: TextSearchStatus['run'] = null): TextSearchStatus {
  return {
    libraries: library
      ? [{ libraryId: 7, files: 1200, indexed: 1200, failed: 0, scanned: 0, passages: 600000, queued: 0, bytes: 0, lastIndexedAt: null, ...library }]
      : [],
    pending: library?.queued ?? 0,
    bytes: 0,
    run,
  }
}

async function mountSaved(fullTextSearch: boolean, status: TextSearchStatus) {
  fetchTextSearchStatus.mockResolvedValue(status)
  const wrapper = mount(LibraryCreatorSearch, { props: { fullTextSearch, libraryId: 7 } })
  await flushPromises()
  await vi.advanceTimersByTimeAsync(0)
  await flushPromises()
  return wrapper
}

describe('LibraryCreatorSearch', () => {
  it('turns full-text search on and off', async () => {
    const wrapper = mount(LibraryCreatorSearch, { props: { fullTextSearch: false } })
    const toggle = wrapper.get('[aria-describedby="library-full-text-search-hint"]')
    expect(toggle.attributes('aria-label')).toBe('Full-text search')
    await toggle.trigger('click')
    expect(wrapper.emitted('update:fullTextSearch')).toEqual([[true]])
    expect(fetchTextSearchStatus).not.toHaveBeenCalled()
  })

  describe('index progress for a saved library', () => {
    afterEach(() => {
      vi.useRealTimers()
      fetchTextSearchStatus.mockReset()
    })

    it('shows a bar, the count and the book being read while it indexes', async () => {
      vi.useFakeTimers()
      const wrapper = await mountSaved(
        true,
        statusOf(
          { indexed: 400, failed: 2, queued: 798 },
          { startedAt: '', done: 402, total: 1200, failed: 2, current: { libraryId: 7, bookId: 1, title: 'Gilead' } },
        ),
      )
      expect(wrapper.get('[role="progressbar"]').attributes('aria-valuenow')).toBe('33')
      expect(wrapper.text()).toContain('400 of 1,200 books indexed. 2 books could not be read')
      expect(wrapper.text()).toContain('Reading Gilead')
      wrapper.unmount()
    })

    it('says when the books wait for the indexer to pick them up', async () => {
      vi.useFakeTimers()
      const wrapper = await mountSaved(true, statusOf({ indexed: 0, queued: 0 }))
      expect(wrapper.text()).toContain('Waiting to start')
      wrapper.unmount()
    })

    it('shows the size and when it was last updated once every book is read', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-05T16:10:00Z'))
      const wrapper = await mountSaved(true, statusOf({ bytes: 127 * 1024 * 1024, lastIndexedAt: '2026-12-05T16:05:00Z' }))
      expect(wrapper.find('[role="progressbar"]').exists()).toBe(false)
      expect(wrapper.text()).toContain('1,200 of 1,200 books indexed')
      expect(wrapper.text()).toContain('About 127 MB on disk, last updated 5 minutes ago')
      wrapper.unmount()
    })

    it('says how many scanned PDFs have no text yet', async () => {
      vi.useFakeTimers()
      const wrapper = await mountSaved(true, statusOf({ scanned: 28 }))
      expect(wrapper.text()).toContain('1,200 of 1,200 books indexed. 28 scanned PDFs have no text yet')
      wrapper.unmount()
    })

    it('says what saving will do when the switch differs from the server', async () => {
      vi.useFakeTimers()
      const turningOn = await mountSaved(true, statusOf(null))
      expect(turningOn.text()).toContain('Indexing starts when you save.')
      turningOn.unmount()

      const turningOff = await mountSaved(false, statusOf({}))
      expect(turningOff.text()).toContain("Saving removes this library's text from the index.")
      turningOff.unmount()
    })
  })
})
