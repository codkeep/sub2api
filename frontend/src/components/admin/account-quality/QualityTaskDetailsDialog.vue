<template>
  <BaseDialog :show="true" :title="task.name" width="extra-wide" @close="close">
    <div class="space-y-4">
      <dl class="grid gap-x-4 gap-y-3 rounded-xl border border-gray-200 p-4 text-sm dark:border-dark-700 sm:grid-cols-2 lg:grid-cols-3">
        <div><dt>{{ l('测试模型 / 思考等级', 'Model / reasoning effort') }}</dt><dd>{{ task.model }} · {{ effort(task.reasoning_effort) }}</dd></div>
        <div><dt>{{ l('测试模板', 'Test template') }}</dt><dd>{{ task.template_name }}</dd></div>
        <div><dt>{{ l('定时周期', 'Schedule') }}</dt><dd>{{ schedule(task) }}</dd></div>
        <div><dt>{{ l('下次执行', 'Next run') }}</dt><dd>{{ task.enabled ? date(task.next_at) : l('已暂停', 'Paused') }}</dd></div>
        <div><dt>{{ l('历史保留', 'Retention') }}</dt><dd>{{ l(`每账号 ${task.keep_count} 条`, `${task.keep_count} per account`) }}</dd></div>
        <div><dt>{{ l('账号范围', 'Account scope') }}</dt><dd>{{ task.follow_eligible ? l('旧任务：跟随全部可调度账号', 'Legacy task: all schedulable accounts') : l(`${task.account_count} 个已选账号`, `${task.account_count} selected accounts`) }}</dd></div>
      </dl>
      <div class="flex flex-wrap items-center gap-2">
        <div class="tabs inline-flex flex-wrap">
          <button type="button" class="tab" :class="tab === 'runs' && 'tab-active'" @click="switchTab('runs')">{{ l('监测记录', 'Monitoring runs') }}</button>
          <button type="button" class="tab" :class="tab === 'accounts' && 'tab-active'" @click="switchTab('accounts')">{{ l('监测账号', 'Monitored accounts') }}</button>
        </div>
        <button type="button" class="btn btn-secondary btn-sm ml-auto" :disabled="loading || savingDemotion" @click="reload(true)">{{ l('刷新', 'Refresh') }}</button>
      </div>
      <p v-if="message" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ message }}</p>

      <section v-if="tab === 'runs' && !selectedRun && !selectedAccount">
        <div class="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-dark-700 dark:border-dark-700">
          <button v-for="r in runs" :key="r.id" type="button" class="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-3 text-left text-sm hover:bg-gray-50 dark:hover:bg-dark-700" @click="openRun(r)">
            <span class="min-w-0"><strong>{{ date(r.started_at || r.queued_at) }}</strong><span class="muted break-words">{{ r.template }} · {{ r.model }} · {{ effort(r.reasoning_effort) }}</span></span>
            <span class="text-right"><strong>{{ runStatus(r) }}</strong><span class="muted">{{ r.source === 'manual' ? l('手动', 'Manual') : l('定时', 'Scheduled') }} · {{ l('耗时', 'Duration') }} {{ duration(r.started_at, r.finished_at) }}</span></span>
          </button>
          <p v-if="!runs.length" class="px-3 py-5 text-sm text-gray-500">{{ loading ? l('正在读取…', 'Loading…') : l('暂无监测记录。', 'No runs yet.') }}</p>
        </div>
        <Pagination v-if="runTotal > runSize" :page="runPage" :total="runTotal" :page-size="runSize" :show-page-size-selector="false" @update:page="pageRuns" />
      </section>

      <section v-else-if="tab === 'accounts' && !selectedAccount" class="space-y-3">
        <input v-model="search" class="input" :placeholder="l('搜索账号名称或 ID', 'Search name or ID')" :aria-label="l('搜索监测账号', 'Search monitored accounts')" />
        <div v-if="demotion" class="rounded-lg border border-amber-200 p-3 dark:border-amber-900">
          <form class="flex flex-wrap items-end gap-2" @submit.prevent="changeDemotion(minutes)">
            <label class="flex-1"><span class="input-label">{{ l(`调整 ${demotion.name} 的降级时长（分钟）`, `Demotion duration for ${demotion.name} (minutes)`) }}</span>
              <input v-model.number="minutes" class="input" type="number" min="1" max="43200" required />
            </label>
            <button type="submit" class="btn btn-primary" :disabled="savingDemotion">{{ l('保存降级', 'Save demotion') }}</button>
            <button v-if="isDemoted(demotion)" type="button" class="btn btn-secondary" :disabled="savingDemotion" @click="changeDemotion(0)">{{ l('立即恢复', 'Restore now') }}</button>
            <button type="button" class="btn btn-secondary" :disabled="savingDemotion" @click="demotion = null">{{ l('取消', 'Cancel') }}</button>
          </form>
        </div>
        <div class="divide-y divide-gray-100 rounded-lg border border-gray-200 dark:divide-dark-700 dark:border-dark-700">
          <div v-for="a in visibleAccounts" :key="a.id" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
            <span class="min-w-0 grow break-all"><strong>{{ a.name }}</strong><span class="muted">#{{ a.id }} · {{ a.eligible ? l('可调度', 'Schedulable') : l('不可调度', 'Unavailable') }}</span></span>
            <span v-if="isDemoted(a)" class="badge badge-warning" :title="date(a.demoted_until)">{{ l('已降级', 'Demoted') }} · {{ date(a.demoted_until) }}</span>
            <span v-else-if="a.available" class="badge badge-success">{{ l('优先级正常', 'Normal priority') }}</span>
            <button type="button" class="btn btn-secondary btn-sm" @click="openAccount(a)">{{ l('监测历史', 'History') }}</button>
            <button v-if="a.available" type="button" class="btn btn-secondary btn-sm" :disabled="savingDemotion" @click="demotion = a; minutes = 60">{{ isDemoted(a) ? l('调整降级', 'Adjust demotion') : l('临时降级', 'Demote') }}</button>
          </div>
          <p v-if="!visibleAccounts.length" class="px-3 py-5 text-sm text-gray-500">{{ loading ? l('正在读取…', 'Loading…') : l('没有匹配的账号。', 'No matching accounts.') }}</p>
        </div>
        <Pagination v-if="filteredAccounts.length > accountSize" :page="accountPage" :total="filteredAccounts.length" :page-size="accountSize" :show-page-size-selector="false" @update:page="accountPage = $event" />
      </section>

      <section v-else class="space-y-3">
        <div class="flex flex-wrap items-center gap-3 text-sm">
          <button type="button" class="btn btn-secondary btn-sm" @click="back">{{ selectedRun ? l('返回监测记录', 'Back to runs') : l('返回账号列表', 'Back to accounts') }}</button>
          <strong v-if="selectedRun">{{ date(selectedRun.started_at || selectedRun.queued_at) }} · {{ runStatus(selectedRun) }}</strong>
          <strong v-else>{{ selectedAccount?.name }} · {{ l('监测历史', 'History') }}</strong>
        </div>
        <p v-if="selectedRun && resultTotal < selectedRun.total_count && !loading" class="input-hint">{{ l('部分账号结果已按历史保留设置清理；本轮统计仍包含这些结果。', 'Some per-account results have expired. Run totals still include them.') }}</p>
        <div class="grid gap-4 lg:grid-cols-[minmax(12rem,15rem)_minmax(0,1fr)]">
          <div>
            <div class="max-h-56 space-y-1 overflow-y-auto lg:max-h-[55vh]">
              <button v-for="r in records" :key="r.id" type="button" class="block w-full rounded-lg border border-gray-200 p-2.5 text-left text-sm hover:bg-gray-50 dark:border-dark-700 dark:hover:bg-dark-700" :class="chosen === r.id && 'bg-primary-50 dark:bg-primary-900/20'" @click="choose(r.id)">
                <strong class="break-words">{{ selectedRun ? r.account_name : r.template }}</strong>
                <span class="muted">{{ date(r.started_at || r.queued_at) }}</span>
                <span class="muted">{{ status(r.status) }} · {{ duration(r.started_at, r.finished_at) }}</span>
              </button>
              <p v-if="!records.length" class="px-3 py-4 text-sm text-gray-500">{{ loading ? l('正在读取…', 'Loading…') : l('暂无可查看的账号结果。', 'No retained account results.') }}</p>
            </div>
            <div v-if="selectedRun && resultTotal > resultSize" class="mt-2 flex items-center justify-between gap-2 text-xs">
              <button type="button" class="btn btn-secondary btn-sm" :disabled="resultPage === 1" @click="pageResults(resultPage - 1)">{{ l('上一页', 'Previous') }}</button>
              <span>{{ resultPage }} / {{ Math.ceil(resultTotal / resultSize) }}</span>
              <button type="button" class="btn btn-secondary btn-sm" :disabled="resultPage * resultSize >= resultTotal" @click="pageResults(resultPage + 1)">{{ l('下一页', 'Next') }}</button>
            </div>
          </div>
          <QualityResultDetail v-if="detail" :key="detail.id" :detail="detail" />
          <p v-else-if="detailLoading" class="text-sm text-gray-500">{{ l('正在读取结果…', 'Loading result…') }}</p>
        </div>
      </section>
    </div>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { accountQuality as api, type QualityAccount, type QualityResult, type QualityRun, type QualityTask } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import Pagination from '@/components/common/Pagination.vue'
