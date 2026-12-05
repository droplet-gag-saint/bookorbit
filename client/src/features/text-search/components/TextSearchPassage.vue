<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { BookOpen } from '@lucide/vue'
import type { TextSearchHit } from '@bookorbit/types'
import TextSearchSnippet from './TextSearchSnippet.vue'
import { textSearchReaderRoute } from '../lib/textSearchReaderRoute'

defineProps<{ hit: TextSearchHit }>()

const { t } = useI18n()
</script>

<template>
  <div class="min-w-0">
    <p v-if="hit.chapterTitle" class="truncate text-xs font-medium text-muted-foreground">{{ hit.chapterTitle }}</p>
    <p class="mt-0.5 text-sm leading-relaxed text-foreground"><TextSearchSnippet :snippet="hit.snippet" /></p>
    <RouterLink
      :to="textSearchReaderRoute(hit)"
      class="mt-1.5 inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <BookOpen :size="13" aria-hidden="true" />
      {{ t('textSearch.openPassage') }}
    </RouterLink>
  </div>
</template>
