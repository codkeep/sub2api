<template>
  <section :aria-labelledby="headingID" class="min-w-0 rounded-xl border border-gray-200 bg-white dark:border-dark-700 dark:bg-dark-800">
    <header class="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 rounded-t-xl border-b border-gray-100 bg-gray-50/80 px-4 py-3 dark:border-dark-700 dark:bg-dark-900/35 sm:px-5">
      <div class="flex min-w-0 items-start gap-3">
        <span v-if="step || icon" class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-xs font-semibold tabular-nums text-primary-700 ring-1 ring-inset ring-gray-200 dark:bg-dark-800 dark:text-primary-300 dark:ring-dark-600" aria-hidden="true">
          <span v-if="step">{{ step }}</span>
          <Icon v-else-if="icon" :name="icon" size="sm" />
        </span>
        <div class="min-w-0 self-center">
          <h3 :id="headingID" class="break-words text-sm font-semibold leading-5 text-gray-900 dark:text-gray-100">{{ title }}</h3>
          <p v-if="description" class="mt-0.5 text-xs leading-relaxed text-gray-500 dark:text-dark-300">{{ description }}</p>
        </div>
      </div>
      <slot name="actions" />
    </header>
    <div :class="flush ? 'min-w-0' : 'min-w-0 px-4 py-4 sm:px-5'">
      <slot />
    </div>
  </section>
</template>

<script setup lang="ts">
import { useId } from 'vue'
import Icon from '@/components/icons/Icon.vue'

defineProps<{ title: string; description?: string; icon?: InstanceType<typeof Icon>['$props']['name']; step?: string; flush?: boolean }>()
const headingID = `quality-section-${useId()}`
</script>
