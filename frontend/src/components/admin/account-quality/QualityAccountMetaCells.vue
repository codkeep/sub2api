<template>
  <td class="px-2 py-2">
    <PlatformTypeBadge
      v-if="account.platform && account.type"
      :platform="account.platform"
      :type="account.type"
      :auth-mode="account.auth_mode"
      :plan-type="account.plan_type"
      :subscription-expires-at="account.subscription_expires_at"
    />
    <span v-else class="text-gray-500">—</span>
  </td>
  <td class="px-2 py-2">
    <div class="flex flex-wrap items-start gap-1.5">
      <div class="space-y-0.5">
        <span class="badge whitespace-nowrap" :class="status.badge">{{ status.label }}</span>
        <span v-if="account.status_until" class="block whitespace-nowrap text-xs tabular-nums text-gray-500 dark:text-dark-300">{{ l('预计恢复', 'Resumes') }} {{ date(account.status_until) }}</span>
      </div>
      <span v-if="demoted" class="badge badge-warning whitespace-nowrap" :title="date(account.demoted_until)">{{ l('已降级', 'Demoted') }}<template v-if="showPriority"> · {{ date(account.demoted_until) }}</template></span>
      <span v-else-if="showPriority && account.available" class="badge badge-success whitespace-nowrap">{{ l('优先级正常', 'Normal priority') }}</span>
    </div>
  </td>
  <td class="px-2 py-2">
    <CapacityBadge v-if="account.available" :color-class="capacityClass" :current="current ?? '—'" :max="account.concurrency > 0 ? account.concurrency : '∞'" :tooltip="current === undefined ? l('当前并发未知', 'Current concurrency unknown') : l('当前并发 / 并发上限', 'Active requests / concurrency limit')" />
    <span v-else class="text-gray-500">—</span>
  </td>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { QualityAccount } from '@/api/admin/accountQuality'
import CapacityBadge from '@/components/account/CapacityBadge.vue'
import PlatformTypeBadge from '@/components/common/PlatformTypeBadge.vue'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ account: QualityAccount; current?: number; now: number; showPriority?: boolean }>()
const { l, date } = useQualityUI()
const { t } = useI18n()
const demoted = computed(() => !!props.account.demoted_until && Date.parse(props.account.demoted_until) > props.now)
const capacityClass = computed(() => {
  if (props.current === undefined || props.current === 0) return 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400'
  if (props.account.concurrency > 0 && props.current >= props.account.concurrency) return 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
  return 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400'
})
const status = computed(() => {
  const shared = (key: string, badge: string) => ({ label: t(`admin.accounts.status.${key}`), badge })
  switch (props.account.status) {
    case 'active': return shared('active', 'badge-success')
    case 'error': return shared('error', 'badge-danger')
    case 'inactive':
    case 'disabled': return shared('inactive', 'badge-gray')
    case 'unschedulable': return shared('paused', 'badge-gray')
    case 'rate_limited': return shared('rateLimited', 'badge-warning')
    case 'overloaded': return shared('overloaded', 'badge-danger')
    case 'temp_unschedulable': return shared('tempUnschedulable', 'badge-warning')
    case 'quota_exceeded': return shared('quotaExceeded', 'badge-warning')
    case 'expired': return { label: l('已过期', 'Expired'), badge: 'badge-warning' }
    case 'deleted': return { label: l('已删除', 'Deleted'), badge: 'badge-gray' }
    default: return { label: l('不可调度', 'Unavailable'), badge: 'badge-warning' }
  }
})
</script>
