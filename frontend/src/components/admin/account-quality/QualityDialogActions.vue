<template>
  <div class="min-w-0 w-full space-y-2.5">
    <QualityNotice v-if="errorMessage" tone="error">{{ errorMessage }}</QualityNotice>
    <div class="flex flex-wrap items-center justify-end gap-2.5">
      <p v-if="hint" class="mr-auto max-w-full flex-1 basis-full text-xs leading-relaxed text-gray-600 dark:text-dark-300 sm:basis-48">{{ hint }}</p>
      <button v-if="retry" type="button" class="btn btn-secondary mr-auto" :disabled="busy" @click="$emit('retry')">{{ l('重新读取', 'Reload') }}</button>
      <button type="button" class="btn btn-secondary" :disabled="busy" @click="$emit('close')">{{ closeLabel ?? l('关闭', 'Close') }}</button>
      <button v-if="form && saveLabel" type="submit" :form="form" class="btn btn-primary min-w-24" :disabled="busy || disabled">
        {{ busy ? l('保存中…', 'Saving…') : saveLabel }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import QualityNotice from './QualityNotice.vue'
import { useQualityUI } from './qualityUI'

defineProps<{ form?: string; saveLabel?: string; closeLabel?: string; busy?: boolean; disabled?: boolean; retry?: boolean; errorMessage?: string; hint?: string }>()
defineEmits<{ close: []; retry: [] }>()
const { l } = useQualityUI()
</script>
