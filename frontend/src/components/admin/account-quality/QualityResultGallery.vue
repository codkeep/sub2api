<template>
  <div v-if="records.length" class="grid auto-rows-fr grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
    <article
      v-for="r in records"
      :key="r.id"
      class="relative isolate flex min-w-0 flex-col rounded-xl border border-gray-200 bg-white shadow-card transition-colors hover:border-gray-300 dark:border-dark-700 dark:bg-dark-800 dark:hover:border-dark-500"
    >
      <header class="space-y-1 px-3 pb-2.5 pt-3">
        <h3 class="relative z-10 truncate text-sm font-semibold leading-5 text-gray-900 dark:text-gray-100" :title="cardTitle(r)">
          {{ cardTitle(r) }}
        </h3>
        <div class="flex h-5 min-w-0 items-center gap-1.5">
          <time :datetime="resultTime(r)" class="min-w-0 flex-1 truncate text-xs tabular-nums text-gray-500 dark:text-dark-300">
            {{ date(resultTime(r)) }}
          </time>
          <span class="badge shrink-0 whitespace-nowrap" :class="statusBadge[r.status]">{{ executionLabel(r) }}</span>
          <QualityVerdictBadge :verdict="r.verdict" class="relative z-10" />
        </div>
      </header>

      <div class="relative mx-3 h-32 shrink-0 overflow-hidden rounded-lg border border-gray-100 bg-gray-50 dark:border-dark-700/70 dark:bg-dark-900/40 sm:h-36 lg:h-[9.5rem]">
        <QualitySkipReason v-if="r.status === 'skipped'" :result="r" :now="now" compact />
        <QualityImageThumbnail v-else-if="hasImage(r)" class="absolute inset-0" :task-id="taskId" :job-id="r.id" />
        <div v-else class="flex h-full min-w-0 items-center gap-3 px-3.5 py-2.5">
          <span
            class="flex size-9 shrink-0 items-center justify-center rounded-lg border"
            :class="r.status === 'failed' ? 'border-red-500/20 bg-red-50 text-red-700 dark:bg-red-500/10 dark:text-red-300' : 'border-gray-200 bg-white text-gray-500 dark:border-dark-700 dark:bg-dark-800 dark:text-dark-300'"
          >
            <Icon :name="r.status === 'failed' ? 'exclamationCircle' : r.status === 'queued' || r.status === 'running' ? 'clock' : 'clipboard'" size="sm" aria-hidden="true" />
          </span>
          <div class="min-w-0 flex-1 text-xs">
            <p class="line-clamp-2 font-semibold leading-4 text-gray-800 dark:text-gray-100">{{ previewMessage(r) }}</p>
            <p v-if="r.note || r.text_preview" class="relative z-10 mt-1 line-clamp-3 [overflow-wrap:anywhere] leading-4 text-gray-600 dark:text-dark-300" :title="r.note || r.text_preview">{{ r.note || r.text_preview }}</p>
          </div>
        </div>
      </div>

      <div class="px-3 py-2.5">
        <dl class="grid grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] gap-x-2 text-xs">
          <div class="min-w-0">
            <dt class="text-[11px] leading-4 text-gray-500 dark:text-dark-300">{{ l('模型', 'Model') }}</dt>
            <dd class="relative z-10 truncate font-medium leading-5 text-gray-900 dark:text-gray-100" :title="r.upstream_model || r.model">{{ r.upstream_model || r.model }}</dd>
          </div>
          <div class="min-w-0">
            <dt class="text-[11px] leading-4 text-gray-500 dark:text-dark-300">{{ l('思考等级', 'Reasoning') }}</dt>
            <dd class="relative z-10 truncate font-medium leading-5 text-gray-900 dark:text-gray-100" :title="effort(r.upstream_effort || r.reasoning_effort)">{{ effort(r.upstream_effort || r.reasoning_effort) }}</dd>
          </div>
          <div class="min-w-0 text-right">
            <dt class="text-[11px] leading-4 text-gray-500 dark:text-dark-300">{{ l('耗时', 'Duration') }}</dt>
            <dd class="relative z-10 truncate font-medium leading-5 tabular-nums text-gray-900 dark:text-gray-100" :title="elapsed(r)">{{ elapsed(r) }}</dd>
          </div>
        </dl>
        <div v-if="hasSupplement" class="mt-1 flex h-5 min-w-0 items-center gap-1.5 text-xs text-gray-500 dark:text-dark-300">
          <span v-if="r.attempt_count > 1" class="shrink-0 whitespace-nowrap">{{ l(`尝试 ${r.attempt_count} 次`, `${r.attempt_count} attempts`) }}</span>
          <span v-if="r.auto_demoted_until" class="badge badge-warning relative z-10 shrink-0 whitespace-nowrap" :title="r.demotion_keyword || l('模板规则均未命中', 'No template rule matched')">{{ l('自动降级', 'Auto-demoted') }}</span>
          <p v-if="hasImage(r) && r.note" class="relative z-10 min-w-0 truncate" :title="r.note">{{ r.note }}</p>
        </div>
      </div>

      <footer class="mt-auto flex min-h-11 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-b-xl border-t border-gray-100 bg-gray-50/60 px-3 py-1.5 dark:border-dark-700 dark:bg-dark-900/25">
        <!-- Stretch the history/details action over the preview without nesting the priority action. -->
        <button
          type="button"
          class="inline-flex items-center gap-1 py-1 text-xs font-medium text-primary-700 after:absolute after:inset-0 after:rounded-xl after:content-[''] hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary-500 dark:text-primary-400"
          :aria-label="latest ? l(`查看历史：${cardTitle(r)}`, `History: ${cardTitle(r)}`) : l(`结果详情：${cardTitle(r)}`, `Details: ${cardTitle(r)}`)"
          @click="$emit('select', r)"
        >
          {{ latest ? l('查看历史', 'History') : l('结果详情', 'Details') }}
          <Icon name="chevronRight" size="xs" aria-hidden="true" />
        </button>
        <div v-if="!byAccount" class="relative z-10 ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
          <span v-if="!r.account_available" class="text-xs text-gray-500 dark:text-dark-300">{{ l('账号不可用', 'Account unavailable') }}</span>
          <template v-else>
            <span
              class="inline-flex items-center gap-1.5 whitespace-nowrap text-xs"
              :class="demoted(r) ? 'text-amber-700 dark:text-amber-300' : 'text-gray-600 dark:text-dark-200'"
              :title="demoted(r) ? l(`恢复时间：${date(r.account_demoted_until)}`, `Recovery: ${date(r.account_demoted_until)}`) : l('当前未降级，不代表账号可调度', 'Not currently demoted; scheduling may still be blocked')"
            >
              <span class="h-1.5 w-1.5 rounded-full" :class="demoted(r) ? 'bg-amber-500' : 'bg-gray-400 dark:bg-dark-400'" aria-hidden="true"></span>
              {{ demoted(r) ? l('当前已降级', 'Demoted now') : l('当前未降级', 'Not demoted') }}
            </span>
            <button type="button" class="btn btn-secondary btn-sm whitespace-nowrap" aria-haspopup="dialog" :aria-disabled="busy" :aria-expanded="openPriorityKey === `result-${r.id}`" :aria-controls="openPriorityKey === `result-${r.id}` ? popoverId : undefined" @click="$emit('demote', r, $event)">
              {{ demoted(r) ? l('立即恢复', 'Restore now') : l('临时降级', 'Demote') }}
            </button>
          </template>
        </div>
      </footer>
    </article>
  </div>
  <p v-else class="rounded-xl border border-dashed border-gray-200 p-6 text-center text-sm text-gray-500 dark:border-dark-700 dark:text-dark-300">
    {{ loading ? l('正在读取…', 'Loading…') : l('暂无可查看的账号结果。', 'No retained account results.') }}
  </p>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { QualityResult } from '@/api/admin/accountQuality'
