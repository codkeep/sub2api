<template>
  <div ref="frame" class="flex h-full w-full items-center justify-center overflow-hidden bg-gray-50 text-xs text-gray-500 dark:bg-dark-800 dark:text-dark-300">
    <QualityPreview v-if="image" :output="image.output" :kind="image.kind" compact />
    <span v-else class="px-2 text-center">{{ failed ? l('预览加载失败', 'Preview unavailable') : l('正在加载图片…', 'Loading image…') }}</span>
  </div>
</template>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { accountQuality as api, type QualityImageKind } from '@/api/admin/accountQuality'
import QualityPreview from './QualityPreview.vue'
import { useQualityUI } from './qualityUI'

// Renderers are keyed by result ID. Polling only updates metadata; a finished result is immutable.
const props = defineProps<{ taskId: number; jobId: number }>()
const { l } = useQualityUI()
const frame = ref<HTMLDivElement | null>(null), image = shallowRef<{ kind?: QualityImageKind; output: string } | null>(null), failed = ref(false)
const request = new AbortController()
let observer: IntersectionObserver | undefined
async function load() {
  observer?.disconnect()
  try {
    const value = await api.preview(props.taskId, props.jobId, request.signal)
    if (!request.signal.aborted) image.value = value
  } catch {
    if (!request.signal.aborted) failed.value = true
  }
}
onMounted(() => {
  if (!frame.value || !('IntersectionObserver' in window)) { void load(); return }
  observer = new IntersectionObserver(entries => { if (!request.signal.aborted && entries.some(e => e.isIntersecting)) void load() }, { rootMargin: '100px' })
  observer.observe(frame.value)
})
onBeforeUnmount(() => { observer?.disconnect(); request.abort() })
</script>
