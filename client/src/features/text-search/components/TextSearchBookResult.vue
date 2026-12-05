<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ChevronDown, Loader2 } from '@lucide/vue'
import type { TextSearchHit } from '@bookorbit/types'
import BookCoverImage from '@/features/book/components/BookCoverImage.vue'
import TextSearchPassage from './TextSearchPassage.vue'
import { fetchTextSearch } from '../api/textSearchApi'

/** Passages listed when a book's results are expanded; the server allows no more in one request. */
const BOOK_PASSAGE_LIMIT = 50

const props = defineProps<{ hit: TextSearchHit; query: string }>()

const { t } = useI18n()

const expanded = ref(false)
const loading = ref(false)
const failed = ref(false)
const passages = ref<TextSearchHit[] | null>(null)

const shown = computed(() => (expanded.value && passages.value ? passages.value : [props.hit]))
const passagesId = computed(() => `text-search-book-${props.hit.bookId}-passages`)

async function toggle() {
  expanded.value = !expanded.value
  if (!expanded.value || passages.value || loading.value) return
  loading.value = true
  failed.value = false
  try {
    const result = await fetchTextSearch({ q: props.query, group: 'passage', bookId: props.hit.bookId, limit: BOOK_PASSAGE_LIMIT })
    passages.value = result.hits
  } catch {
    failed.value = true
    expanded.value = false
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <article class="flex gap-4 rounded-xl border border-border bg-card p-4">
    <RouterLink :to="{ name: 'book-detail', params: { bookId: hit.book.id } }" class="shrink-0" tabindex="-1" aria-hidden="true">
      <BookCoverImage
        :book-id="hit.book.id"
        type="thumbnail"
        :version="hit.book.coverVersion"
        class="h-24 w-16 rounded-xs bg-muted object-cover"
        alt=""
      />
    </RouterLink>
    <div class="min-w-0 flex-1">
      <RouterLink
        :to="{ name: 'book-detail', params: { bookId: hit.book.id } }"
        class="block truncate text-[15px] font-semibold text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {{ hit.book.title }}
      </RouterLink>
      <p v-if="hit.book.authors.length" class="truncate text-[13px] text-muted-foreground">{{ hit.book.authors.join(', ') }}</p>

      <ol :id="passagesId" class="mt-3 flex flex-col gap-4">
        <li v-for="passage in shown" :key="passage.passageId">
          <TextSearchPassage :hit="passage" />
        </li>
      </ol>

      <button
        v-if="hit.matchCount > 1"
        type="button"
        class="mt-3 inline-flex items-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        :aria-expanded="expanded"
        :aria-controls="passagesId"
        @click="toggle"
      >
        <Loader2 v-if="loading" :size="13" class="animate-spin" aria-hidden="true" />
        <ChevronDown v-else :size="13" class="transition-transform" :class="expanded ? 'rotate-180' : ''" aria-hidden="true" />
        {{ expanded ? t('textSearch.fewerPassages') : t('textSearch.morePassages', { count: hit.matchCount }) }}
      </button>
      <p v-if="failed" role="alert" class="mt-2 text-xs text-destructive">{{ t('textSearch.passagesFailed') }}</p>
    </div>
  </article>
</template>
