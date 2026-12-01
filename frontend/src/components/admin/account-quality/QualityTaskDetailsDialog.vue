<template>
  <BaseDialog :show="true" :title="task.name" width="extra-wide" manage-popovers @close="close">
    <div class="space-y-4">
      <details class="group rounded-xl border border-gray-200 bg-gray-50/70 dark:border-dark-700 dark:bg-dark-900/35">
        <summary class="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-4 py-2.5 text-sm focus-visible:outline-primary-500 [&::-webkit-details-marker]:hidden">
          <Icon name="chevronRight" size="xs" class="shrink-0 text-gray-500 group-open:rotate-90 dark:text-dark-300" aria-hidden="true" />
          <span class="font-semibold text-gray-900 dark:text-gray-100">{{ l('任务配置', 'Task configuration') }}</span>
          <span class="min-w-0 break-all text-xs text-gray-500 dark:text-dark-300">{{ task.model }} · {{ effort(task.reasoning_effort) }} · {{ schedule(task) }}</span>
        </summary>
        <div class="overflow-hidden rounded-b-xl border-t border-gray-200 dark:border-dark-700">
          <dl class="task-summary grid grid-cols-2 gap-x-5 gap-y-3 bg-white px-4 py-3.5 text-sm dark:bg-dark-800 lg:grid-cols-4">
            <div><dt>{{ l('测试模型 / 思考等级', 'Model / reasoning effort') }}</dt><dd>{{ task.model }} · {{ effort(task.reasoning_effort) }}</dd></div>
            <div><dt>{{ l('测试模板', 'Test template') }}</dt><dd>{{ task.template_name }}</dd></div>
            <div><dt>{{ l('定时周期', 'Schedule') }}</dt><dd>{{ schedule(task) }}</dd></div>
            <div><dt>{{ l('下次执行', 'Next run') }}</dt><dd class="tabular-nums">{{ task.enabled ? date(task.next_at) : l('已暂停', 'Paused') }}</dd></div>
            <div class="col-span-2"><dt>{{ l('API 密钥 / 分组', 'API key / group') }}</dt><dd>{{ task.api_key_id ? `${task.api_key_name || `#${task.api_key_id}`} / ${task.api_group_name || `#${task.api_group_id}`}` : task.api_key_hidden ? l('原密钥对你不可用', 'Original key is unavailable to you') : l('未绑定 · 请编辑任务', 'Not bound · edit the task') }}</dd></div>
            <div><dt>{{ l('监测范围', 'Account scope') }}</dt><dd>{{ task.follow_eligible ? l('旧任务：跟随可调度 OpenAI 登录账号', 'Legacy task: schedulable OpenAI sign-in accounts') : l(`${task.account_count} 个已选账号`, `${task.account_count} selected accounts`) }}</dd></div>
            <div><dt>{{ l('历史保留', 'Retention') }}</dt><dd>{{ l(`每账号 ${task.keep_count} 条`, `${task.keep_count} per account`) }}</dd></div>
          </dl>
        </div>
      </details>
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 pb-2.5 dark:border-dark-700">
        <div ref="viewControls" class="tabs inline-flex flex-wrap" role="group" :aria-label="l('监测视图', 'Monitoring views')">
          <button type="button" class="tab" :class="tab === 'latest' && 'tab-active'" :aria-pressed="tab === 'latest'" @click="switchTab('latest')">{{ l('最新结果', 'Latest results') }}</button>
          <button type="button" class="tab" :class="tab === 'runs' && 'tab-active'" :aria-pressed="tab === 'runs'" @click="switchTab('runs')">{{ l('监测记录', 'Monitoring runs') }}</button>
          <button type="button" class="tab" :class="tab === 'accounts' && 'tab-active'" :aria-pressed="tab === 'accounts'" @click="switchTab('accounts')">{{ l('监测账号', 'Monitored accounts') }}</button>
        </div>
        <button type="button" class="btn btn-secondary btn-sm ml-auto" :disabled="loading || savingDemotion" @click="reload(true)">
          <Icon name="refresh" size="xs" aria-hidden="true" />
          {{ l('刷新', 'Refresh') }}
        </button>
      </div>
      <QualityNotice v-if="message" tone="error">{{ message }}</QualityNotice>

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
        <ul v-if="runs.length" ref="runList" class="space-y-2.5">
          <li v-for="r in runs" :key="r.id" :data-run-id="r.id">
            <QualityRunSummary :run="r" :now="now" show-action @open="openRun(r)" />
          </li>
        </ul>
        <p v-else class="rounded-xl border border-dashed border-gray-200 p-6 text-center text-sm text-gray-500 dark:border-dark-700 dark:text-dark-300">
          {{ loading ? l('正在读取…', 'Loading…') : l('暂无监测记录。', 'No runs yet.') }}
        </p>
        <Pagination v-if="runTotal > runSize" :page="runPage" :total="runTotal" :page-size="runSize" :show-page-size-selector="false" @update:page="pageRuns" />
      </section>

      <section v-else-if="tab === 'accounts' && !selectedAccount" class="space-y-3">
        <p v-if="accounts.length > schedulableAccounts.length" class="input-hint">{{ l(`已隐藏 ${accounts.length - schedulableAccounts.length} 个调度关闭或已删除的账号。`, `${accounts.length - schedulableAccounts.length} account(s) are hidden because scheduling is off or they were deleted.`) }}</p>
        <QualityAccountTable ref="accountScroll" :rows="visibleAccounts" :now="now" :capacity="capacity" :empty-text="loading ? l('正在读取…', 'Loading…') : l('没有匹配的账号。', 'No matching accounts.')">
          <template #toolbar>
            <div class="flex flex-wrap items-center justify-between gap-2.5">
              <QualitySearchInput v-model="search" class="w-full sm:max-w-xs" :label="l('搜索监测账号', 'Search monitored accounts')" :placeholder="l('搜索名称、平台、类型或 ID', 'Search name, platform, type or ID')" />
              <span class="text-xs tabular-nums text-gray-500 dark:text-dark-300">{{ l(`${filteredAccounts.length} 个账号`, `${filteredAccounts.length} accounts`) }}</span>
            </div>
          </template>
          <template #actions="{ account: a }">
            <div class="flex flex-wrap gap-1.5">
              <button type="button" class="btn btn-secondary btn-sm" :disabled="savingDemotion" @click="openAccount(a)">{{ l('监测历史', 'History') }}</button>
              <button v-if="a.available" type="button" class="btn btn-secondary btn-sm" aria-haspopup="dialog" :aria-expanded="demotion?.key === `account-${a.id}`" :aria-controls="demotion?.key === `account-${a.id}` ? popoverID : undefined" :aria-disabled="savingDemotion" @click="confirmDemotion(a, `account-${a.id}`, $event)">{{ isDemoted(a) ? l('立即恢复', 'Restore now') : l('临时降级', 'Demote') }}</button>
            </div>
          </template>
        </QualityAccountTable>
        <Pagination v-if="filteredAccounts.length > accountSize" :page="accountPage" :total="filteredAccounts.length" :page-size="accountSize" :show-page-size-selector="false" @update:page="accountPage = $event" />
      </section>

      <section v-else class="space-y-3">
        <div v-if="selectedRun" class="space-y-2.5">
          <button ref="runBackButton" type="button" class="btn btn-secondary btn-sm" @click="back">
            <Icon name="arrowLeft" size="xs" aria-hidden="true" />
            {{ l('返回监测记录', 'Back to runs') }}
          </button>
          <QualityRunSummary :run="selectedRun" :now="now" />
        </div>
        <div v-else-if="selectedAccount" class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-gray-200 bg-gray-50/70 px-3 py-2.5 text-sm dark:border-dark-700 dark:bg-dark-900/30">
          <button ref="accountBackButton" type="button" class="btn btn-secondary btn-sm" @click="back">
            <Icon name="arrowLeft" size="xs" aria-hidden="true" />
            {{ tab === 'latest' ? l('返回最新结果', 'Back to latest results') : l('返回账号列表', 'Back to accounts') }}
          </button>
          <strong class="min-w-0 font-semibold [overflow-wrap:anywhere]">{{ selectedAccount.name }} <span class="font-mono text-xs font-normal text-gray-500 dark:text-dark-300">#{{ selectedAccount.id }}</span> · {{ l('监测历史', 'History') }}</strong>
        </div>
        <p v-if="selectedRun && resultTotal < selectedRun.done_count && !loading && !message" class="input-hint">{{ l('部分账号结果已按历史保留设置清理；本轮统计仍包含这些结果。', 'Some per-account results have expired. Run totals still include them.') }}</p>
        <QualityResultGallery :task-id="task.id" :records="records" :loading="loading" :by-account="!!selectedAccount" :latest="showLatest" :busy="savingDemotion" :now="now" :open-priority-key="demotion?.key" :popover-id="popoverID" @select="openResult" @demote="demoteResult" />
        <Pagination :page="resultPage" :total="resultTotal" :page-size="resultSize" @update:page="pageResults">
          <template #page-size>
            <div class="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
              <span>{{ l('每页', 'Per page') }}:</span>
              <Select
                class="w-20"
                :aria-label="l('每页显示条数', 'Results per page')"
                :model-value="resultSize"
                :options="resultSizeOptions"
                :disabled="savingDemotion"
                @update:model-value="changeResultSize"
              />
            </div>
          </template>
        </Pagination>
      </section>
    </div>
  </BaseDialog>
  <BaseDialog v-if="chosen" :show="true" :title="l('监测结果详情', 'Monitoring result details')" width="extra-wide" manage-popovers @close="clearDetail">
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
import Select from '@/components/common/Select.vue'
import Icon from '@/components/icons/Icon.vue'
import { useAppStore } from '@/stores/app'
import QualityResultDetail from './QualityResultDetail.vue'
import QualityResultGallery from './QualityResultGallery.vue'
import QualityRunSummary from './QualityRunSummary.vue'
import QualityPriorityPopover from './QualityPriorityPopover.vue'
import { platformLabel } from '@/utils/platformColors'
import QualityAccountTable from './QualityAccountTable.vue'
import QualityNotice from './QualityNotice.vue'
import QualitySearchInput from './QualitySearchInput.vue'
import { useQualityCapacity } from './useQualityCapacity'
import { useQualityUI } from './qualityUI'

type Tab = 'latest' | 'runs' | 'accounts'
const props = defineProps<{ task: QualityTask; initialTab?: Tab; initialRun?: QualityRun; initialResult?: number }>()
const emit = defineEmits<{ close: [] }>()
const { l, date, effort, schedule, error } = useQualityUI()
const app = useAppStore()
const viewControls = ref<HTMLElement>()
const tab = ref<Tab>(props.initialTab ?? 'latest')
const runs = shallowRef<QualityRun[]>([]), accounts = shallowRef<QualityAccount[]>([])
const runTotal = ref(0), runSize = ref(20), runPage = ref(1)
const runList = ref<HTMLUListElement>(), runBackButton = ref<HTMLButtonElement>()
const defaultResultSize = 20
const resultSizeOptions = [defaultResultSize, 50].map(value => ({ value, label: String(value) }))
const resultTotal = ref(0), resultSize = ref(defaultResultSize), resultPage = ref(1)
const search = ref(''), accountPage = ref(1), accountSize = 20, now = ref(Date.now())
const schedulableAccounts = computed(() => accounts.value.filter(account => account.schedulable))
const filteredAccounts = computed(() => {
  const key = search.value.trim().toLocaleLowerCase()
  return !key ? schedulableAccounts.value : schedulableAccounts.value.filter(a => [a.name, a.platform && platformLabel(a.platform), a.platform, a.type].some(value => value?.toLocaleLowerCase().includes(key)) || String(a.id) === key)
})
const visibleAccounts = computed(() => filteredAccounts.value.slice((accountPage.value - 1) * accountSize, accountPage.value * accountSize))
const accountScroll = ref<InstanceType<typeof QualityAccountTable>>()
const accountBackButton = ref<HTMLButtonElement>()
watch(search, () => { accountPage.value = 1; dismissDemotion(false) })
watch(accountPage, () => dismissDemotion(false))
watch([search, accountPage], () => accountScroll.value?.resetScroll(), { flush: 'post' })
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
function focusActiveView() {
  viewControls.value?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus()
}
function switchTab(next: Tab) { if (!savingDemotion.value) { tab.value = next; back() } }
function back() {
  if (savingDemotion.value) return
  const account = selectedAccount.value
  const run = tab.value === 'runs' ? selectedRun.value : null
  if (run) runs.value = runs.value.map(r => r.id === run.id ? run : r)
  selectedRun.value = null; selectedAccount.value = null; resetDemotion(); pageResults(1)
  if (run) void nextTick(() => {
    const target = runList.value?.querySelector<HTMLButtonElement>(`[data-run-id="${run.id}"] button`)
    if (target) target.focus()
    else focusActiveView()
  })
  else if (account) void nextTick(focusActiveView)
}
function openRun(run: QualityRun) {
  selectedRun.value = run; pageResults(1)
  void nextTick(() => runBackButton.value?.focus())
}
function openAccount(a: AccountSummary) {
  if (savingDemotion.value) return
  resetDemotion(); selectedAccount.value = a; pageResults(1)
  void nextTick(() => accountBackButton.value?.focus())
}
function pageRuns(page: number) { runPage.value = page; void reload(true) }
function pageResults(page: number) { if (savingDemotion.value) return; resetDemotion(); clearResults(); resultPage.value = page; void reload(true) }
function changeResultSize(value: string | number | boolean | null) {
  if (savingDemotion.value || typeof value !== 'number' || value === resultSize.value) return
  resultSize.value = value
  pageResults(1)
}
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
      const page = resultPage.value, size = resultSize.value
      const runResult = run ? await api.runResults(props.task.id, run.id, page, size) : null
      const result = runResult ?? (account
        ? await api.history(props.task.id, page, size, account.id)
        : await api.latest(props.task.id, page, size))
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
  finally {
    if (valid()) {
      now.value = Date.now()
      loading.value = false
    }
  }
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
dt { @apply block text-xs text-gray-500 dark:text-dark-300; }
dd { @apply mt-1 break-words font-medium text-gray-900 dark:text-gray-100; }
.task-summary dd { overflow-wrap: anywhere; }
</style>
