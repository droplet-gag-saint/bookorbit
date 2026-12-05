import type { TextSearchGroup, TextSearchResponse, TextSearchStatus } from '@bookorbit/types'
import { api } from '@/lib/api'

export interface TextSearchParams {
  q: string
  group?: TextSearchGroup
  bookId?: number
  libraryId?: number
  limit?: number
  offset?: number
}

export async function fetchTextSearch(params: TextSearchParams, signal?: AbortSignal): Promise<TextSearchResponse> {
  const query = new URLSearchParams({ q: params.q })
  if (params.group) query.set('group', params.group)
  if (params.bookId !== undefined) query.set('bookId', String(params.bookId))
  if (params.libraryId !== undefined) query.set('libraryId', String(params.libraryId))
  if (params.limit !== undefined) query.set('limit', String(params.limit))
  if (params.offset !== undefined) query.set('offset', String(params.offset))
  const res = await api(`/api/v1/search/text?${query}`, { signal })
  if (!res.ok) throw new Error(`Full-text search failed: HTTP ${res.status}`)
  return res.json()
}

export async function fetchTextSearchStatus(signal?: AbortSignal): Promise<TextSearchStatus> {
  const res = await api('/api/v1/search/text/status', { signal })
  if (!res.ok) throw new Error(`Full-text search status failed: HTTP ${res.status}`)
  return res.json()
}
