<template>
  <span v-if="verdict?.tone" class="badge max-w-full min-w-0" :class="colors[verdict.tone]" :title="description">
    <span class="truncate">{{ verdict.fallback ? l('未命中', 'Fallback') + ' · ' : '' }}{{ verdictLabel }}</span>
  </span>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import type { QualityTone, QualityVerdict } from '@/api/admin/accountQuality'
import { useQualityUI } from './qualityUI'
const props = defineProps<{ verdict?: QualityVerdict }>()
const { l } = useQualityUI()
const colors = { pass: 'badge-success', warning: 'badge-warning', fail: 'badge-danger' }
function toneLabel(tone: QualityTone) {
  return { pass: l('通过', 'Pass'), warning: l('警告', 'Warning'), fail: l('不通过', 'Fail') }[tone]
}
const verdictLabel = computed(() => {
  const v = props.verdict
  if (!v?.tone) return ''
  return v.demote ? l('应降级', 'Demotion required') : v.label || toneLabel(v.tone)
})
const description = computed(() => {
  const v = props.verdict
  if (!v?.tone) return ''
  const label = `${l('模板判定', 'Template verdict')}：${verdictLabel.value}`
  return v.matched_keywords?.length ? `${label} · ${l('命中', 'Matched')}: ${v.matched_keywords.join(' / ')}` : label
})
</script>
