<template>
  <div v-if="records.length" class="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3">
    <article v-for="r in records" :key="r.id" class="min-w-0 overflow-hidden rounded-xl border"
      :class="selected === r.id ? 'border-primary-500 bg-primary-50 dark:bg-primary-900/20' : 'border-gray-200 hover:border-primary-400 dark:border-dark-700 dark:hover:border-primary-500'" >
      <button type="button" class="block w-full text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500" @click="$emit('select', r)">
      <div class="aspect-[4/3] w-full border-b border-gray-100 bg-gray-50 dark:border-dark-700 dark:bg-dark-800">
        <QualitySVGThumbnail v-if="r.has_svg" :key="r.id" :task-id="taskId" :job-id="r.id" />
        <div v-else class="flex h-full flex-col items-center justify-center gap-1 px-2 text-center text-xs text-gray-500 dark:text-dark-300">
          <Icon name="clipboard" size="md" />
          {{ r.status === 'queued' || r.status === 'running' ? status(r.status) : l('无 SVG 预览', 'No SVG preview') }}
        </div>
      </div>
      <div class="space-y-1 p-2.5 text-xs text-gray-500 dark:text-dark-300">
        <div class="flex items-start justify-between gap-2">
          <strong class="min-w-0 truncate text-sm text-gray-900 dark:text-gray-100" :title="byAccount ? r.template : r.account_name">{{ byAccount ? r.template : r.account_name }}</strong>
          <span v-if="!latest && r.auto_demoted_until" class="badge badge-warning shrink-0" :title="r.demotion_keyword">{{ l('自动降级', 'Auto-demoted') }}</span>
        </div>
        <p class="truncate" :title="date(r.finished_at || r.started_at || r.queued_at)">{{ date(r.finished_at || r.started_at || r.queued_at) }}</p>
        <p class="break-all">{{ r.upstream_model || r.model }} · {{ effort(r.upstream_effort || r.reasoning_effort) }}</p>
        <p>{{ status(r.status) }} · {{ resultDuration(r) }} <template v-if="r.attempt_count > 1">· {{ l(`尝试 ${r.attempt_count} 次`, `${r.attempt_count} attempts`) }}</template></p>
        <p v-if="latest && r.note" class="line-clamp-2 break-all text-amber-700 dark:text-amber-300" :title="r.note">{{ r.note }}</p>
        <p v-if="latest" class="text-primary-600 dark:text-primary-400">{{ l('查看账号历史 →', 'View account history →') }}</p>
      </div>
      </button>
      <div v-if="latest" class="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 px-2.5 py-2 dark:border-dark-700">
        <span v-if="!r.account_available" class="badge badge-secondary">{{ l('账号不可用', 'Account unavailable') }}</span>
        <span v-else-if="demoted(r)" class="badge badge-warning" :title="date(r.account_demoted_until)">{{ l('已降级', 'Demoted') }}</span>
        <span v-else class="badge badge-success">{{ l('正常', 'Normal') }}</span>
        <button v-if="r.account_available" type="button" class="btn btn-secondary btn-sm" :disabled="busy" @click="$emit('demote', r)">{{ demoted(r) ? l('立即恢复', 'Restore now') : l('临时降级', 'Demote') }}</button>
      </div>
    </article>
  </div>
  <p v-else class="rounded-xl border border-dashed border-gray-200 p-5 text-sm text-gray-500 dark:border-dark-700 dark:text-dark-300">
    {{ loading ? l('正在读取…', 'Loading…') : l('暂无可查看的账号结果。', 'No retained account results.') }}
  </p>
</template>
<script setup lang="ts">
import type { QualityResult } from '@/api/admin/accountQuality'
import Icon from '@/components/icons/Icon.vue'
import QualitySVGThumbnail from './QualitySVGThumbnail.vue'
import { useQualityUI } from './qualityUI'
const props = defineProps<{ taskId: number; records: QualityResult[]; selected: number; loading: boolean; byAccount: boolean; latest: boolean; busy: boolean; now: number }>()
defineEmits<{ select: [result: QualityResult]; demote: [result: QualityResult] }>()
const { l, date, status, resultDuration, effort } = useQualityUI()
function demoted(r: QualityResult) { return !!r.account_demoted_until && Date.parse(r.account_demoted_until) > props.now }
</script>
