<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen } from '@lucide/vue'
import type { TextSearchHit } from '@bookorbit/types'
import TextSearchSnippet from './TextSearchSnippet.vue'
import { passagePlace, textSearchReaderRoute } from '../lib/textSearchReaderRoute'

const props = defineProps<{ hit: TextSearchHit }>()

const { t } = useI18n()
const place = computed(() => passagePlace(props.hit, t))
</script>

<template>
  <div class="min-w-0">
    <p v-if="place" class="truncate text-xs font-medium text-muted-foreground">{{ place }}</p>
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
