<template>
  <BaseDialog :show="true" :title="task.name" width="extra-wide" manage-popovers @close="close">
    <div class="space-y-4">
      <dl class="task-summary grid grid-cols-2 gap-x-5 gap-y-3 rounded-xl border border-gray-200 bg-gray-50/60 p-3.5 text-sm dark:border-dark-700 dark:bg-dark-900/25 lg:grid-cols-4">
        <div><dt>{{ l('测试模型 / 思考等级', 'Model / reasoning effort') }}</dt><dd>{{ task.model }} · {{ effort(task.reasoning_effort) }}</dd></div>
        <div><dt>{{ l('测试模板', 'Test template') }}</dt><dd>{{ task.template_name }}</dd></div>
        <div><dt>{{ l('定时周期', 'Schedule') }}</dt><dd>{{ schedule(task) }}</dd></div>
        <div><dt>{{ l('下次执行', 'Next run') }}</dt><dd class="tabular-nums">{{ task.enabled ? date(task.next_at) : l('已暂停', 'Paused') }}</dd></div>
        <div class="col-span-2"><dt>{{ l('API 密钥 / 分组', 'API key / group') }}</dt><dd>{{ task.api_key_id ? `${task.api_key_name || `#${task.api_key_id}`} / ${task.api_group_name || `#${task.api_group_id}`}` : task.api_key_hidden ? l('原密钥对你不可用', 'Original key is unavailable to you') : l('未绑定 · 请编辑任务', 'Not bound · edit the task') }}</dd></div>
        <div><dt>{{ l('监测范围', 'Account scope') }}</dt><dd>{{ task.follow_eligible ? l('旧任务：跟随可调度 OpenAI 登录账号', 'Legacy task: schedulable OpenAI sign-in accounts') : l(`${task.account_count} 个已选账号`, `${task.account_count} selected accounts`) }}</dd></div>
        <div><dt>{{ l('历史保留', 'Retention') }}</dt><dd>{{ l(`每账号 ${task.keep_count} 条`, `${task.keep_count} per account`) }}</dd></div>
      </dl>
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-2.5 dark:border-dark-700">
        <div class="tabs inline-flex flex-wrap" role="group" :aria-label="l('监测视图', 'Monitoring views')">
          <button type="button" class="tab" :class="tab === 'latest' && 'tab-active'" :aria-pressed="tab === 'latest'" @click="switchTab('latest')">{{ l('最新结果', 'Latest results') }}</button>
          <button type="button" class="tab" :class="tab === 'runs' && 'tab-active'" :aria-pressed="tab === 'runs'" @click="switchTab('runs')">{{ l('监测记录', 'Monitoring runs') }}</button>
          <button type="button" class="tab" :class="tab === 'accounts' && 'tab-active'" :aria-pressed="tab === 'accounts'" @click="switchTab('accounts')">{{ l('监测账号', 'Monitored accounts') }}</button>
        </div>
        <button type="button" class="btn btn-secondary btn-sm ml-auto" :disabled="loading || savingDemotion" @click="reload(true)">
          <Icon name="refresh" size="xs" aria-hidden="true" />
          {{ l('刷新', 'Refresh') }}
        </button>
      </div>
      <p v-if="message" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ message }}</p>

      <QualityPriorityPopover
        v-if="demotion"
        :key="demotion.key"
        :id="popoverID"
        :anchor="demotion.anchor"
        :account-name="demotion.account.name"
        :restore="demotion.restore"
        :now="now"
        :minutes="demotion.settings?.default_minutes"
        :loading="readingDemotion"
        :pending="savingDemotion"
        :message="demotionMessage"
        @dismiss="dismissDemotion"
        @confirm="changeDemotion"
      />

      <section v-if="tab === 'runs' && !selectedRun && !selectedAccount" class="space-y-3">
        <div class="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-dark-700 dark:border-dark-700">
          <button v-for="r in runs" :key="r.id" type="button" class="flex w-full items-center gap-3 px-3.5 py-3 text-left text-sm first:rounded-t-lg last:rounded-b-lg hover:bg-gray-50 dark:hover:bg-dark-700" @click="openRun(r)">
            <span class="hidden h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gray-100 text-gray-500 dark:bg-dark-700 dark:text-dark-200 sm:flex"><Icon name="clock" size="sm" aria-hidden="true" /></span>
            <span class="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <span class="min-w-0"><strong class="font-semibold tabular-nums">{{ date(r.started_at || r.queued_at) }}</strong><span class="muted break-words">{{ r.template }} · {{ r.model }} · {{ effort(r.reasoning_effort) }}</span></span>
              <span><strong class="font-medium">{{ runStatus(r) }}</strong><span class="muted">{{ r.source === 'manual' ? l('手动', 'Manual') : l('定时', 'Scheduled') }} · {{ l('耗时', 'Duration') }} {{ duration(r.started_at, r.finished_at) }}</span></span>
            </span>
            <Icon name="chevronRight" size="sm" class="shrink-0 text-gray-400" aria-hidden="true" />
          </button>
          <p v-if="!runs.length" class="px-3 py-5 text-sm text-gray-500">{{ loading ? l('正在读取…', 'Loading…') : l('暂无监测记录。', 'No runs yet.') }}</p>
        </div>
        <Pagination v-if="runTotal > runSize" :page="runPage" :total="runTotal" :page-size="runSize" :show-page-size-selector="false" @update:page="pageRuns" />
      </section>

      <section v-else-if="tab === 'accounts' && !selectedAccount" class="space-y-3">
        <p v-if="accounts.length > schedulableAccounts.length" class="input-hint">{{ l(`已隐藏 ${accounts.length - schedulableAccounts.length} 个调度关闭或已删除的账号。`, `${accounts.length - schedulableAccounts.length} account(s) are hidden because scheduling is off or they were deleted.`) }}</p>
        <input v-model="search" class="input" :placeholder="l('搜索名称、平台、类型或 ID', 'Search name, platform, type or ID')" :aria-label="l('搜索监测账号', 'Search monitored accounts')" />
        <div ref="accountScroll" class="quality-account-scroll rounded-lg border border-gray-200 dark:border-dark-700" role="region" tabindex="0" :aria-label="l('监测账号列表', 'Monitored accounts')">
          <table class="w-full min-w-[39rem] text-left text-sm">
            <thead class="sticky top-0 z-10 bg-gray-50 text-xs text-gray-600 dark:bg-dark-800 dark:text-dark-200">
              <tr><th scope="col" class="px-3 py-2">{{ l('监测账号', 'Monitored account') }}</th><th scope="col" class="px-2 py-2">{{ l('平台 / 类型', 'Platform / type') }}</th><th scope="col" class="px-2 py-2">{{ l('状态', 'Status') }}</th><th scope="col" class="px-2 py-2">{{ l('容量', 'Capacity') }}</th><th scope="col" class="px-3 py-2">{{ l('操作', 'Actions') }}</th></tr>
            </thead>
            <tbody class="divide-y divide-gray-100 dark:divide-dark-700">
              <tr v-for="a in visibleAccounts" :key="a.id">
                <td class="px-3 py-2 break-all"><strong>{{ a.name }}</strong><span class="muted">#{{ a.id }}</span></td>
                <QualityAccountMetaCells :account="a" :current="capacity[a.id]" :now="now" show-priority />
                <td class="px-3 py-2">
                  <div class="flex flex-wrap gap-1">
                    <button type="button" class="btn btn-secondary btn-sm" @click="openAccount(a)">{{ l('监测历史', 'History') }}</button>
                    <button v-if="a.available" type="button" class="btn btn-secondary btn-sm" aria-haspopup="dialog" :aria-expanded="demotion?.key === `account-${a.id}`" :aria-controls="demotion?.key === `account-${a.id}` ? popoverID : undefined" :aria-disabled="savingDemotion" @click="confirmDemotion(a, `account-${a.id}`, $event)">{{ isDemoted(a) ? l('立即恢复', 'Restore now') : l('临时降级', 'Demote') }}</button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="!visibleAccounts.length" class="px-3 py-5 text-sm text-gray-500">{{ loading ? l('正在读取…', 'Loading…') : l('没有匹配的账号。', 'No matching accounts.') }}</p>
        </div>
        <Pagination v-if="filteredAccounts.length > accountSize" :page="accountPage" :total="filteredAccounts.length" :page-size="accountSize" :show-page-size-selector="false" @update:page="accountPage = $event" />
      </section>

      <section v-else class="space-y-3">
        <div v-if="selectedRun || selectedAccount" class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-gray-200 bg-gray-50/70 px-3 py-2.5 text-sm dark:border-dark-700 dark:bg-dark-900/30">
          <button type="button" class="btn btn-secondary btn-sm" @click="back">
            <Icon name="arrowLeft" size="xs" aria-hidden="true" />
            {{ selectedRun ? l('返回监测记录', 'Back to runs') : tab === 'latest' ? l('返回最新结果', 'Back to latest results') : l('返回账号列表', 'Back to accounts') }}
          </button>
          <div v-if="selectedRun" class="min-w-0 flex-1 basis-40">
            <p class="font-semibold tabular-nums">{{ date(selectedRun.started_at || selectedRun.queued_at) }}</p>
            <p class="muted break-words">{{ selectedRun.template }} · {{ selectedRun.model }} · {{ effort(selectedRun.reasoning_effort) }}</p>
          </div>
          <div v-if="selectedRun" class="min-w-0">
            <p class="font-medium">{{ runStatus(selectedRun) }}</p>
            <p class="muted">{{ l('本轮耗时', 'Run duration') }} · {{ duration(selectedRun.started_at, selectedRun.finished_at) }}</p>
          </div>
          <strong v-else class="min-w-0 break-words font-semibold">{{ selectedAccount?.name }} · {{ l('监测历史', 'History') }}</strong>
        </div>
        <p v-if="selectedRun && resultTotal < selectedRun.done_count && !loading && !message" class="input-hint">{{ l('部分账号结果已按历史保留设置清理；本轮统计仍包含这些结果。', 'Some per-account results have expired. Run totals still include them.') }}</p>
        <QualityResultGallery :task-id="task.id" :records="records" :loading="loading" :by-account="!!selectedAccount" :latest="showLatest" :busy="savingDemotion" :now="now" :open-priority-key="demotion?.key" :popover-id="popoverID" @select="openResult" @demote="demoteResult" />
        <Pagination v-if="resultTotal > resultSize" :page="resultPage" :total="resultTotal" :page-size="resultSize" :show-page-size-selector="false" @update:page="pageResults" />
      </section>
    </div>
  </BaseDialog>
  <BaseDialog v-if="chosen" :show="true" :title="l('监测结果详情', 'Monitoring result details')" width="wide" manage-popovers @close="clearDetail">
    <QualityResultDetail v-if="detail" :key="detail.id" :detail="detail" />
    <div v-else class="space-y-2 py-5">
      <p class="text-sm" :class="detailMessage ? 'text-red-600 dark:text-red-400' : 'text-gray-500 dark:text-dark-300'" :role="detailMessage ? 'alert' : 'status'">{{ detailMessage || l('正在读取结果…', 'Loading result…') }}</p>
      <button v-if="detailMessage" type="button" class="btn btn-secondary btn-sm" @click="choose(chosen)">{{ l('重试', 'Retry') }}</button>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { accountQuality as api, type QualityAccount, type QualityDemotionSettings, type QualityResult, type QualityRun, type QualityTask } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import Pagination from '@/components/common/Pagination.vue'
