import { useI18n } from 'vue-i18n'
import { formatNumber } from '@/i18n/formatters'
import { useScanProgress } from '@/features/scanner/composables/useScanProgress'
import { textSearchLibraryStatus, useTextSearchStatusState } from '@/features/text-search/composables/useTextSearchStatus'

/** Work in progress on a library row: a book scan, or the full-text index reading its books. */
export interface SidebarItemActivity {
  kind: 'scan' | 'index'
  pct: number
  barWidth: string
  label: string
}

interface ActivityTarget {
  id: number
}

const INDETERMINATE_SCAN_WIDTH = '30%'

export function useSidebarLibraryActivity() {
  const { t } = useI18n()
  const { subscribeLibrary: subscribeScan, getProgress } = useScanProgress()
  const indexStatus = useTextSearchStatusState()

  function scanActivity(library: ActivityTarget): SidebarItemActivity | null {
    const progress = getProgress(library.id)
    if (progress?.status !== 'running') return null
    const pct = progress.total > 0 ? Math.floor((progress.processed / progress.total) * 100) : 0
    return {
      kind: 'scan',
      pct,
      barWidth: progress.total > 0 ? `${pct}%` : INDETERMINATE_SCAN_WIDTH,
      label: t('components.sidebar.scanProgress', {
        processed: formatNumber(progress.processed),
        total: formatNumber(progress.total),
      }),
    }
  }

  /** Only while the indexer has this library's books queued; the status reaches library managers alone. */
  function indexActivity(library: ActivityTarget): SidebarItemActivity | null {
    const status = textSearchLibraryStatus(indexStatus.value, library.id)
    if (!status || status.queued === 0 || status.files === 0) return null
    const read = Math.min(status.files, status.indexed + status.failed)
    const pct = Math.floor((read / status.files) * 100)
    return {
      kind: 'index',
      pct,
      barWidth: `${pct}%`,
      label: t('components.sidebar.indexProgress', { processed: formatNumber(read), total: formatNumber(status.files) }),
    }
  }

  /** The scan first: it decides which books there are to index. */
  function activityFor(library: ActivityTarget): SidebarItemActivity[] {
    return [scanActivity(library), indexActivity(library)].filter((activity): activity is SidebarItemActivity => activity !== null)
  }

  function subscribe(library: ActivityTarget): void {
    subscribeScan(library.id)
  }

  return { activityFor, subscribe }
}
