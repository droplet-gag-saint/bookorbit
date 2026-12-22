<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { useTextSearchStatus } from '@/features/text-search/composables/useTextSearchStatus'
import { formatNumber, formatRelativeTimeFromNow } from '@/i18n/formatters'
import { formatBytes } from '@/lib/formatting'

const { t } = useI18n()

const props = defineProps<{
  fullTextSearch: boolean
  libraryId?: number | null
}>()

const emit = defineEmits<{
  'update:fullTextSearch': [value: boolean]
}>()

const { status: indexStatus, library: libraryIndex } = useTextSearchStatus(() => props.libraryId ?? null)

/**
 * What the index is doing for this saved library. A switch changed but not saved yet says what saving
 * will do; a new library has nothing to report.
 */
const indexView = computed(() => {
  const overall = indexStatus.value
  const library = libraryIndex.value
  if (!overall || props.libraryId == null) return null
  if (!library) return props.fullTextSearch ? ({ kind: 'starts-on-save' } as const) : null
  if (!props.fullTextSearch) return { kind: 'removes-on-save' } as const
  const read = library.indexed + library.failed
  const progress = t('library.creator.search.progress', {
    indexed: formatNumber(library.indexed),
    files: formatNumber(library.files),
  })
  const notes = [
    library.failed > 0 ? t('library.creator.search.unreadable', { count: library.failed }) : null,
    library.scanned > 0 ? t('library.creator.search.scanned', { count: library.scanned }) : null,
  ]
  const summary = [progress, ...notes].filter(Boolean).join('. ')
  if (read < library.files) {
    const current = overall.run?.current?.libraryId === library.libraryId ? overall.run.current.title : null
    return {
      kind: library.queued > 0 ? 'indexing' : 'waiting',
      summary,
      percent: library.files > 0 ? Math.floor((read / library.files) * 100) : 0,
      detail: library.queued > 0 ? (current ? t('library.creator.search.reading', { title: current }) : null) : t('library.creator.search.waiting'),
    } as const
  }
  const size = formatBytes(library.bytes)
  return {
    kind: 'done',
    summary,
    percent: 100,
    detail: library.lastIndexedAt
      ? t('library.creator.search.detail', {
          size,
          when: formatRelativeTimeFromNow(library.lastIndexedAt, { smallestUnit: 'minute' }),
        })
      : t('library.creator.search.size', { size }),
  } as const
})

function onFullTextSearchToggle(value: boolean) {
  emit('update:fullTextSearch', value)
}
</script>

<template>
  <section class="rounded-xl border border-border bg-card">
    <div class="flex items-start gap-3.5 px-4 py-3.5">
      <div class="min-w-0 flex-1">
        <p class="text-sm font-semibold text-foreground">{{ t('library.creator.search.title') }}</p>
        <p id="library-full-text-search-hint" class="mt-0.5 text-xs text-muted-foreground">
          {{ t('library.creator.search.hint') }}
        </p>
        <div v-if="indexView" class="mt-2" aria-live="polite">
          <template v-if="indexView.kind === 'starts-on-save'">
            <p class="text-xs text-foreground">{{ t('library.creator.search.startsOnSave') }}</p>
          </template>
          <template v-else-if="indexView.kind === 'removes-on-save'">
            <p class="text-xs text-foreground">{{ t('library.creator.search.removesOnSave') }}</p>
          </template>
          <template v-else>
            <div
              v-if="indexView.kind !== 'done'"
              class="mb-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted"
              role="progressbar"
              :aria-label="t('library.creator.search.progressLabel')"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-valuenow="indexView.percent"
            >
              <div class="h-full rounded-full bg-primary transition-[width] duration-500" :style="{ width: `${indexView.percent}%` }" />
            </div>
            <p class="text-xs tabular-nums text-foreground">{{ indexView.summary }}</p>
            <p v-if="indexView.detail" class="mt-0.5 truncate text-xs text-muted-foreground">{{ indexView.detail }}</p>
          </template>
        </div>
      </div>
      <ToggleSwitch
        :model-value="fullTextSearch"
        :aria-label="t('library.creator.search.title')"
        aria-describedby="library-full-text-search-hint"
        @update:model-value="onFullTextSearchToggle"
      />
    </div>
  </section>
</template>
