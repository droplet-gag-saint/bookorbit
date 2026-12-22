import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ref } from 'vue'
import type { ScanProgressEvent, TextSearchLibraryStatus, TextSearchStatus } from '@bookorbit/types'
import { useSidebarLibraryActivity } from '../useSidebarLibraryActivity'

const mocks = vi.hoisted(() => ({
  scans: new Map<number, Partial<ScanProgressEvent>>(),
  subscribeScan: undefined as unknown as Mock<(libraryId: number) => void>,
  indexStatus: null as unknown as { value: TextSearchStatus | null },
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key) }),
}))

vi.mock('@/features/scanner/composables/useScanProgress', () => ({
  useScanProgress: () => ({
    subscribeLibrary: mocks.subscribeScan,
    getProgress: (libraryId: number) => mocks.scans.get(libraryId),
  }),
}))

vi.mock('@/features/text-search/composables/useTextSearchStatus', () => ({
  useTextSearchStatusState: () => mocks.indexStatus,
  textSearchLibraryStatus: (value: TextSearchStatus | null, libraryId: number) =>
    value?.libraries.find((library) => library.libraryId === libraryId) ?? null,
}))

function indexed(library: Partial<TextSearchLibraryStatus>): TextSearchStatus {
  return {
    libraries: [{ libraryId: 1, files: 300, indexed: 0, failed: 0, scanned: 0, passages: 0, queued: 0, bytes: 0, lastIndexedAt: null, ...library }],
    pending: library.queued ?? 0,
    bytes: 0,
    run: null,
  }
}

describe('useSidebarLibraryActivity', () => {
  beforeEach(() => {
    mocks.scans.clear()
    mocks.subscribeScan = vi.fn<(libraryId: number) => void>()
    mocks.indexStatus = ref<TextSearchStatus | null>(null)
  })

  const library = { id: 1 }

  it('reports nothing unless a scan is running or the index is reading the library', () => {
    const { activityFor } = useSidebarLibraryActivity()
    expect(activityFor(library)).toEqual([])

    mocks.scans.set(1, { status: 'completed', processed: 10, total: 10 })
    mocks.indexStatus.value = indexed({ indexed: 300 })
    expect(activityFor(library)).toEqual([])
  })

  it('reports a running scan as a floored percentage of its total', () => {
    mocks.scans.set(1, { status: 'running', processed: 1, total: 3 })

    expect(useSidebarLibraryActivity().activityFor(library)).toEqual([
      {
        kind: 'scan',
        pct: 33,
        barWidth: '33%',
        label: 'components.sidebar.scanProgress {"processed":"1","total":"3"}',
      },
    ])
  })

  it('shows a fixed sliver while the scan has no total yet', () => {
    mocks.scans.set(1, { status: 'running', processed: 0, total: 0 })

    expect(useSidebarLibraryActivity().activityFor(library)[0]).toMatchObject({ pct: 0, barWidth: '30%' })
  })

  it('adds a second bar while the index reads the library, unreadable books counted as read', () => {
    mocks.scans.set(1, { status: 'running', processed: 1, total: 3 })
    mocks.indexStatus.value = indexed({ indexed: 112, failed: 1, queued: 187 })

    const [scan, index] = useSidebarLibraryActivity().activityFor(library)
    expect(scan?.kind).toBe('scan')
    expect(index).toEqual({
      kind: 'index',
      pct: 37,
      barWidth: '37%',
      label: 'components.sidebar.indexProgress {"processed":"113","total":"300"}',
    })
  })

  it('shows no index bar for books waiting for the next check, since nothing reads them yet', () => {
    mocks.indexStatus.value = indexed({ indexed: 10, queued: 0 })

    expect(useSidebarLibraryActivity().activityFor(library)).toEqual([])
  })

  it('subscribes to the scan channel', () => {
    useSidebarLibraryActivity().subscribe({ id: 1 })

    expect(mocks.subscribeScan).toHaveBeenCalledWith(1)
  })
})
