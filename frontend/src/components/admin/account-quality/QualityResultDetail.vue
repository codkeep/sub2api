<template>
  <article class="min-w-0 space-y-3.5">
    <header class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-gray-200 pb-3 dark:border-dark-700">
      <div class="min-w-0">
        <p class="text-xs font-medium [overflow-wrap:anywhere] text-gray-500 dark:text-dark-300">{{ detail.template }} · {{ detail.source === 'manual' ? l('手动监测', 'Manual run') : l('定时监测', 'Scheduled run') }}</p>
        <h4 class="mt-1 [overflow-wrap:anywhere] text-lg font-semibold leading-snug text-gray-900 dark:text-white">{{ detail.account_name }} <span class="whitespace-nowrap font-mono text-xs font-normal text-gray-500 dark:text-dark-300">#{{ detail.account_id }}</span></h4>
      </div>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <span class="badge" :class="qualityResultBadge[detail.status]">{{ detail.status === 'completed' && detail.verdict?.tone ? l('已产出', 'Output ready') : status(detail.status) }}</span>
        <QualityVerdictBadge :verdict="detail.verdict" />
      </div>
    </header>

    <QualitySkipReason v-if="detail.status === 'skipped'" :result="detail" />

    <div class="grid items-start gap-3.5" :class="imageKind ? 'md:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]' : ''">
      <QualitySection v-if="imageKind && imageOutput" class="overflow-hidden" :title="imageKind === 'svg' ? l('SVG 预览', 'SVG preview') : l('图片预览', 'Image preview')" icon="eye" flush>
        <QualityPreview :output="imageOutput" :kind="imageKind" />
      </QualitySection>
      <QualitySection :title="l('执行信息', 'Execution details')" icon="clipboard" flush>
        <dl class="grid grid-cols-2 gap-x-4 gap-y-3 p-4 text-sm" :class="!imageKind && 'sm:grid-cols-4'">
          <div class="col-span-2 min-w-0"><dt>{{ detail.status === 'skipped' && detail.attempt_count === 0 ? l('配置模型', 'Configured model') : l('实际模型', 'Model used') }}</dt><dd class="break-all font-mono">{{ detail.upstream_model || detail.model }}</dd></div>
          <div><dt>{{ l('思考等级', 'Reasoning effort') }}</dt><dd>{{ effort(detail.upstream_effort || detail.reasoning_effort) }}</dd></div>
          <div><dt>{{ l('耗时 / 尝试', 'Duration / attempts') }}</dt><dd class="tabular-nums">{{ detail.status === 'skipped' && detail.attempt_count === 0 ? l('未发起请求', 'No request') : resultDuration(detail) }}<template v-if="detail.attempt_count > 0"> · {{ l(`${detail.attempt_count} 次`, `${detail.attempt_count}×`) }}</template></dd></div>
          <div v-if="configDiffers" class="col-span-2 min-w-0 [overflow-wrap:anywhere]"><dt>{{ l('任务原始配置', 'Requested configuration') }}</dt><dd class="break-words">{{ detail.model }} · {{ effort(detail.reasoning_effort) }}</dd></div>
          <div><dt>{{ detail.started_at ? l('开始时间', 'Started') : l('排队时间', 'Queued') }}</dt><dd class="tabular-nums">{{ date(detail.started_at || detail.queued_at) }}</dd></div>
          <div><dt>{{ l('结束时间', 'Finished') }}</dt><dd class="tabular-nums">{{ date(detail.finished_at) }}</dd></div>
          <div v-if="detail.code" class="col-span-2 rounded-lg border border-primary-500/20 bg-primary-500/[0.06] p-3" :class="!imageKind && 'sm:col-span-4'">
            <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"><dt>{{ l('预期校验码', 'Expected verification code') }}</dt><dd class="!mt-0 font-mono tracking-widest text-primary-700 dark:text-primary-300">{{ detail.code }}</dd></div>
            <p class="mt-1 text-xs leading-relaxed text-gray-600 dark:text-dark-200">{{ l('核对输出中的可见校验码。成功产出不代表质量合格。', 'Compare the visible verification code in the output. Completion is not a quality verdict.') }}</p>
          </div>
        </dl>
        <div v-if="usageLink" class="rounded-b-xl border-t border-gray-200 bg-gray-50 px-4 py-2.5 dark:border-dark-700 dark:bg-dark-900/25">
          <RouterLink :to="usageLink" target="_blank" rel="noopener" class="inline-flex items-center gap-1 text-xs font-semibold text-primary-700 hover:underline dark:text-primary-400" :title="l('定位最后一次实际请求；失败请求不一定有用量记录。', 'Finds the last actual request. Failed requests may not have a usage log.')">{{ l('查看本次用量日志', 'View usage log') }}<Icon name="chevronRight" size="xs" aria-hidden="true" /></RouterLink>
        </div>
      </QualitySection>
    </div>

    <QualityNotice v-if="detail.verdict?.tone">
      <p class="font-semibold">{{ l('模板判定', 'Template verdict') }} <QualityVerdictBadge :verdict="detail.verdict" /></p>
      <p v-if="detail.verdict.matched_keywords?.length" class="mt-1">{{ l('命中关键词：', 'Matched keywords: ') }}<span class="font-mono">{{ detail.verdict.matched_keywords.join(' / ') }}</span></p>
      <p v-else-if="detail.verdict.fallback" class="mt-1">{{ detail.verdict.demote ? l('没有规则命中，模板要求临时降级。', 'No rule matched; the template calls for temporary demotion.') : l('没有规则命中，使用本次监测的默认状态。', 'No rule matched; this run’s fallback was used.') }}</p>
    </QualityNotice>
    <QualityNotice v-if="!imageKind && detail.status === 'completed' && (detail.display_mode === 'svg' || detail.display_mode === 'image')">
      {{ l('没有找到模板指定的图片格式，已保留原始文本。', 'The requested image format was not found. The original text was retained.') }}
    </QualityNotice>
    <QualityNotice v-if="(detail.status !== 'skipped' && detail.note) || detail.auto_demoted_until" :tone="detail.auto_demoted_until ? 'warning' : detail.status === 'failed' ? 'error' : 'info'">
      <div class="min-w-0 space-y-1">
        <p class="text-xs font-semibold">{{ detail.auto_demoted_until ? l('本次监测触发自动降级', 'This result triggered automatic demotion') : l('监测备注', 'Run notes') }}</p>
        <p v-if="detail.status !== 'skipped' && detail.note" class="whitespace-pre-wrap break-words">{{ detail.note }}</p>
        <p v-if="detail.auto_demoted_until" class="break-words text-xs">
          <template v-if="detail.demotion_keyword">{{ l('命中关键词', 'Matched keyword') }}：{{ detail.demotion_keyword }}</template>
          <template v-else>{{ l('触发原因：模板规则均未命中', 'Trigger: no template rule matched') }}</template>
          · {{ l('当时设定的恢复时间', 'Recovery time set at the time') }}：{{ date(detail.auto_demoted_until) }}
        </p>
      </div>
    </QualityNotice>

    <QualityNotice v-if="detail.retry_stop_note" tone="warning">
      <p class="font-semibold">{{ l('未继续重试', 'No further retry') }}</p>
      <p class="mt-1 break-words">{{ detail.retry_stop_note }}</p>
    </QualityNotice>
    <QualityNotice v-else-if="detail.status === 'skipped' && detail.attempt_count > 0" tone="info">
      {{ l('该旧记录在跳过前已有执行尝试；旧版可能未保留原始失败原因。', 'This legacy result already had an attempt before being skipped; its original failure reason may not have been retained.') }}
    </QualityNotice>
    <QualitySection v-if="detail.attempt_history?.length" :title="l('逐次执行记录', 'Attempt history')" icon="clipboard">
      <ol class="space-y-2 text-sm">
        <li v-for="attempt in detail.attempt_history" :key="attempt.attempt" class="min-w-0 break-words">
          <span class="font-medium">#{{ attempt.attempt }} · {{ status(attempt.status) }}</span>
          <span class="ml-2 text-xs tabular-nums opacity-70">{{ date(attempt.recorded_at) }}</span>
          <p v-if="attempt.note" class="whitespace-pre-wrap">{{ attempt.note }}</p>
          <p v-if="attempt.request_id" class="break-all font-mono text-xs opacity-70">{{ attempt.request_id }}</p>
        </li>
      </ol>
    </QualitySection>

    <div v-if="detail.prompt || detail.output" class="divide-y divide-gray-200 rounded-xl border border-gray-200 dark:divide-dark-700 dark:border-dark-700">
      <details v-if="detail.prompt">
        <summary class="raw-summary"><Icon name="chevronRight" size="xs" aria-hidden="true" />{{ detail.started_at ? l('本次提示词', 'Probe prompt') : l('待发送模板', 'Queued template') }}</summary>
        <pre class="quality-text">{{ detail.prompt }}</pre>
      </details>
      <details v-if="detail.output" :open="!imageKind">
        <summary class="raw-summary"><Icon name="chevronRight" size="xs" aria-hidden="true" />{{ l('模型原始输出', 'Original model output') }}</summary>
        <pre class="quality-text">{{ detail.output }}</pre>
      </details>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { formatDateLocalInput } from '@/utils/format'
