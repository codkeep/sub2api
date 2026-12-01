<template>
  <article
    class="relative grid gap-3 rounded-xl border border-gray-200 bg-white p-3.5 dark:border-dark-700 dark:bg-dark-800 sm:px-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_17rem] lg:items-center lg:gap-5"
    :class="showAction && 'motion-safe:transition-colors hover:border-primary-300 dark:hover:border-primary-700'"
  >
    <div class="flex min-w-0 items-center gap-3">
      <span class="hidden h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-500 dark:bg-dark-700 dark:text-dark-300 sm:flex" aria-hidden="true">
        <Icon name="clock" size="sm" />
      </span>
      <div class="min-w-0">
        <time :datetime="timestamp || undefined" class="block text-sm font-semibold tabular-nums text-gray-900 dark:text-gray-100">{{ date(timestamp) }}</time>
        <p class="mt-1 text-xs font-medium [overflow-wrap:anywhere] text-gray-700 dark:text-dark-200">{{ run.template }}</p>
        <p class="mt-0.5 text-xs [overflow-wrap:anywhere] text-gray-500 dark:text-dark-300">{{ run.model }} · {{ effort(run.reasoning_effort) }}</p>
      </div>
    </div>

    <div class="min-w-0 rounded-lg bg-gray-50 px-3 py-2.5 text-xs dark:bg-dark-900/60">
      <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span class="font-medium text-gray-700 dark:text-dark-200">
          {{ l('监测进度', 'Run progress') }}
          <span v-if="run.total_count > 0" class="ml-1 whitespace-nowrap tabular-nums text-gray-500 dark:text-dark-300">{{ run.done_count }} / {{ run.total_count }}</span>
        </span>
        <span v-if="run.total_count > 0" class="text-sm font-semibold tabular-nums text-primary-700 dark:text-primary-400">{{ percent }}%</span>
        <span v-else class="text-sm text-gray-500 dark:text-dark-300" aria-hidden="true">—</span>
      </div>
      <div
        v-if="run.total_count > 0"
        role="progressbar"
        :aria-label="l('监测进度', 'Run progress')"
        :aria-valuenow="run.done_count"
        :aria-valuemax="run.total_count"
        :aria-valuetext="l(`已处理 ${run.done_count} / ${run.total_count} 个账号`, `${run.done_count} of ${run.total_count} accounts processed`)"
        class="mt-1.5 flex h-2 overflow-hidden rounded-full bg-gray-200 dark:bg-dark-700"
      >
        <span v-for="part in breakdown" :key="part.key" class="shrink-0 motion-safe:transition-[width] motion-safe:duration-300" :class="part.color" :style="{ width: `${part.count * 100 / run.total_count}%` }" />
      </div>
      <div v-else class="mt-1.5 h-2 rounded-full bg-gray-200 dark:bg-dark-700" aria-hidden="true" />
      <ul v-if="run.total_count > 0" class="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-gray-600 dark:text-dark-300">
        <li v-for="part in breakdown" :key="part.key" class="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span class="h-1.5 w-1.5 rounded-full" :class="part.color" aria-hidden="true" />
          <span>{{ part.label }} <strong class="font-semibold tabular-nums text-gray-800 dark:text-gray-100">{{ part.count }}</strong></span>
        </li>
      </ul>
      <p v-else class="mt-1.5 text-gray-500 dark:text-dark-300">{{ l('本轮未执行账号监测', 'No accounts checked in this run') }}</p>
    </div>

    <div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t border-gray-100 pt-3 dark:border-dark-700 lg:flex-nowrap lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
      <div class="min-w-0">
        <span class="badge" :class="state.badge">{{ state.label }}</span>
        <p class="mt-1 flex flex-wrap gap-x-1.5 text-xs tabular-nums text-gray-500 dark:text-dark-300">
          <span>{{ run.source === 'manual' ? l('手动', 'Manual') : l('定时', 'Scheduled') }}</span>
          <template v-if="runtime"><span aria-hidden="true">·</span><span>{{ runtime }}</span></template>
        </p>
      </div>
      <button
        v-if="showAction"
        type="button"
        class="ml-auto inline-flex shrink-0 items-center gap-1 rounded-lg bg-gray-50 px-2.5 py-2 text-xs font-medium text-primary-700 after:absolute after:inset-0 after:rounded-xl after:content-[''] hover:underline focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary-500 dark:bg-dark-900/60 dark:text-primary-400"
        :aria-label="l(`查看结果：${date(timestamp)}`, `View results: ${date(timestamp)}`)"
        @click="$emit('open')"
      >
        {{ l('查看结果', 'View results') }}
        <Icon name="chevronRight" size="xs" aria-hidden="true" />
      </button>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { QualityRun } from '@/api/admin/accountQuality'
import Icon from '@/components/icons/Icon.vue'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ run: QualityRun; now: number; showAction?: boolean }>()
defineEmits<{ open: [] }>()
const { l, date, duration, durationMs, effort, status } = useQualityUI()

const timestamp = computed(() => props.run.started_at || props.run.queued_at)
const percent = computed(() => props.run.total_count > 0 ? Math.floor(props.run.done_count * 100 / props.run.total_count) : 0)
const breakdown = computed(() => {
  const { done_count, completed_count, failed_count } = props.run
  return [
    { key: 'ready', label: l('产出', 'Ready'), count: completed_count, color: 'bg-primary-600 dark:bg-primary-400' },
    { key: 'failed', label: l('失败', 'Failed'), count: failed_count, color: 'bg-red-500 dark:bg-red-400' },
    { key: 'skipped', label: l('跳过', 'Skipped'), count: done_count - completed_count - failed_count, color: 'bg-slate-500 dark:bg-slate-400' },
  ]
})
const state = computed(() => {
  const run = props.run
  if (!run.finished_at) return run.started_at
    ? { label: status('running'), badge: 'badge-primary' }
    : { label: status('queued'), badge: 'badge-gray' }
  if (!run.total_count) return { label: l('无可调度账号', 'No schedulable accounts'), badge: 'badge-gray' }
  if (run.failed_count) return { label: l('已结束 · 有失败', 'Ended · failures'), badge: 'badge-warning' }
  return { label: l('已结束', 'Ended'), badge: run.completed_count ? 'badge-success' : 'badge-gray' }
})
const runtime = computed(() => {
  const { started_at, finished_at } = props.run
  if (!started_at) return ''
  return finished_at
    ? `${l('耗时', 'Duration')} ${duration(started_at, finished_at)}`
    : `${l('已用', 'Elapsed')} ${durationMs(props.now - Date.parse(started_at))}`
})
</script>
