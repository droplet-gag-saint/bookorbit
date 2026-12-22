<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { Loader2, Search, TextSearch } from '@lucide/vue'
import PageTitleRow from '@/components/page-header/PageTitleRow.vue'
import PaginationNav from '@/components/PaginationNav.vue'
import { formatNumber } from '@/i18n/formatters'
import TextSearchBookResult from '../components/TextSearchBookResult.vue'
import { TEXT_SEARCH_MIN_LENGTH, useTextSearch } from '../composables/useTextSearch'

const PAGE_SIZE = 20
/** The server pages no further than this offset; deeper results are better found by a sharper query. */
const MAX_OFFSET = 200
const INPUT_DEBOUNCE_MS = 400

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const routeQuery = computed(() => (typeof route.query.q === 'string' ? route.query.q : ''))
const page = computed(() => {
  const value = Number(route.query.page)
  return Number.isInteger(value) && value > 1 ? value : 1
})

const input = ref(routeQuery.value)
let inputTimer: ReturnType<typeof setTimeout> | null = null

watch(routeQuery, (q) => {
  if (q !== input.value.trim()) input.value = q
})

const { response, loading, failed } = useTextSearch(() =>
  routeQuery.value.trim() ? { q: routeQuery.value.trim(), group: 'book' as const, limit: PAGE_SIZE, offset: (page.value - 1) * PAGE_SIZE } : null,
)

const totalPages = computed(() => {
  const total = response.value?.total ?? 0
  return Math.min(Math.ceil(total / PAGE_SIZE), MAX_OFFSET / PAGE_SIZE + 1)
})

const corrections = computed(() => Object.entries(response.value?.corrections ?? {}))
const tooShort = computed(() => routeQuery.value.trim().length > 0 && routeQuery.value.trim().length < TEXT_SEARCH_MIN_LENGTH)
const summary = computed(() => {
  if (!response.value) return ''
  return t('textSearch.summary', { count: response.value.total, ms: formatNumber(response.value.tookMs) })
})

// A search still waiting for a pause in typing must not run once the reader has gone to another page:
// it would replace that page's query, or call off the way there.
function cancelInput() {
  if (inputTimer) clearTimeout(inputTimer)
  inputTimer = null
}
onBeforeRouteLeave(cancelInput)
onUnmounted(cancelInput)

function pushQuery(q: string) {
  void router.replace({ name: 'text-search', query: q ? { q } : {} })
}

function onInput() {
  cancelInput()
  inputTimer = setTimeout(() => pushQuery(input.value.trim()), INPUT_DEBOUNCE_MS)
}

function onSubmit() {
  cancelInput()
  pushQuery(input.value.trim())
}

function goToPage(next: number) {
  void router.replace({ query: { ...route.query, page: next > 1 ? String(next) : undefined } })
  window.scrollTo({ top: 0 })
}

function correctionText([word, alternatives]: [string, string[]]): string {
  return t('textSearch.corrected', { word, alternatives: alternatives.join(', ') })
}
</script>

<template>
  <div class="w-full max-w-4xl pt-2 pb-6">
    <PageTitleRow class="mb-5" :title="t('textSearch.title')" :icon="TextSearch">
      <template #facts>
        <span class="truncate">{{ summary || t('textSearch.subtitle') }}</span>
      </template>
    </PageTitleRow>

    <form role="search" class="relative mb-5" @submit.prevent="onSubmit">
      <Search :size="16" class="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        v-model="input"
        type="search"
        :aria-label="t('textSearch.inputLabel')"
        :placeholder="t('textSearch.placeholder')"
        class="w-full rounded-md border border-input bg-background py-2 ps-9 pe-9 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary/50"
        @input="onInput"
      />
      <Loader2
        v-if="loading"
        :size="16"
        class="absolute end-3 top-1/2 -translate-y-1/2 animate-spin text-muted-foreground"
        :aria-label="t('components.appHeader.searching')"
      />
    </form>
    <p class="-mt-3 mb-5 text-xs text-muted-foreground">{{ t('textSearch.syntaxHint') }}</p>

    <p v-if="tooShort" class="text-sm text-muted-foreground">{{ t('textSearch.tooShort', { count: TEXT_SEARCH_MIN_LENGTH }) }}</p>
    <p v-else-if="failed" role="alert" class="text-sm text-destructive">{{ t('textSearch.failed') }}</p>
    <p v-else-if="response && !response.available" class="rounded-xl border border-border bg-card px-4 py-3.5 text-sm text-muted-foreground">
      {{ t('textSearch.unavailable') }}
    </p>
    <template v-else-if="response">
      <div v-if="corrections.length" role="status" class="mb-4 rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-foreground">
        <p v-for="correction in corrections" :key="correction[0]">{{ correctionText(correction) }}</p>
      </div>
      <p v-if="response.hits.length === 0" class="text-sm text-muted-foreground">{{ t('textSearch.noResults') }}</p>
      <div v-else class="flex flex-col gap-3">
        <TextSearchBookResult v-for="hit in response.hits" :key="`${response.query}:${hit.passageId}`" :hit="hit" :query="response.query" />
      </div>
      <PaginationNav v-if="totalPages > 1" class="mt-6" :page="page" :total-pages="totalPages" @update:page="goToPage" />
    </template>
  </div>
</template>