import Icon from '@/components/icons/Icon.vue'
import { useAppStore } from '@/stores/app'
import QualityResultDetail from './QualityResultDetail.vue'
import QualityResultGallery from './QualityResultGallery.vue'
import QualityPriorityPopover from './QualityPriorityPopover.vue'
import { platformLabel } from '@/utils/platformColors'
import QualityAccountMetaCells from './QualityAccountMetaCells.vue'
import { useQualityCapacity } from './useQualityCapacity'
import { useQualityUI } from './qualityUI'

type Tab = 'latest' | 'runs' | 'accounts'
const props = defineProps<{ task: QualityTask; initialTab?: Tab; initialRun?: QualityRun; initialResult?: number }>()
const emit = defineEmits<{ close: [] }>()
const { l, date, effort, schedule, duration, runStatus, error } = useQualityUI()
const app = useAppStore()
const tab = ref<Tab>(props.initialTab ?? 'latest')
const runs = shallowRef<QualityRun[]>([]), accounts = shallowRef<QualityAccount[]>([])
const runTotal = ref(0), runSize = ref(20), runPage = ref(1)
const resultTotal = ref(0), resultSize = ref(9), resultPage = ref(1)
const search = ref(''), accountPage = ref(1), accountSize = 20, now = ref(Date.now())
const schedulableAccounts = computed(() => accounts.value.filter(account => account.schedulable))
const filteredAccounts = computed(() => {
  const key = search.value.trim().toLocaleLowerCase()
  return !key ? schedulableAccounts.value : schedulableAccounts.value.filter(a => [a.name, a.platform && platformLabel(a.platform), a.platform, a.type].some(value => value?.toLocaleLowerCase().includes(key)) || String(a.id) === key)
})
const visibleAccounts = computed(() => filteredAccounts.value.slice((accountPage.value - 1) * accountSize, accountPage.value * accountSize))
const accountScroll = ref<HTMLElement>()
watch(search, () => { accountPage.value = 1; dismissDemotion(false) })
watch(accountPage, () => dismissDemotion(false))
watch([search, accountPage], () => { if (accountScroll.value) accountScroll.value.scrollTop = 0 }, { flush: 'post' })
type AccountSummary = Pick<QualityAccount, 'id' | 'name' | 'demoted_until'>
const selectedRun = shallowRef<QualityRun | null>(props.initialRun ?? null), selectedAccount = shallowRef<AccountSummary | null>(null)
const capacity = useQualityCapacity(() => tab.value === 'accounts' && !selectedAccount.value ? visibleAccounts.value : [])
const showLatest = computed(() => tab.value === 'latest' && !selectedAccount.value && !selectedRun.value)
const popoverID = `quality-priority-${useId()}`
const records = shallowRef<QualityResult[]>([]), detail = shallowRef<QualityResult | null>(null)
const chosen = ref(0), loading = ref(false), detailLoading = ref(false), message = ref(''), detailMessage = ref('')
const demotion = shallowRef<{ account: AccountSummary; anchor: HTMLElement; key: string; restore: boolean; settings?: QualityDemotionSettings } | null>(null)
const readingDemotion = ref(false), savingDemotion = ref(false), demotionMessage = ref('')
let detailRequest: AbortController | undefined
let generation = 0, resultGeneration = 0, demotionGeneration = 0, alive = true, lastAccountsLoad = 0
let timer: ReturnType<typeof setInterval>
function isDemoted(a: AccountSummary) { return !!a.demoted_until && Date.parse(a.demoted_until) > now.value }
function clearDetail() {
  ++resultGeneration
  detailRequest?.abort(); detailRequest = undefined
  chosen.value = 0; detail.value = null; detailLoading.value = false; detailMessage.value = ''
}
function clearResults() { clearDetail(); records.value = []; resultTotal.value = 0 }
function resetDemotion() { ++demotionGeneration; demotion.value = null; readingDemotion.value = false; demotionMessage.value = '' }
function dismissDemotion(restoreFocus: boolean) {
  if (savingDemotion.value) return
  const anchor = demotion.value?.anchor
  resetDemotion()
  if (restoreFocus) void nextTick(() => { if (!demotion.value && anchor?.isConnected) anchor.focus({ preventScroll: true }) })
}
function switchTab(next: Tab) { if (!savingDemotion.value) { tab.value = next; back() } }
function back() { if (savingDemotion.value) return; selectedRun.value = null; selectedAccount.value = null; resetDemotion(); pageResults(1) }
function openRun(run: QualityRun) { selectedRun.value = run; pageResults(1) }
function openAccount(a: AccountSummary) { if (!savingDemotion.value) { resetDemotion(); selectedAccount.value = a; pageResults(1) } }
function pageRuns(page: number) { runPage.value = page; void reload(true) }
function pageResults(page: number) { if (savingDemotion.value) return; resetDemotion(); clearResults(); resultPage.value = page; void reload(true) }
function resultAccount(r: QualityResult): AccountSummary {
  return { id: r.account_id, name: r.account_name, demoted_until: r.account_demoted_until }
}
function openResult(r: QualityResult) {
  if (showLatest.value) openAccount(resultAccount(r))
  else void choose(r.id)
}
function demoteResult(r: QualityResult, event: MouseEvent) { void confirmDemotion(resultAccount(r), `result-${r.id}`, event) }
async function choose(id: number) {
  if ((chosen.value === id && detailLoading.value) || savingDemotion.value) return
  resetDemotion()
  const token = ++resultGeneration
  detailRequest?.abort()
  const controller = new AbortController()
  detailRequest = controller
  chosen.value = id
  if (detail.value?.id !== id) detail.value = null
  detailLoading.value = true; detailMessage.value = ''
  try {
    const result = await api.result(props.task.id, id, controller.signal)
    if (alive && token === resultGeneration) detail.value = result
  } catch (e) {
    if (alive && token === resultGeneration) { detail.value = null; detailMessage.value = error(e) }
  } finally { if (token === resultGeneration) { detailLoading.value = false; detailRequest = undefined } }
}
async function reload(force = false) {
  if (loading.value && !force) return
  const token = ++generation
  const valid = () => alive && generation === token
  loading.value = true
  message.value = ''
  try {
    const run = selectedRun.value
    const account = selectedAccount.value
    if (run || account || tab.value === 'latest') {
      const runResult = run ? await api.runResults(props.task.id, run.id, resultPage.value) : null
      const result = runResult ?? (account ? await api.history(props.task.id, resultPage.value, account.id) : await api.latest(props.task.id, resultPage.value))
      if (!valid()) return
      if (runResult) selectedRun.value = runResult.run
      const last = Math.max(1, Math.ceil(result.total / result.page_size))
      if (resultPage.value > last) { pageResults(last); return }
      resultTotal.value = result.total; resultSize.value = result.page_size; records.value = result.items
      const current = result.items.find(r => r.id === chosen.value)
      if (current && detail.value && current.status !== detail.value.status) void choose(current.id)
    } else if (tab.value === 'runs') {
      const r = await api.runs(props.task.id, runPage.value)
      if (valid()) {
        const last = Math.max(1, Math.ceil(r.total / r.page_size))
        if (runPage.value > last) { pageRuns(last); return }
        runs.value = r.items; runTotal.value = r.total; runSize.value = r.page_size
      }
    } else {
      const a = await api.taskAccounts(props.task.id)
      if (valid()) {
        accounts.value = a; lastAccountsLoad = Date.now()
        accountPage.value = Math.min(accountPage.value, Math.max(1, Math.ceil(filteredAccounts.value.length / accountSize)))
      }
    }
  } catch (e) { if (valid()) message.value = error(e) }
  finally { if (valid()) loading.value = false }
}
async function confirmDemotion(account: AccountSummary, key: string, event: MouseEvent) {
  if (savingDemotion.value || !(event.currentTarget instanceof HTMLElement)) return
  if (demotion.value?.key === key) { dismissDemotion(true); return }
  const anchor = event.currentTarget
  const token = ++demotionGeneration
  demotionMessage.value = ''
  now.value = Date.now()
  const restore = isDemoted(account)
  demotion.value = { account, anchor, key, restore }
  readingDemotion.value = !restore
  if (restore) return
  try {
    const settings = await api.demotionSettings()
    if (alive && token === demotionGeneration) demotion.value = { account, anchor, key, restore, settings }
  } catch (e) { if (alive && token === demotionGeneration) demotionMessage.value = error(e) }
  finally { if (token === demotionGeneration) readingDemotion.value = false }
}
async function changeDemotion() {
  const choice = demotion.value
  if (!choice || savingDemotion.value || (!choice.restore && !choice.settings)) return
  savingDemotion.value = true
  demotionMessage.value = ''
  try {
    const result = await api.demote(choice.account.id, choice.settings?.revision)
    if (!alive) return
    savingDemotion.value = false
    dismissDemotion(true)
    app.showSuccess(result.demoted_until ? l(`降级已生效，将于 ${date(result.demoted_until)} 恢复`, `Demoted until ${date(result.demoted_until)}`) : l('已恢复基础优先级', 'Priority restored'))
    now.value = Date.now()
    accounts.value = accounts.value.map(a => a.id === choice.account.id ? { ...a, demoted_until: result.demoted_until } : a)
    records.value = records.value.map(r => r.account_id === choice.account.id ? { ...r, account_demoted_until: result.demoted_until } : r)
    void reload(true)
  } catch (e) {
    if (!alive || demotion.value !== choice) return
    demotionMessage.value = error(e)
    if (!choice.restore && typeof e === 'object' && e && 'status' in e && e.status === 409) {
      // Settings changed between preview and confirm. Fetch fresh timing, never resubmit automatically.
      demotion.value = { ...choice, settings: undefined }
      readingDemotion.value = true
      try {
        const settings = await api.demotionSettings()
        if (alive) demotion.value = { ...choice, settings }
      }
      catch (refreshError) { if (alive) demotionMessage.value = error(refreshError) }
      finally { readingDemotion.value = false }
    }
  } finally { savingDemotion.value = false }
}
function close() { if (demotion.value) dismissDemotion(true); else if (!savingDemotion.value) emit('close') }
onMounted(() => {
  void reload()
  if (props.initialResult) void choose(props.initialResult)
  timer = setInterval(() => {
    if (document.hidden) return
    now.value = Date.now()
    if (!savingDemotion.value && !readingDemotion.value && !demotion.value && (tab.value !== 'accounts' || selectedAccount.value || Date.now() - lastAccountsLoad > 30000)) void reload()
  }, 15000)
})
onBeforeUnmount(() => { alive = false; detailRequest?.abort(); clearInterval(timer) })
</script>

<style scoped>
dt, .muted { @apply block text-xs text-gray-500 dark:text-dark-300; }
dd { @apply mt-1 break-words font-medium text-gray-900 dark:text-gray-100; }
.task-summary dd { overflow-wrap: anywhere; }
</style>