import Icon from '@/components/icons/Icon.vue'
import QualityImageThumbnail from './QualityImageThumbnail.vue'
import QualitySkipReason from './QualitySkipReason.vue'
import QualityVerdictBadge from './QualityVerdictBadge.vue'
import { qualityResultBadge as statusBadge, useQualityUI } from './qualityUI'

const props = defineProps<{ taskId: number; records: QualityResult[]; loading: boolean; byAccount: boolean; latest: boolean; busy: boolean; now: number; openPriorityKey?: string; popoverId: string }>()
defineEmits<{ select: [result: QualityResult]; demote: [result: QualityResult, event: MouseEvent] }>()
const { l, date, status, resultDuration, effort } = useQualityUI()
function cardTitle(r: QualityResult) { return props.byAccount ? r.template : r.account_name }
function resultTime(r: QualityResult) { return r.finished_at || r.started_at || r.queued_at }
function demoted(r: QualityResult) { return !!r.account_demoted_until && Date.parse(r.account_demoted_until) > props.now }
function hasImage(r: QualityResult) { return r.status !== 'skipped' && (r.has_svg || r.preview_kind === 'image' || r.preview_kind === 'svg') }
function elapsed(r: QualityResult) { return r.status === 'skipped' && r.attempt_count === 0 ? l('未发起请求', 'No request') : resultDuration(r) }
// Reserve one annotation line across the grid only if at least one result needs it.
const hasSupplement = computed(() => props.records.some(r => r.attempt_count > 1 || r.auto_demoted_until || (hasImage(r) && r.note)))
function executionLabel(r: QualityResult) { return r.status === 'completed' && r.verdict?.tone ? l('已产出', 'Output ready') : status(r.status) }
function previewMessage(r: QualityResult) {
  if (r.status === 'queued' || r.status === 'running') return l('等待模型产出', 'Waiting for model output')
  if (r.status === 'failed') return l('未获取有效产出', 'No valid output')
  if (r.display_mode === 'image' || r.display_mode === 'svg') return l('没有匹配的图片 · 查看原文', 'No matching image · see original text')
  return l('原始文本', 'Original text')
}
</script>
