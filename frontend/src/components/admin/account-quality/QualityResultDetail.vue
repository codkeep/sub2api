<template>
  <section class="min-w-0 space-y-3">
    <div class="rounded-lg border border-gray-200 p-3 text-sm dark:border-dark-700">
      <div><strong>{{ detail.account_name }}</strong> · #{{ detail.account_id }} · {{ status(detail.status) }}</div>
      <div class="break-all">{{ detail.upstream_model || detail.model }} · {{ l('思考等级', 'Reasoning effort') }} {{ effort(detail.upstream_effort || detail.reasoning_effort) }} · {{ detail.source === 'manual' ? l('手动', 'Manual') : l('定时', 'Scheduled') }}</div>
      <div v-if="(detail.upstream_model && detail.upstream_model !== detail.model) || (detail.upstream_effort && detail.upstream_effort !== detail.reasoning_effort)" class="break-all text-gray-500 dark:text-dark-300">{{ l('任务配置', 'Requested') }}：{{ detail.model }} · {{ effort(detail.reasoning_effort) }}</div>
      <div class="text-gray-500 dark:text-dark-300">{{ date(detail.started_at) }} → {{ date(detail.finished_at) }} · {{ l('耗时', 'Duration') }} {{ resultDuration(detail) }}<template v-if="detail.attempt_count > 0"> · {{ l(`尝试 ${detail.attempt_count} 次`, `${detail.attempt_count} attempt(s)`) }}</template></div>
      <div v-if="usageLink" class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <RouterLink :to="usageLink" target="_blank" rel="noopener" class="font-medium text-primary-600 hover:underline dark:text-primary-400">{{ l('查看本次用量日志', 'View usage log') }}</RouterLink>
        <span class="input-hint">{{ l('定位最后一次实际请求；失败请求不一定产生用量记录。', 'Matches the last actual request. Failed requests may not have a usage log.') }}</span>
      </div>
    </div>
    <div v-if="detail.code" class="rounded-lg bg-gray-100 p-3 text-sm dark:bg-dark-700">
      {{ l('本次预期校验码', 'Expected verification code') }}
      <strong class="font-mono tracking-widest">{{ detail.code }}</strong>
      <p>{{ l('请对照图像右下角可见文字。请求完成不代表画面质量合格。', 'Compare with the visible text in the lower-right corner. Completion is not a quality verdict.') }}</p>
    </div>
    <p v-if="detail.note" class="whitespace-pre-wrap break-words text-sm text-amber-700 dark:text-amber-300">{{ detail.note }}</p>
    <div v-if="detail.auto_demoted_until" class="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-900/20 dark:text-amber-200">
      <strong>{{ l('本次监测触发自动降级', 'This result triggered automatic demotion') }}</strong>
      <p class="mt-1 break-words">{{ l('命中关键词', 'Matched keyword') }}：{{ detail.demotion_keyword }}</p>
      <p>{{ l('当时设置的恢复时间', 'Recovery time set at the time') }}：{{ date(detail.auto_demoted_until) }}</p>
    </div>
    <QualityPreview v-if="detail.output" :output="detail.output" />
    <details :key="`p-${detail.id}`">
      <summary class="cursor-pointer text-sm">{{ !detail.started_at ? l('待发送模板', 'Queued template') : l('本次提示词', 'Probe prompt') }}</summary>
      <pre class="quality-text">{{ detail.prompt }}</pre>
    </details>
    <details v-if="detail.output" :key="detail.id" :open="!/<svg[\s>]/i.test(detail.output)">
      <summary class="cursor-pointer text-sm">{{ l('模型原始输出', 'Original model output') }}</summary>
      <pre class="quality-text">{{ detail.output }}</pre>
    </details>
  </section>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { formatDateLocalInput } from '@/utils/format'
import type { QualityResult } from '@/api/admin/accountQuality'
import QualityPreview from './QualityPreview.vue'
import { useQualityUI } from './qualityUI'
const props = defineProps<{ detail: QualityResult }>()
const { l, date, resultDuration, effort, status } = useQualityUI()
const usageLink = computed(() => {
  const detail = props.detail
  if (!detail.request_id) return null
  return {
    name: 'AdminUsage',
    query: {
      request_id: detail.request_id,
      start_date: formatDateLocalInput(new Date(detail.started_at || detail.queued_at)),
      end_date: formatDateLocalInput(new Date(detail.finished_at || detail.started_at || detail.queued_at)),
    },
  }
})
</script>
<style scoped>
.quality-text {
  @apply mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-gray-100 p-3 font-mono text-xs dark:bg-dark-700;
}
</style>
