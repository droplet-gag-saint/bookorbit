<script setup lang="ts">
import { computed } from 'vue'
import { parseSnippet } from '../lib/snippet'

const props = defineProps<{ snippet: string }>()

const parts = computed(() => parseSnippet(props.snippet))
</script>

<template>
  <span
    ><template v-for="(part, index) in parts" :key="index"
      ><mark v-if="part.mark" class="rounded-sm bg-primary/15 px-0.5 text-foreground">{{ part.text }}</mark
      ><template v-else>{{ part.text }}</template></template
    ></span
  >
</template>
