<template>
  <BaseDialog :show="true" :title="title" width="wide" @close="close">
    <p v-if="loading" class="py-6 text-sm text-gray-500">{{ l('正在载入账号和模板…', 'Loading accounts and templates…') }}</p>
    <div v-else-if="loadError" class="space-y-3">
      <p role="alert" class="text-sm text-red-600 dark:text-red-400">{{ loadError }}</p>
      <button type="button" class="btn btn-secondary" @click="load">{{ l('重试', 'Retry') }}</button>
    </div>
    <form v-else id="quality-task-form" class="space-y-5" @submit.prevent="save">
      <div class="grid gap-4 sm:grid-cols-2">
        <label><span class="input-label">{{ l('任务名称', 'Task name') }}</span>
          <input v-model.trim="draft.name" required maxlength="160" class="input" />
        </label>
        <div>
          <label for="quality-template" class="input-label">{{ l('测试模板', 'Test template') }}</label>
          <Select id="quality-template" v-model="draft.template_id" :options="templateOptions" :placeholder="l('选择模板', 'Select a template')" :aria-label="l('测试模板', 'Test template')" />
        </div>
      </div>
      <fieldset class="space-y-3">
        <legend class="input-label">{{ l('监测账号', 'Accounts to monitor') }}</legend>
        <p class="input-hint">{{ l('仅列出账户管理中可调度的 OpenAI 登录账号（OAuth / Setup Token）。选择后自动读取共同可用的文本模型。', 'Only schedulable OpenAI sign-in accounts (OAuth / Setup Token) are available. Common text models load automatically after selection.') }}</p>
        <div class="rounded-xl border border-gray-200 dark:border-dark-700">
          <div class="flex flex-wrap items-center gap-2 border-b border-gray-200 p-3 dark:border-dark-700">
            <input v-model="search" class="input min-w-32 flex-1" :placeholder="l('搜索账号名称或 ID', 'Search name or ID')" :aria-label="l('搜索账号', 'Search accounts')" />
            <button type="button" class="btn btn-secondary" :disabled="!eligible.length || allSelected" @click="selectAll">{{ l('全选可调度账号', 'Select all schedulable') }}</button>
            <button type="button" class="btn btn-secondary" :disabled="!selected.size" @click="selected.clear()">{{ l('取消全选', 'Clear selection') }}</button>
            <span class="text-sm text-gray-500 dark:text-dark-300">{{ l(`已选 ${selected.size} 个`, `${selected.size} selected`) }}</span>
          </div>
          <div class="max-h-52 divide-y divide-gray-100 overflow-y-auto dark:divide-dark-700">
            <label v-for="a in visible" :key="a.id" class="flex min-h-10 cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-gray-50 dark:hover:bg-dark-700">
              <input type="checkbox" class="h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500" :checked="selected.has(a.id)" :disabled="!a.eligible && !selected.has(a.id)" @change="toggle(a.id)" />
              <span class="min-w-0 flex-1 truncate" :title="a.name">{{ a.name }}</span>
              <span v-if="!a.eligible" class="badge badge-warning">{{ l('暂不可调度', 'Unavailable') }}</span>
              <span v-else-if="a.demoted_until" class="badge badge-warning">{{ l('已降级', 'Demoted') }}</span>
              <span class="text-xs text-gray-500">#{{ a.id }}</span>
            </label>
            <p v-if="!visible.length" class="p-4 text-sm text-gray-500">{{ l('没有匹配的可调度账号。', 'No matching schedulable accounts.') }}</p>
          </div>
          <div v-if="filtered.length > pageSize" class="flex items-center justify-end gap-3 border-t border-gray-200 p-2 text-sm dark:border-dark-700">
            <button type="button" class="btn btn-secondary btn-sm" :disabled="page === 1" @click="page--">{{ l('上一页', 'Previous') }}</button>
            <span>{{ page }} / {{ pageCount }}</span>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="page === pageCount" @click="page++">{{ l('下一页', 'Next') }}</button>
          </div>
        </div>
      </fieldset>
      <div class="space-y-2">
        <div class="grid gap-4 sm:grid-cols-2">
          <div>
            <label for="quality-model" class="input-label">{{ l('测试模型', 'Test model') }}</label>
            <Select id="quality-model" :model-value="draft.model" :options="modelOptions" :disabled="busy || !modelOptions.length" searchable :placeholder="l('选择共同可用的文本模型', 'Select a common text model')" :aria-label="l('测试模型', 'Test model')" @update:model-value="changeModel" />
          </div>
          <div>
            <label for="quality-effort" class="input-label">{{ l('思考等级', 'Reasoning effort') }}</label>
            <Select id="quality-effort" v-model="draft.reasoning_effort" :options="effortOptions" :disabled="busy || !draft.model" :placeholder="l('默认（不指定）', 'Default (unspecified)')" :aria-label="l('思考等级', 'Reasoning effort')" />
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-500 dark:text-dark-300" aria-live="polite">
          <span v-if="busy">{{ l(`正在获取模型：${modelDone}/${modelTotal} 个账号`, `Fetching models: ${modelDone}/${modelTotal} accounts`) }}</span>
          <template v-else>
            <span v-if="failedCount" class="text-red-600 dark:text-red-400">{{ l(`${failedCount} 个账号的模型读取失败。`, `Model discovery failed for ${failedCount} account(s).`) }}</span>
            <span v-else-if="selected.size && !common.length">{{ l('没有共同的可用文本模型。', 'No common text models available.') }}</span>
            <span v-if="fallbackCount" class="text-amber-700 dark:text-amber-300">{{ l(`${fallbackCount} 个账号使用配置或内置目录，上游可用性以实际监测为准。`, `${fallbackCount} account(s) use a local catalog; upstream availability may differ.`) }}</span>
            <button v-if="selected.size" type="button" class="font-medium text-primary-600 hover:underline dark:text-primary-400" @click="retry">{{ l('重新获取模型', 'Refresh models') }}</button>
          </template>
        </div>
      </div>
      <div class="grid gap-4 border-t border-gray-200 pt-4 dark:border-dark-700 sm:grid-cols-2">
        <div>
          <label for="quality-period" class="input-label">{{ l('监测周期', 'Schedule') }}</label>
          <Select id="quality-period" :model-value="draft.period" :options="periodOptions" :aria-label="l('监测周期', 'Schedule')" @update:model-value="changePeriod" />
        </div>
        <label v-if="draft.period !== 'daily'"><span class="input-label">{{ draft.period === 'hourly' ? l('间隔小时数', 'Hours between runs') : l('间隔分钟数', 'Minutes between runs') }}</span>
          <input v-model.number="draft.every" class="input" type="number" min="1" :max="draft.period === 'hourly' ? 24 : 60" required />
        </label>
        <label v-else><span class="input-label">{{ l('每日执行时间', 'Daily start time') }}</span>
          <input v-model="draft.daily_at" class="input" type="time" required />
        </label>
        <label v-if="draft.period === 'daily'"><span class="input-label">{{ l('时区（IANA）', 'Time zone (IANA)') }}</span>
          <input v-model.trim="draft.zone" class="input" placeholder="Asia/Hong_Kong" maxlength="128" required />
        </label>
        <label><span class="input-label">{{ l('每账号保留的历史条数', 'Retained results per account') }}</span>
          <input v-model.number="draft.keep_count" class="input" type="number" min="1" max="100" required />
        </label>
        <label class="flex items-center gap-2 pt-1 text-sm">
          <input v-model="draft.enabled" type="checkbox" class="h-4 w-4 rounded border-gray-300 text-primary-600 focus:ring-primary-500" />
          {{ l('启用定时监测', 'Enable scheduled monitoring') }}
        </label>
      </div>
      <p class="input-hint">{{ l('启用后将发送真实模型请求，可能消耗额度；上一轮未结束时不重复排队。调小保留条数会清理超额历史。', 'Scheduled runs send real requests that may use quota. A task never queues another run until the previous one ends. Reducing retention deletes older results.') }}</p>
      <p v-if="message" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ message }}</p>
    </form>
    <template #footer>
      <div class="flex justify-end gap-3">
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="close">{{ l('取消', 'Cancel') }}</button>
        <button type="submit" form="quality-task-form" class="btn btn-primary" :disabled="loading || !!loadError || !canSave || saving">{{ saving ? l('保存中…', 'Saving…') : l('保存任务', 'Save task') }}</button>
      </div>
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { accountQuality as api, type QualityAccount, type QualityCatalog, type QualityModel, type QualityPeriod, type QualityTask, type QualityTaskInput, type QualityTemplate } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import Select from '@/components/common/Select.vue'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ task?: QualityTask }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const { l, error, effort } = useQualityUI()
const title = computed(() => props.task ? l('编辑监控任务', 'Edit monitoring task') : l('添加监控任务', 'Add monitoring task'))
const draft = reactive<QualityTaskInput>({
  revision: props.task?.revision ?? 0, name: props.task?.name ?? '', template_id: props.task?.template_id ?? '',
  model: props.task?.model ?? '', reasoning_effort: props.task?.reasoning_effort ?? '',
  enabled: props.task?.enabled ?? false, period: props.task?.period ?? 'daily', every: props.task?.every ?? 1,
  daily_at: props.task?.daily_at || '03:00', zone: props.task?.zone || 'Asia/Hong_Kong',
  keep_count: props.task?.keep_count ?? 10, account_ids: [],
})
const templates = shallowRef<QualityTemplate[]>([])
const accounts = shallowRef<QualityAccount[]>([])
const selected = reactive(new Set<number>())
let initial = new Set<number>()
const search = ref(''), page = ref(1), loading = ref(true), saving = ref(false), loadError = ref(''), message = ref('')
const pageSize = 25
const eligible = computed(() => accounts.value.filter(a => a.eligible))
const eligibleIDs = computed(() => new Set(eligible.value.map(a => a.id)))
const allSelected = computed(() => eligible.value.every(a => selected.has(a.id)))
const filtered = computed(() => {
  const key = search.value.trim().toLocaleLowerCase()
  return !key ? accounts.value : accounts.value.filter(a => a.name.toLocaleLowerCase().includes(key) || String(a.id) === key)
})
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const visible = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize))
watch(search, () => { page.value = 1 })
function toggle(id: number) { if (selected.has(id)) selected.delete(id); else selected.add(id) }
function selectAll() { for (const a of eligible.value) selected.add(a.id) }

