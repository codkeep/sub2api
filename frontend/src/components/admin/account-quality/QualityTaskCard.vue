<template>
  <article class="min-w-0 rounded-xl border border-gray-200 bg-white shadow-card dark:border-dark-700 dark:bg-dark-800" :aria-labelledby="titleID">
    <div class="grid min-w-0 gap-y-4 p-4 sm:grid-cols-2 sm:gap-x-5 sm:p-5 xl:grid-cols-[minmax(0,1fr)_minmax(0,0.85fr)_minmax(0,1.2fr)]">
      <div class="flex min-w-0 items-start gap-3">
        <span class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary-700 dark:bg-primary-900/30 dark:text-primary-300" aria-hidden="true"><Icon name="beaker" size="sm" /></span>
        <div class="min-w-0 space-y-2.5">
          <div>
            <h3 :id="titleID" class="text-base font-semibold leading-snug text-gray-900 dark:text-gray-100">
              <button type="button" class="rounded text-left [overflow-wrap:anywhere] hover:text-primary-700 hover:underline focus-visible:outline-primary-500 dark:hover:text-primary-300" @click="$emit('review')">{{ task.name }}</button>
            </h3>
            <p class="mt-0.5 text-xs leading-relaxed text-gray-500 [overflow-wrap:anywhere] dark:text-dark-300">{{ l('模板', 'Template') }} · {{ task.template_name }}</p>
          </div>
          <div class="text-sm leading-snug">
            <p class="font-mono font-medium text-gray-800 [overflow-wrap:anywhere] dark:text-gray-100">{{ task.model }}</p>
            <p class="mt-0.5 text-xs text-gray-500 dark:text-dark-300">{{ l('思考等级', 'Reasoning') }} · {{ effort(task.reasoning_effort) }}</p>
          </div>
        </div>
      </div>

      <div class="min-w-0 space-y-2 border-t border-gray-100 pt-3 dark:border-dark-700 sm:border-l sm:border-t-0 sm:pl-5 sm:pt-0">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-medium text-gray-500 dark:text-dark-300">{{ l('定时监测', 'Scheduled checks') }}</span>
          <div class="flex items-center gap-2">
            <span class="text-xs" :class="task.enabled ? 'text-primary-700 dark:text-primary-300' : 'text-gray-500 dark:text-dark-300'">{{ task.enabled ? l('已启用', 'Enabled') : l('已暂停', 'Paused') }}</span>
            <Toggle :model-value="task.enabled" class="disabled:cursor-not-allowed disabled:opacity-60" :disabled="pending || (!task.enabled && !task.api_key_valid)" :aria-label="l(`定时监测：${task.name}`, `Schedule: ${task.name}`)" @update:model-value="$emit('toggle', $event)" />
          </div>
        </div>
        <div>
          <p class="text-sm font-medium text-gray-900 [overflow-wrap:anywhere] dark:text-gray-100">{{ schedule(task) }}</p>
          <p v-if="task.enabled" class="mt-0.5 text-xs tabular-nums text-gray-500 dark:text-dark-300">{{ l('下次执行', 'Next run') }} · {{ date(task.next_at) }}</p>
        </div>
        <button type="button" class="inline-flex items-center gap-1.5 rounded text-xs font-semibold text-primary-700 hover:underline focus-visible:outline-primary-500 dark:text-primary-300" @click="$emit('accounts')">
          <Icon name="users" size="xs" aria-hidden="true" />
          {{ task.follow_eligible ? l('全部可调度账号', 'All schedulable accounts') : l(`${task.account_count} 个监测账号`, `${task.account_count} selected accounts`) }}
          <Icon name="chevronRight" size="xs" aria-hidden="true" />
        </button>
      </div>

      <div class="min-w-0 rounded-lg border border-gray-100 bg-gray-50/80 p-3 dark:border-dark-700 dark:bg-dark-900/40 sm:col-span-2 xl:col-span-1">
        <div class="flex min-w-0 items-start justify-between gap-3">
          <div class="min-w-0 flex-1 space-y-1.5">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span class="text-xs font-medium text-gray-500 dark:text-dark-300">{{ l('最近监测', 'Latest run') }}</span>
              <span v-if="task.latest.id" class="badge" :class="state.badge">{{ state.label }}</span>
            </div>
            <template v-if="task.latest.id">
              <button type="button" class="block rounded text-left text-sm font-semibold tabular-nums leading-snug text-gray-900 hover:text-primary-700 hover:underline focus-visible:outline-primary-500 dark:text-gray-100 dark:hover:text-primary-300" :aria-label="l(`查看最近监测：${task.name}`, `View latest run: ${task.name}`)" @click="$emit('run-details', task.latest)">
                {{ date(task.latest.started_at || task.latest.queued_at) }}
              </button>
              <p class="text-xs leading-relaxed text-gray-500 dark:text-dark-300">{{ latestSummary }}</p>
            </template>
            <p v-else class="text-sm text-gray-500 dark:text-dark-300">{{ l('尚未执行监测', 'No runs yet') }}</p>
          </div>
          <button v-if="task.preview_id" type="button" class="group w-20 shrink-0 rounded text-left sm:w-24" :aria-label="l(`查看最近产出：${task.name}`, `View latest output: ${task.name}`)" :title="date(task.preview_finished_at)" @click="$emit('preview', task.preview_id)">
            <span class="block aspect-[4/3] overflow-hidden rounded-md border border-gray-200 bg-white dark:border-dark-700 dark:bg-dark-800">
              <span v-if="task.preview_kind === 'text'" class="line-clamp-4 [overflow-wrap:anywhere] px-2 py-1 text-[10px] leading-snug text-gray-600 dark:text-dark-200">{{ task.preview_text || l('原始文本', 'Original text') }}</span>
              <QualityImageThumbnail v-else :key="task.preview_id" :task-id="task.id" :job-id="task.preview_id" />
            </span>
            <span class="mt-1 flex items-center justify-center gap-0.5 text-xs font-medium text-primary-700 group-hover:underline dark:text-primary-300">{{ l('最近产出', 'Latest output') }}<Icon name="chevronRight" size="xs" aria-hidden="true" /></span>
          </button>
        </div>
      </div>
    </div>

    <footer class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-b-xl border-t border-gray-100 bg-gray-50/55 px-4 py-2.5 dark:border-dark-700 dark:bg-dark-900/25 sm:px-5">
      <button type="button" class="btn btn-secondary btn-sm gap-1.5 !font-semibold text-primary-700 dark:text-primary-300" :disabled="pending || task.active || !task.api_key_valid" @click="$emit('run')">
        <Icon :name="task.active ? 'clock' : 'play'" size="xs" aria-hidden="true" />{{ task.active ? l('本轮尚未结束', 'Run in progress') : l('立即监测', 'Run now') }}
      </button>
      <p v-if="!task.api_key_valid" class="text-xs leading-relaxed text-amber-700 dark:text-amber-300">{{ task.api_key_hidden ? l('原密钥对你不可用', 'Original key is unavailable to you') : l('请编辑并绑定有效密钥', 'Edit to bind an active API key') }}</p>
      <div class="ml-auto flex flex-wrap gap-1.5">
        <button type="button" class="btn btn-secondary btn-sm gap-1.5" :disabled="pending" @click="$emit('edit')"><Icon name="edit" size="xs" aria-hidden="true" />{{ l('编辑', 'Edit') }}</button>
        <button type="button" class="btn btn-secondary btn-sm gap-1.5" @click="$emit('copy')"><Icon name="copy" size="xs" aria-hidden="true" />{{ l('复制', 'Copy') }}</button>
        <button type="button" class="btn btn-secondary btn-sm !px-2.5 text-gray-500 hover:!text-red-600 dark:text-dark-300 dark:hover:!text-red-300" :disabled="pending || task.active" :title="l('删除任务', 'Delete task')" :aria-label="l(`删除任务：${task.name}`, `Delete task: ${task.name}`)" @click="$emit('remove')"><Icon name="trash" size="sm" aria-hidden="true" /></button>
      </div>
    </footer>
  </article>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue'
import type { QualityRun, QualityTask } from '@/api/admin/accountQuality'
import Toggle from '@/components/common/Toggle.vue'
import Icon from '@/components/icons/Icon.vue'
import QualityImageThumbnail from './QualityImageThumbnail.vue'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ task: QualityTask; pending: boolean }>()
defineEmits<{ review: []; accounts: []; 'run-details': [run: QualityRun]; preview: [id: number]; run: []; edit: []; copy: []; remove: []; toggle: [enabled: boolean] }>()
const { l, date, duration, effort, schedule, runState, runStatus } = useQualityUI()
const titleID = `quality-task-${useId()}`
const state = computed(() => runState(props.task.latest))
const latestSummary = computed(() => {
  const run = props.task.latest
  if (!run.finished_at) return l(`已处理 ${run.done_count} / ${run.total_count} 个账号`, `${run.done_count} / ${run.total_count} accounts processed`)
  if (!run.total_count) return l('本轮未执行账号监测', 'No accounts checked in this run')
  return `${runStatus(run)} · ${duration(run.started_at, run.finished_at)}`
})
</script>
