import { ref, toValue, watch, type MaybeRefOrGetter } from 'vue'
import type { TextSearchResponse } from '@bookorbit/types'
import { fetchTextSearch, type TextSearchParams } from '../api/textSearchApi'

export const TEXT_SEARCH_MIN_LENGTH = 3

export interface UseTextSearchOptions {
  /** Wait this long after the last keystroke. Searching the text of every book costs more than a title lookup. */
  debounceMs?: number
}

/**
 * Searches the text of books as the query changes. Only the newest request's answer is kept: a
 * slower answer to an earlier query is dropped. Queries shorter than three characters search
 * nothing.
 */
export function useTextSearch(params: MaybeRefOrGetter<TextSearchParams | null>, options: UseTextSearchOptions = {}) {
  const response = ref<TextSearchResponse | null>(null)
  const loading = ref(false)
  const failed = ref(false)
  let timer: ReturnType<typeof setTimeout> | null = null
  let controller: AbortController | null = null

  function cancel() {
    if (timer) clearTimeout(timer)
    timer = null
    controller?.abort()
    controller = null
  }

  async function run(request: TextSearchParams) {
    const requestController = new AbortController()
    controller = requestController
    loading.value = true
    failed.value = false
    try {
      const result = await fetchTextSearch(request, requestController.signal)
      if (requestController.signal.aborted) return
      response.value = result
    } catch {
      if (requestController.signal.aborted) return
      response.value = null
      failed.value = true
    } finally {
      if (controller === requestController) loading.value = false
    }
  }

  watch(
    () => {
      const request = toValue(params)
      return request ? JSON.stringify({ ...request, q: request.q.trim() }) : null
    },
    (key) => {
      cancel()
      const request = key ? (JSON.parse(key) as TextSearchParams) : null
      if (!request || request.q.length < TEXT_SEARCH_MIN_LENGTH) {
        response.value = null
        loading.value = false
        failed.value = false
        return
      }
      const delay = options.debounceMs ?? 0
      loading.value = true
      if (delay > 0) timer = setTimeout(() => void run(request), delay)
      else void run(request)
    },
    { immediate: true },
  )

  return { response, loading, failed, cancel }
}