const cache = new Map<number, QualityCatalog>()
const failures = new Set<number>()
const inFlight = new Map<number, AbortController>()
const modelDone = ref(0), modelTotal = ref(0)
const busy = ref(false), failedCount = ref(0), fallbackCount = ref(0)
const common = shallowRef<QualityModel[]>([])
let queue: number[] = [], cursor = 0, timer: ReturnType<typeof setTimeout> | undefined, alive = true
function summarize() {
  const ids = [...selected].filter(id => eligibleIDs.value.has(id))
  failedCount.value = ids.filter(id => failures.has(id)).length
  fallbackCount.value = ids.filter(id => cache.get(id)?.fallback).length
  if (!ids.length || failedCount.value) { common.value = []; return }
  const first = cache.get(ids[0])?.models ?? []
  const shared = new Map(first.map(m => [m.id, { ...m }]))
  for (let i = 1; i < ids.length && shared.size; i++) {
    const models = new Map(cache.get(ids[i])?.models.map(m => [m.id, m.reasoning_efforts]))
    for (const [id, m] of shared) {
      const matching = models.get(id)
      if (!matching) shared.delete(id)
      else m.reasoning_efforts = m.reasoning_efforts.filter(v => matching.includes(v))
    }
  }
  common.value = [...shared.values()]
}
function pump() {
  if (!alive || timer !== undefined) return
  while (inFlight.size < 4 && cursor < queue.length) {
    const id = queue[cursor++]
    const controller = new AbortController()
    inFlight.set(id, controller)
    void api.models(id, controller.signal).then(result => {
      if (!controller.signal.aborted) cache.set(id, result)
    }).catch(() => {
      if (!controller.signal.aborted) failures.add(id)
    }).finally(() => {
      inFlight.delete(id)
      if (!controller.signal.aborted) modelDone.value++
      // An account can be selected again while its previous request is being cancelled.
      if (alive && controller.signal.aborted && selected.has(id) && eligibleIDs.value.has(id)) queue.push(id)
      pump()
    })
  }
  busy.value = cursor < queue.length || inFlight.size > 0
  if (!busy.value) summarize()
}
function refreshModels() {
  clearTimeout(timer)
  common.value = []
  failedCount.value = fallbackCount.value = 0
  for (const [id, c] of inFlight) if (!selected.has(id)) c.abort()
  const ids = [...selected].filter(id => eligibleIDs.value.has(id))
  modelTotal.value = ids.length
  modelDone.value = ids.filter(id => cache.has(id) || failures.has(id)).length
  queue = ids.filter(id => !cache.has(id) && !failures.has(id) && !inFlight.has(id))
  cursor = 0
  busy.value = queue.length > 0 || inFlight.size > 0
  timer = setTimeout(() => { timer = undefined; pump() }, 180)
}
function retry() { cache.clear(); failures.clear(); refreshModels() }
watch(() => [...selected], refreshModels)