import type { QualityResult } from '@/api/admin/accountQuality'
import Icon from '@/components/icons/Icon.vue'
import QualityNotice from './QualityNotice.vue'
import QualityPreview from './QualityPreview.vue'
import QualitySection from './QualitySection.vue'
import QualitySkipReason from './QualitySkipReason.vue'
import QualityVerdictBadge from './QualityVerdictBadge.vue'
import { qualityResultBadge, useQualityUI } from './qualityUI'

const props = defineProps<{ detail: QualityResult }>()
const { l, date, resultDuration, effort, status } = useQualityUI()
const imageKind = computed(() => props.detail.preview_kind === 'image' ? 'image' : props.detail.has_svg || props.detail.preview_kind === 'svg' ? 'svg' : undefined)
const imageOutput = computed(() => imageKind.value === 'image' ? props.detail.image : props.detail.output)
const configDiffers = computed(() => {
  const r = props.detail
  return (r.upstream_model && r.upstream_model !== r.model) || (r.upstream_effort && r.upstream_effort !== r.reasoning_effort)
})
const usageLink = computed(() => {
  const detail = props.detail
  if (!detail.request_id) return null
  return {
    name: 'AdminUsage',
    query: {
      request_id: detail.request_id,
      start_date: formatDateLocalInput(new Date(detail.queued_at)),
      end_date: formatDateLocalInput(new Date(detail.finished_at || detail.started_at || detail.queued_at)),
    },
  }
})
</script>

<style scoped>
dt { @apply text-xs text-gray-500 dark:text-dark-300; }
dd { @apply mt-0.5 text-xs font-medium text-gray-900 dark:text-gray-100; }
.raw-summary { @apply flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-xs font-medium text-gray-700 hover:text-primary-700 dark:text-dark-100 dark:hover:text-primary-400; }
.raw-summary::-webkit-details-marker { display: none; }
details[open] > summary svg { transform: rotate(90deg); }
.quality-text { @apply mx-3 mb-3 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-gray-100 p-3 font-mono text-xs dark:bg-dark-900; }
</style>
