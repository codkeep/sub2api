<template>
  <div :role="tone === 'error' ? 'alert' : undefined" class="flex min-w-0 flex-wrap items-start gap-x-2.5 gap-y-2 rounded-lg border px-3 py-2.5 text-sm leading-relaxed" :class="colors">
    <Icon :name="tone === 'error' ? 'exclamationCircle' : tone === 'warning' ? 'exclamationTriangle' : 'infoCircle'" size="sm" class="mt-0.5 shrink-0" aria-hidden="true" />
    <div class="min-w-0 flex-1 [overflow-wrap:anywhere]"><slot /></div>
    <slot name="actions" />
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import Icon from '@/components/icons/Icon.vue'

const props = withDefaults(defineProps<{ tone?: 'info' | 'warning' | 'error' }>(), { tone: 'info' })
const colors = computed(() => ({
  info: 'border-gray-200 bg-gray-50 text-gray-700 dark:border-dark-700 dark:bg-dark-900/35 dark:text-dark-200',
  warning: 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/80 dark:bg-amber-900/20 dark:text-amber-200',
  error: 'border-red-200 bg-red-50 text-red-800 dark:border-red-900/80 dark:bg-red-950/30 dark:text-red-300',
})[props.tone])
</script>