const templateOptions = computed(() => templates.value.map(t => ({ value: t.id, label: t.name })))
const periodOptions = computed(() => [
  { value: 'daily', label: l('每天', 'Daily') }, { value: 'hourly', label: l('按小时', 'Hourly') },
  { value: 'minutely', label: l('按分钟', 'Minutely') },
])
const modelOptions = computed(() => {
  const list = common.value.map(m => ({ value: m.id, label: m.id === m.display_name ? m.id : `${m.display_name} · ${m.id}` }))
  if (draft.model && !list.some(m => m.value === draft.model)) list.unshift({ value: draft.model, label: `${draft.model} · ${l('当前配置', 'Current configuration')}` })
  return list
})
const validEfforts = computed(() => common.value.find(m => m.id === draft.model)?.reasoning_efforts ?? [])
const effortOptions = computed(() => {
  const levels = [...validEfforts.value]
  if (draft.reasoning_effort && !levels.includes(draft.reasoning_effort)) levels.push(draft.reasoning_effort)
  return [{ value: '', label: l('默认（不指定）', 'Default (unspecified)') }, ...levels.map(value => ({ value, label: effort(value) }))]
})
const unchangedSelection = computed(() => selected.size === initial.size && [...selected].every(id => initial.has(id)))
const canSave = computed(() => {
  if (!draft.name || !draft.template_id || !draft.model || !selected.size) return false
  if (common.value.some(m => m.id === draft.model) && (!draft.reasoning_effort || validEfforts.value.includes(draft.reasoning_effort))) return true
  const old = props.task
  return !!old && !old.follow_eligible && unchangedSelection.value && old.model === draft.model && old.reasoning_effort === draft.reasoning_effort
})
function changeModel(value: string | number | boolean | null) {
  if (typeof value === 'string' && value !== draft.model) { draft.model = value; draft.reasoning_effort = '' }
}
function changePeriod(value: string | number | boolean | null) {
  if (value === 'daily' || value === 'hourly' || value === 'minutely') { draft.period = value as QualityPeriod; draft.every = 1 }
}
async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const [all, ts, existing] = await Promise.all([
      api.accounts(), api.templates(), props.task && !props.task.follow_eligible ? api.taskAccounts(props.task.id) : Promise.resolve([]),
    ])
    if (!alive) return
    templates.value = ts
    if (!draft.template_id) draft.template_id = ts.find(t => t.id === 'pelican')?.id ?? ts[0]?.id ?? ''
    const ids = new Set(all.map(a => a.id))
    accounts.value = [...all, ...existing.filter(a => !ids.has(a.id)).map(a => ({ ...a, eligible: false }))]
    initial = new Set((props.task?.follow_eligible ? all : existing).map(a => a.id))
    for (const id of initial) selected.add(id)
  } catch (e) { if (alive) loadError.value = error(e) }
  finally { loading.value = false }
}
async function save() {
  if (!canSave.value || saving.value) return
  saving.value = true
  message.value = ''
  try { await api.saveTask(props.task?.id, { ...draft, account_ids: [...selected] }); emit('saved') }
  catch (e) { message.value = error(e) }
  finally { saving.value = false }
}
function close() { if (!saving.value) emit('close') }
onMounted(load)
onBeforeUnmount(() => { alive = false; clearTimeout(timer); for (const c of inFlight.values()) c.abort() })
</script>