import { useAppStore } from '@/stores/app'
import QualityResultDetail from './QualityResultDetail.vue'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ task: QualityTask; initialTab?: 'runs' | 'accounts'; initialRun?: QualityRun }>()
const emit = defineEmits<{ close: [] }>()
const { l, date, effort, schedule, duration, runStatus, status, error } = useQualityUI()
const app = useAppStore()
const tab = ref<'runs' | 'accounts'>(props.initialTab ?? 'runs')
const runs = shallowRef<QualityRun[]>([]), accounts = shallowRef<QualityAccount[]>([])
const runTotal = ref(0), runSize = ref(20), runPage = ref(1)
const resultTotal = ref(0), resultSize = ref(20), resultPage = ref(1)
const search = ref(''), accountPage = ref(1), accountSize = 20, now = ref(Date.now())
const filteredAccounts = computed(() => {
  const key = search.value.trim().toLocaleLowerCase()
  return !key ? accounts.value : accounts.value.filter(a => a.name.toLocaleLowerCase().includes(key) || String(a.id) === key)
})
const visibleAccounts = computed(() => filteredAccounts.value.slice((accountPage.value - 1) * accountSize, accountPage.value * accountSize))
watch(search, () => { accountPage.value = 1 })
const selectedRun = shallowRef<QualityRun | null>(props.initialRun ?? null), selectedAccount = shallowRef<QualityAccount | null>(null)
const records = shallowRef<QualityResult[]>([]), detail = shallowRef<QualityResult | null>(null)
const chosen = ref(0), loading = ref(false), detailLoading = ref(false), message = ref('')
const demotion = shallowRef<QualityAccount | null>(null), minutes = ref(60), savingDemotion = ref(false)
let generation = 0, resultGeneration = 0, alive = true, lastAccountsLoad = 0
let timer: ReturnType<typeof setInterval>
function isDemoted(a: QualityAccount) { return !!a.demoted_until && Date.parse(a.demoted_until) > now.value }
function clearResult() {
  ++resultGeneration
  chosen.value = 0; detail.value = null; detailLoading.value = false; records.value = []; resultTotal.value = 0
}
function switchTab(next: typeof tab.value) { tab.value = next; back() }
function back() { selectedRun.value = null; selectedAccount.value = null; demotion.value = null; clearResult(); void reload(true) }
function openRun(run: QualityRun) { clearResult(); selectedRun.value = run; resultPage.value = 1; void reload(true) }
function openAccount(a: QualityAccount) { clearResult(); selectedAccount.value = a; void reload(true) }
function pageRuns(page: number) { runPage.value = page; void reload(true) }
function pageResults(page: number) { clearResult(); resultPage.value = page; void reload(true) }
async function choose(id: number, preserve = false) {
  if (chosen.value === id && detailLoading.value) return
  const token = ++resultGeneration
  chosen.value = id
  if (!preserve) detail.value = null
  detailLoading.value = true
  message.value = ''
  try {
    const result = await api.result(props.task.id, id)
    if (alive && token === resultGeneration) detail.value = result
  } catch (e) { if (alive && token === resultGeneration) message.value = error(e) }
  finally { if (token === resultGeneration) detailLoading.value = false }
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
    if (run || account) {
      const result = run ? await api.runResults(props.task.id, run.id, resultPage.value) : null
      const summaries = result?.items ?? (account ? await api.history(props.task.id, account.id) : [])
      if (!valid()) return
      if (result) {
        resultTotal.value = result.total; resultSize.value = result.page_size
        selectedRun.value = result.run
        const last = Math.max(1, Math.ceil(result.total / result.page_size))
        if (resultPage.value > last) { pageResults(last); return }
      }
      records.value = summaries
      const next = summaries.find(r => r.id === chosen.value) ?? summaries[0]
      if (next && (force || chosen.value !== next.id || detail.value?.status !== next.status)) void choose(next.id, detail.value?.id === next.id)
      else if (!next) { ++resultGeneration; detail.value = null; detailLoading.value = false; chosen.value = 0 }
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
async function changeDemotion(value: number) {
  if (!demotion.value || savingDemotion.value) return
  savingDemotion.value = true
  try {
    await api.demote(demotion.value.id, value)
    demotion.value = null
    app.showSuccess(value ? l('已设置临时降级', 'Temporary demotion applied') : l('已恢复基础优先级', 'Priority restored'))
    await reload(true)
  } catch (e) { message.value = error(e) }
  finally { savingDemotion.value = false }
}
function close() { if (!savingDemotion.value) emit('close') }
onMounted(() => {
  void reload()
  timer = setInterval(() => {
    if (document.hidden) return
    now.value = Date.now()
    if (!savingDemotion.value && (tab.value === 'runs' || selectedAccount.value || Date.now() - lastAccountsLoad > 60000)) void reload()
  }, 15000)
})
onBeforeUnmount(() => { alive = false; clearInterval(timer) })
</script>

<style scoped>
dt, .muted { @apply block text-xs text-gray-500 dark:text-dark-300; }
dd { @apply mt-1 break-words font-medium text-gray-900 dark:text-gray-100; }
</style>
