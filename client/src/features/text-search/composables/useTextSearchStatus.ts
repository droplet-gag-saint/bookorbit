import { computed, onScopeDispose, readonly, ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import type { TextSearchLibraryStatus, TextSearchStatus } from '@bookorbit/types'
import { listenToJobs } from '@/features/jobs/lib/jobs-socket'
import { fetchTextSearchStatus } from '../api/textSearchApi'

/** The indexer reports after every book, at most once a second per type; one read covers a burst. */
export const TEXT_SEARCH_STATUS_REFRESH_MS = 1_000
/** While the jobs socket is down and books wait to be read, the status is read on this timer instead. */
export const TEXT_SEARCH_STATUS_POLL_MS = 5_000
/** While the socket is down and nothing is being read, a slow timer still notices a pass starting. */
export const TEXT_SEARCH_STATUS_IDLE_POLL_MS = 60_000

const status = ref<TextSearchStatus | null>(null)
let followers = 0
let stopListening: (() => void) | null = null
let refreshTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let pollEvery = 0
let live = false
let reading = false
let readAgain = false
/** Bumped when following stops, so a read already on the wire cannot bring back a stale status. */
let generation = 0

/** Some library has books the index has not read yet, or the indexer is reading. */
export function textIndexBusy(value: TextSearchStatus | null): boolean {
  if (!value) return false
  return value.run !== null || value.pending > 0 || value.libraries.some((library) => library.indexed + library.failed < library.files)
}

async function read(): Promise<void> {
  if (reading) {
    readAgain = true
    return
  }
  reading = true
  const started = generation
  try {
    const next = await fetchTextSearchStatus()
    if (started === generation) status.value = next
  } catch {
    // Best effort: the next change or poll reads it again. Someone who may not see it gets nothing.
  } finally {
    reading = false
    if (started === generation) {
      updatePolling()
      if (readAgain) {
        readAgain = false
        schedule()
      }
    }
  }
}

function schedule(delay = TEXT_SEARCH_STATUS_REFRESH_MS): void {
  if (refreshTimer) {
    if (delay > 0) return
    clearTimeout(refreshTimer)
  }
  refreshTimer = setTimeout(() => {
    refreshTimer = null
    void read()
  }, delay)
}

/** Polls only while the socket is down: quickly while books wait to be read, slowly otherwise. */
function updatePolling(): void {
  const every = followers === 0 || live ? 0 : textIndexBusy(status.value) ? TEXT_SEARCH_STATUS_POLL_MS : TEXT_SEARCH_STATUS_IDLE_POLL_MS
  if (every === pollEvery) return
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = every > 0 ? setInterval(() => schedule(0), every) : null
  pollEvery = every
}

function stopAll(): void {
  stopListening?.()
  stopListening = null
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = null
  live = false
  updatePolling()
  generation += 1
  readAgain = false
  status.value = null
}

/**
 * Keeps the full-text index status current until the returned function is called. The indexer says
 * on the jobs socket when it starts, reads a book or finishes, and each of those reads the status
 * again. The status is for library managers: call this only for them. Callers share one reading.
 */
export function followTextSearchStatus(): () => void {
  followers += 1
  if (followers === 1) {
    stopListening = listenToJobs({
      changed: (event) => {
        if (event.type === 'text-index') schedule()
      },
      live: (isLive) => {
        live = isLive
        updatePolling()
        if (isLive) schedule(0)
      },
    })
    updatePolling()
    schedule(0)
  }
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    followers -= 1
    if (followers === 0) stopAll()
  }
}

/** Reads the status again now, such as right after a library's setting was saved. */
export function refreshTextSearchStatus(): void {
  if (followers > 0) schedule(0)
}

/**
 * About how much disk each library's text takes in the search index, for whoever already follows the
 * status. Null for a library with search off, and before anything of it is indexed.
 */
export function useLibraryIndexBytes() {
  return (libraryId: number): number | null => {
    const bytes = textSearchLibraryStatus(status.value, libraryId)?.bytes ?? 0
    return bytes > 0 ? bytes : null
  }
}

/** The shared status, for whoever already follows it. */
export function useTextSearchStatusState() {
  return readonly(status)
}

export function textSearchLibraryStatus(
  value: { readonly libraries: readonly TextSearchLibraryStatus[] } | null,
  libraryId: number | null,
): TextSearchLibraryStatus | null {
  if (!value || libraryId === null) return null
  return value.libraries.find((library) => library.libraryId === libraryId) ?? null
}

/**
 * How far the full-text index has got in one library, for its settings, followed while the calling
 * scope lives and the library is saved. `library` is null until known, for a library with search
 * off on the server, and for anyone but a library manager; `status` says whether anything was read.
 */
export function useTextSearchStatus(libraryId: MaybeRefOrGetter<number | null>) {
  let stop: (() => void) | null = null
  watch(
    () => toValue(libraryId) !== null,
    (saved) => {
      if (saved && !stop) stop = followTextSearchStatus()
      if (!saved && stop) {
        stop()
        stop = null
      }
    },
    { immediate: true },
  )
  onScopeDispose(() => stop?.())
  return {
    status: readonly(status),
    library: computed(() => textSearchLibraryStatus(status.value, toValue(libraryId))),
  }
}
