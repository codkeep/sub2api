<template>
  <div v-if="compact" class="flex h-full min-w-0 items-center gap-3 px-3.5 py-2.5">
    <span class="flex size-9 shrink-0 items-center justify-center rounded-lg border border-amber-500/20 bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300" aria-hidden="true">
      <Icon :name="resume ? 'clock' : 'infoCircle'" size="sm" />
    </span>
    <div class="min-w-0 flex-1">
      <p class="text-[11px] font-medium leading-4 text-gray-500 dark:text-dark-300">{{ l('跳过原因 · 监测时', 'Skip reason · at check time') }}</p>
      <div v-if="compactStatus" class="mt-1 flex min-w-0 flex-wrap items-center gap-1.5">
        <span class="badge min-w-0" :class="compactStatus.badge"><span class="truncate">{{ compactStatus.label }}</span></span>
        <span
          v-if="context?.code === 'rate_limited'"
          class="inline-flex shrink-0 items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium tabular-nums text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
          aria-hidden="true"
        >
          <Icon name="exclamationTriangle" size="xs" :stroke-width="2" />
          429
        </span>
      </div>
      <p v-else class="mt-1 line-clamp-3 text-xs font-medium leading-4 text-gray-700 [overflow-wrap:anywhere] dark:text-dark-100">{{ reason }}</p>
      <time
        v-if="resume"
        :datetime="resume.until"
        class="mt-1 line-clamp-2 text-xs leading-4 tabular-nums text-gray-600 dark:text-dark-300"
      >{{ resume.text }}</time>
    </div>
  </div>
  <div
    v-else
    class="flex min-w-0 items-start gap-2.5 rounded-lg border border-amber-500/20 bg-amber-50/60 p-4 dark:bg-amber-500/[0.06]"
  >
    <span class="flex size-7 shrink-0 items-center justify-center rounded-md bg-amber-100/80 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" aria-hidden="true">
      <Icon :name="context?.until ? 'clock' : 'infoCircle'" size="sm" />
    </span>
    <div class="min-w-0 flex-1 [overflow-wrap:anywhere]">
      <p class="text-[11px] font-medium text-amber-800 dark:text-amber-300">{{ l('跳过原因 · 监测时', 'Skip reason · at check time') }}</p>
      <p class="mt-0.5 text-sm font-semibold leading-relaxed text-gray-900 dark:text-gray-100">{{ reason }}</p>
      <dl v-if="context?.until || context?.account_status || context?.parent_status" class="mt-1.5 flex flex-wrap gap-x-5 gap-y-1 text-xs leading-relaxed text-gray-600 dark:text-dark-200">
        <div v-if="context?.until" class="flex flex-wrap items-baseline gap-x-1.5">
          <dt>{{ timeLabel }}</dt><dd class="font-medium tabular-nums"><time :datetime="context.until">{{ date(context.until) }}</time></dd>
        </div>
        <div v-if="context?.account_status" class="flex flex-wrap items-baseline gap-x-1.5">
          <dt>{{ l('账号基础状态', 'Account base status') }}</dt><dd class="font-medium">{{ baseStatus(context.account_status) }}</dd>
        </div>
        <div v-if="context?.parent_status" class="flex flex-wrap items-baseline gap-x-1.5">
          <dt>{{ l('母账号基础状态', 'Parent base status') }}</dt><dd class="font-medium">{{ baseStatus(context.parent_status) }}</dd>
        </div>
      </dl>
      <p v-if="!context" class="mt-1 text-xs leading-relaxed text-gray-500 dark:text-dark-300">{{ l('这条旧记录未保存当时的具体状态。', 'This older result did not capture the status at check time.') }}</p>
      <p v-else-if="result.attempt_count > 0" class="mt-2 text-xs leading-relaxed text-gray-600 dark:text-dark-200">{{ l('仅本次预检未发送请求；耗时和次数来自已执行的尝试。', 'This preflight did not send a request; duration and count refer to earlier attempts.') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { QualityResult } from '@/api/admin/accountQuality'
import Icon from '@/components/icons/Icon.vue'
import { formatCountdown } from '@/utils/format'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ result: QualityResult; compact?: boolean; now?: number }>()
const { l, date } = useQualityUI()
const { t } = useI18n()
const context = computed(() => props.result.skip_context)
const compactStatus = computed<{ label: string; badge: string; resumes?: boolean } | undefined>(() => {
  const v = context.value
  const parent = v?.subject === 'parent'
  switch (v?.code) {
    case 'rate_limited':
      return { label: parent ? l('母账号限流中', 'Parent rate limited') : t('admin.accounts.status.rateLimited'), badge: 'badge-warning', resumes: true }
    case 'overloaded':
      return { label: t('admin.accounts.status.overloaded'), badge: 'badge-danger', resumes: true }
    case 'demoted':
      return { label: l('临时降级中', 'Temporarily demoted'), badge: 'badge-warning', resumes: true }
    case 'temp_unschedulable':
      return { label: parent ? l('母账号暂不可调度', 'Parent temporarily unavailable') : t('admin.accounts.status.tempUnschedulable'), badge: 'badge-warning', resumes: true }
    case 'scheduling_threshold':
      return { label: parent ? l('母账号用量达阈值', 'Parent usage threshold reached') : l('用量达阈值', 'Usage threshold reached'), badge: 'badge-warning', resumes: true }
    case 'expired':
      return { label: parent ? l('母账号已过期', 'Parent expired') : t('admin.accounts.status.expired'), badge: 'badge-gray' }
    default:
      return undefined
  }
})
const resume = computed(() => {
  const until = context.value?.until
  if (!compactStatus.value?.resumes || !until) return undefined
  const now = props.now ?? Date.now()
  const remaining = Date.parse(until) - now
  if (!Number.isFinite(remaining)) return undefined
  if (remaining <= 0) return { until, text: l('原恢复时间已过', 'Recorded resume time has passed') }
  if (remaining < 60_000) return { until, text: l('不到 1 分钟自动恢复', 'Auto resumes in under 1 min') }
  const time = formatCountdown(until, now)
  return time ? { until, text: t('admin.accounts.status.rateLimitedAutoResume', { time }) } : undefined
})
const reason = computed(() => {
  const v = context.value
  const note = props.result.note || l('本次未执行监测', 'No check performed')
  if (!v) return note
  const parent = v.subject === 'parent'
  const zh = parent ? '母账号' : '账号'
  const en = parent ? 'Parent account' : 'Account'
  switch (v.code) {
    case 'missing_binding': return l('任务未绑定 API 密钥，请编辑任务', 'No API key linked. Edit the task')
    case 'binding_unavailable': return l('API 密钥或绑定分组已不可用，请检查任务配置', 'The API key or its group is unavailable. Check task settings')
    case 'not_in_group': return l('账号已不在密钥分组', 'Account no longer belongs to the API key group')
    case 'missing': return l(`${zh}已删除或不存在`, `${en} is missing or deleted`)
    case 'credential_unavailable': return l('无法读取或校验母账号凭据', 'Parent credentials could not be loaded or validated')
    case 'demoted': return l('账号处于临时降级期', 'Account is temporarily demoted')
    case 'synthetic': return l(`${zh}是界面演示账号，不执行真实监测`, `${en} is for UI demonstration only`)
    case 'not_active': {
      const status = parent ? v.parent_status : v.account_status
      if (status === 'error') return l(`${zh}处于异常状态`, `${en} is in an error state`)
      if (status === 'disabled' || status === 'inactive') return l(`${zh}已停用`, `${en} is disabled`)
      if (status === 'expired') return l(`${zh}已过期`, `${en} has expired`)
      return l(`${zh}未启用`, `${en} is not active`)
    }
    case 'unschedulable': return l('账号调度开关已关闭', 'Account scheduling is turned off')
    case 'expired': return l(`${zh}已到期并自动暂停`, `${en} expired and was paused automatically`)
    case 'overloaded': return l('账号处于过载冷却期', 'Account is in overload cooldown')
    case 'rate_limited': return l('账号处于限流中', 'Account is rate limited')
    case 'temp_unschedulable': return l(`${zh}暂不可调度`, `${en} is temporarily unavailable`)
    case 'scheduling_threshold': return l(`${zh}已触发用量调度阈值`, `${en} reached its scheduling usage threshold`)
    case 'quota_exceeded': return l('账号额度已用尽', 'Account quota is exhausted')
    default: return note
  }
})
const timeLabel = computed(() => {
  switch (context.value?.code) {
    case 'rate_limited': return l('当时的限流重置时间', 'Rate-limit reset as recorded')
    case 'expired': return l('当时的到期时间', 'Expiry as recorded')
    default: return l('当时设定的恢复时间', 'Resume time as recorded')
  }
})
function baseStatus(value: string) {
  switch (value) {
    case 'active': return l('已启用', 'Active')
    case 'disabled':
    case 'inactive': return l('已停用', 'Disabled')
    case 'error': return l('异常', 'Error')
    case 'expired': return l('已过期', 'Expired')
    default: return value
  }
}
</script>
