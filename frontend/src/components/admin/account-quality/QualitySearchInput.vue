<template>
  <div class="relative min-w-0">
    <Icon name="search" size="sm" class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" aria-hidden="true" />
    <input ref="input" v-model="query" type="search" :data-dialog-autofocus="autofocus ? '' : undefined" class="input !pl-9 !pr-9 [&::-webkit-search-cancel-button]:hidden" :aria-label="label" :placeholder="placeholder ?? label" :disabled="disabled" :maxlength="maxlength" />
    <button v-if="query && !disabled" type="button" class="absolute inset-y-0 right-1.5 my-auto grid h-7 w-7 place-items-center rounded-md text-gray-500 hover:bg-gray-100 focus-visible:outline-primary-500 dark:text-dark-300 dark:hover:bg-dark-700" :aria-label="l('清空搜索', 'Clear search')" @click="clear">
      <Icon name="x" size="xs" aria-hidden="true" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import Icon from '@/components/icons/Icon.vue'
import { useQualityUI } from './qualityUI'

defineProps<{ label: string; placeholder?: string; maxlength?: number; disabled?: boolean; autofocus?: boolean }>()
const query = defineModel<string>({ required: true })
const input = ref<HTMLInputElement>()
const { l } = useQualityUI()
function clear() { query.value = ''; input.value?.focus() }
</script>
