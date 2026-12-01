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
      <fieldset class="space-y-2">
        <legend class="input-label">{{ l('调用 API 密钥', 'API key for requests') }}</legend>
        <div class="grid gap-2 sm:grid-cols-2">
          <input v-model.trim="keySearch" type="search" maxlength="160" class="input" :placeholder="l('搜索密钥名、分组或密钥 ID', 'Search key name, group, or key ID')" :aria-label="l('搜索密钥', 'Search API keys')" />
          <Select id="quality-api-key" :model-value="chosenKey?.id" :options="keyOptions" :searchable="false" :loading="keysLoading" :disabled="saving || (!keyOptions.length && !keysLoading)" :placeholder="l('选择已分组的有效密钥', 'Select an active key with a group')" :aria-label="l('调用 API 密钥', 'API key for requests')" @update:model-value="changeKey" />
        </div>
        <Pagination v-if="keyTotal > keySize" :page="keyPage" :total="keyTotal" :page-size="keySize" :show-page-size-selector="false" @update:page="setKeyPage" />
        <p v-if="keyError" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ keyError }} <button type="button" class="underline" @click="loadKeys">{{ l('重新读取', 'Reload') }}</button></p>
        <p v-else-if="!keysLoading && !keys.length && !chosenKey" class="input-hint">{{ l('没有匹配的有效密钥。请先创建密钥并关联分组。', 'No matching active keys. Create an API key and assign a group first.') }}</p>
        <p v-if="task && !task.api_key_valid && !chosenKey" class="text-sm text-amber-700 dark:text-amber-300">{{ l('此任务需要重新绑定密钥并确认监测账号，原有历史不会丢失。', 'Bind a valid key and confirm the monitored accounts. Existing history is kept.') }}</p>
        <p class="input-hint">{{ l('监测通过所选密钥真实调用，使用该密钥归属用户及分组的额度和计费规则。如启用了 IP 白名单，须允许 127.0.0.1。', 'Requests use this key, its owner’s quota, and the group’s billing rules. If an IP allowlist is configured, allow 127.0.0.1.') }}</p>
      </fieldset>
      <fieldset class="space-y-3">
        <legend class="input-label">{{ l('监测账号', 'Accounts to monitor') }}</legend>
        <p v-if="!chosenKey" class="input-hint">{{ l('先选择 API 密钥，再勾选其分组中的账号。', 'Choose an API key to see the accounts in its group.') }}</p>
        <template v-else>
          <p class="input-hint">{{ l('所属分组', 'Group') }}：<strong>{{ chosenKey.group_name }} · #{{ chosenKey.group_id }}</strong></p>
          <p v-if="accountsLoading" class="input-hint" aria-live="polite">{{ l('正在读取分组账号…', 'Loading accounts in this group…') }}</p>
          <p v-else-if="accountError" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ accountError }} <button type="button" class="underline" @click="loadTargetAccounts(chosenKey)">{{ l('重新读取', 'Reload') }}</button></p>
          <div v-else class="rounded-xl border border-gray-200 dark:border-dark-700">
            <div class="flex flex-wrap items-center gap-2 border-b border-gray-200 p-3 dark:border-dark-700">
              <input v-model="search" class="input min-w-32 flex-1" :placeholder="l('搜索名称、平台、类型或 ID', 'Search name, platform, type or ID')" :aria-label="l('搜索账号', 'Search accounts')" />
              <button type="button" class="btn btn-secondary" :disabled="!eligible.length || allSelected" @click="selectAll">{{ l('全选可调度账号', 'Select all schedulable') }}</button>
              <button type="button" class="btn btn-secondary" :disabled="!selected.size" @click="selected.clear()">{{ l('取消全选', 'Clear selection') }}</button>
              <span class="text-sm text-gray-500 dark:text-dark-300">{{ l(`已选 ${selected.size} 个`, `${selected.size} selected`) }}</span>
            </div>
            <div class="max-h-52 overflow-auto">
              <table class="w-full min-w-[31rem] text-left text-sm">
                <thead class="sticky top-0 bg-gray-50 text-xs text-gray-600 dark:bg-dark-800 dark:text-dark-200">
                  <tr><th scope="col" class="px-3 py-2">{{ l('监测账号', 'Accounts to monitor') }}</th><th scope="col" class="px-2 py-2">{{ l('平台 / 类型', 'Platform / type') }}</th><th scope="col" class="px-2 py-2">{{ l('状态', 'Status') }}</th><th scope="col" class="px-2 py-2">{{ l('容量', 'Capacity') }}</th></tr>
                </thead>
                <tbody class="divide-y divide-gray-100 dark:divide-dark-700">
                  <tr v-for="a in visible" :key="a.id" class="hover:bg-gray-50 dark:hover:bg-dark-700">
                    <td class="px-3 py-2">
                      <label class="flex cursor-pointer items-center gap-2">
                        <input type="checkbox" class="h-4 w-4 shrink-0 rounded border-gray-300 text-primary-600 focus:ring-primary-500" :checked="selected.has(a.id)" :disabled="!a.eligible && !selected.has(a.id)" @change="toggle(a.id)" />
                        <span class="max-w-60 truncate" :title="a.name">{{ a.name }}</span>
                        <span class="text-xs text-gray-500">#{{ a.id }}</span>
                      </label>
                    </td>
                    <QualityAccountMetaCells :account="a" :current="capacity[a.id]" :now="now" />
                  </tr>
                </tbody>
              </table>
              <p v-if="!visible.length" class="p-4 text-sm text-gray-500">{{ l('没有匹配的可调度账号。', 'No matching schedulable accounts.') }}</p>
            </div>
            <div v-if="filtered.length > pageSize" class="flex items-center justify-end gap-3 border-t border-gray-200 p-2 text-sm dark:border-dark-700">
              <button type="button" class="btn btn-secondary btn-sm" :disabled="page === 1" @click="page--">{{ l('上一页', 'Previous') }}</button>
              <span>{{ page }} / {{ pageCount }}</span>
              <button type="button" class="btn btn-secondary btn-sm" :disabled="page === pageCount" @click="page++">{{ l('下一页', 'Next') }}</button>
            </div>
          </div>
        </template>
      </fieldset>
      <div class="space-y-3">
        <div>
          <label for="quality-model-source" class="input-label">{{ l('模型来源账号', 'Model source account') }}</label>
          <div class="flex items-center gap-2">
            <div class="min-w-0 flex-1">
              <Select id="quality-model-source" :model-value="sourceID" :options="sourceOptions" searchable :option-limit="100" :overflow-text="l('仅显示前 100 个匹配账号，请缩小搜索范围。', 'Showing the first 100 matches. Refine your search to find other accounts.')" :placeholder="l('选择用于获取模型的账号', 'Choose an account to fetch models from')" :aria-label="l('模型来源账号', 'Model source account')" @update:model-value="changeSource" />
            </div>
            <button type="button" class="btn btn-secondary shrink-0" :disabled="!sourceID || busy" @click="fetchModels">{{ busy ? l('获取中…', 'Fetching…') : l('获取模型', 'Fetch models') }}</button>
          </div>
          <p class="input-hint">{{ l('可选择状态正常但未开启调度的账号。来源只用于读取模型目录，无须加入监测；各监测账号仍使用自己的模型映射。', 'Active accounts can supply the catalog even if scheduling is off. The source need not be monitored; each target uses its own model mapping.') }}</p>
        </div>
        <div class="grid gap-4 sm:grid-cols-2">
          <div>
            <label for="quality-model" class="input-label">{{ l('测试模型', 'Test model') }}</label>
            <Select id="quality-model" :model-value="draft.model" :options="modelOptions" :disabled="!modelOptions.length" searchable :placeholder="l('获取后选择测试模型', 'Fetch models, then select one')" :aria-label="l('测试模型', 'Test model')" @update:model-value="changeModel" />
          </div>
          <div>
            <label for="quality-effort" class="input-label">{{ l('思考等级', 'Reasoning effort') }}</label>
            <Select id="quality-effort" v-model="draft.reasoning_effort" :options="effortOptions" :disabled="!draft.model" :placeholder="l('默认（不指定）', 'Default (unspecified)')" :aria-label="l('思考等级', 'Reasoning effort')" />
          </div>
        </div>
        <div class="space-y-1 text-sm" aria-live="polite">
          <p v-if="modelError" class="text-red-600 dark:text-red-400">{{ modelError }}</p>
          <p v-if="catalog?.fallback" class="text-amber-700 dark:text-amber-300">{{ l('该账号的上游模型目录未能读取，已改用账号配置或内置目录。', 'The upstream catalog was unavailable. Account configuration or built-in models are shown instead.') }}</p>
          <p v-if="catalog && !catalog.models.length" class="text-gray-500 dark:text-dark-300">{{ l('该目录没有可用于质量监测的模型。', 'No supported quality-monitoring models in this catalog.') }}</p>
          <p v-if="selectedHasTypeSafe" class="input-hint">{{ l('TypeSafe 账号只返回结构化评估结果，不生成 SVG。', 'TypeSafe accounts return structured assessments, not SVG.') }}</p>
          <p v-if="draft.reasoning_effort" class="input-hint">{{ l('不支持所选思考等级的账号会跳过，不会改用默认等级。', 'Accounts that do not support the chosen reasoning effort are skipped.') }}</p>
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
import { accountQuality as api, type QualityAccount, type QualityAPIKey, type QualityCatalog, type QualityModel, type QualityPeriod, type QualityTask, type QualityTaskInput, type QualityTemplate } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import Select from '@/components/common/Select.vue'
import Pagination from '@/components/common/Pagination.vue'
import { platformLabel } from '@/utils/platformColors'
import QualityAccountMetaCells from './QualityAccountMetaCells.vue'
import { useQualityCapacity } from './useQualityCapacity'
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
  keep_count: props.task?.keep_count ?? 10, api_key_id: 0, api_group_id: 0, account_ids: [],
})
const templates = shallowRef<QualityTemplate[]>([])
const accounts = shallowRef<QualityAccount[]>([])
const modelSources = shallowRef<QualityAccount[]>([])
const selected = reactive(new Set<number>())
const search = ref(''), page = ref(1), loading = ref(true), saving = ref(false), loadError = ref(''), message = ref('')
const pageSize = 25
const eligible = computed(() => accounts.value.filter(a => a.eligible))
const allSelected = computed(() => eligible.value.every(a => selected.has(a.id)))
const filtered = computed(() => {
  const key = search.value.trim().toLocaleLowerCase()
  return !key ? accounts.value : accounts.value.filter(a => [a.name, a.platform && platformLabel(a.platform), a.platform, a.type].some(value => value?.toLocaleLowerCase().includes(key)) || String(a.id) === key)
})
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const visible = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize))
const capacity = useQualityCapacity(() => visible.value)
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | undefined
watch(search, () => { page.value = 1 })
function toggle(id: number) { if (selected.has(id)) selected.delete(id); else selected.add(id) }
function selectAll() { for (const a of eligible.value) selected.add(a.id) }

const sourceID = ref<number | null>(null)
const sourceOptions = computed(() => modelSources.value.map(a => ({
  value: a.id,
  label: `${a.name} · ${a.platform ? platformLabel(a.platform) : '—'} / ${a.type || '—'} · #${a.id}${a.eligible ? '' : ` · ${l('不可调度', 'Not schedulable')}`}`,
})))
const selectedHasTypeSafe = computed(() => accounts.value.some(a => a.platform === 'typesafe' && selected.has(a.id)))
const catalog = shallowRef<QualityCatalog | null>(null)
const draftSelection = shallowRef<QualityModel>()
const busy = ref(false), modelError = ref('')
let modelRequest: AbortController | undefined, alive = true
const chosenKey = shallowRef<QualityAPIKey>()
const keys = shallowRef<QualityAPIKey[]>([])
const keySearch = ref(''), keyPage = ref(1), keyTotal = ref(0), keySize = ref(20)
const keysLoading = ref(false), keyError = ref(''), accountsLoading = ref(false), accountError = ref('')
let keyRequest: AbortController | undefined, accountRequest: AbortController | undefined
let keyTimer: ReturnType<typeof setTimeout> | undefined
const keyOptions = computed(() => {
  const current = chosenKey.value
  const list = current && !keys.value.some(k => k.id === current.id) ? [current, ...keys.value] : keys.value
  return list.map(k => ({ value: k.id, label: `${k.name} · ${k.group_name} · #${k.id}` }))
})
async function loadKeys() {
  clearTimeout(keyTimer)
  keyRequest?.abort()
  const controller = new AbortController()
  keyRequest = controller
  keysLoading.value = true; keyError.value = ''
  try {
    const result = await api.keys(keyPage.value, keySearch.value, controller.signal)
    if (controller.signal.aborted) return
    const last = Math.max(1, Math.ceil(result.total / result.page_size))
    if (keyPage.value > last) { setKeyPage(last); return }
    keys.value = result.items; keyTotal.value = result.total; keySize.value = result.page_size
  } catch (e) { if (!controller.signal.aborted) keyError.value = error(e) }
  finally { if (keyRequest === controller) { keyRequest = undefined; keysLoading.value = false } }
}
function setKeyPage(p: number) { keyPage.value = p; void loadKeys() }
watch(keySearch, () => {
  clearTimeout(keyTimer); keyRequest?.abort(); keyPage.value = 1; keyTotal.value = 0
  keys.value = []; keysLoading.value = true
  keyTimer = setTimeout(loadKeys, 250)
})
async function loadTargetAccounts(key: QualityAPIKey) {
  accountRequest?.abort()
  const controller = new AbortController()
  accountRequest = controller
  accountsLoading.value = true; accountError.value = ''; accounts.value = []; selected.clear(); page.value = 1
  const task = props.task
  const sameBinding = task?.api_key_id === key.id && task.api_group_id === key.group_id
  try {
    const [targets, existing] = await Promise.all([
      api.keyAccounts(key, sameBinding ? task.id : undefined, controller.signal),
      sameBinding ? api.taskAccounts(task.id) : Promise.resolve([]),
    ])
    if (controller.signal.aborted) return
    accounts.value = targets
    const eligibleIDs = new Set(targets.map(a => a.id))
    for (const account of existing) if (eligibleIDs.has(account.id)) selected.add(account.id)
  } catch (e) { if (!controller.signal.aborted) accountError.value = error(e) }
  finally { if (accountRequest === controller) { accountRequest = undefined; accountsLoading.value = false } }
}
function assignKey(key: QualityAPIKey) {
  chosenKey.value = key
  draft.api_key_id = key.id; draft.api_group_id = key.group_id
  void loadTargetAccounts(key)
}
function changeKey(value: string | number | boolean | null) {
  const key = keys.value.find(k => k.id === value)
  if (key && (chosenKey.value?.id !== key.id || chosenKey.value.group_id !== key.group_id)) assignKey(key)
}
function changeSource(value: string | number | boolean | null) {
  const id = typeof value === 'number' ? value : null
  if (id === sourceID.value) return
  modelRequest?.abort()
  modelRequest = undefined
  sourceID.value = id
  busy.value = false
  catalog.value = null
  modelError.value = ''
}
async function fetchModels() {
  const id = sourceID.value
  if (!id || busy.value) return
  const controller = new AbortController()
  modelRequest = controller
  busy.value = true
  modelError.value = ''
  try {
    const value = await api.models(id, controller.signal)
    if (!controller.signal.aborted) catalog.value = value
  } catch (e) {
    if (!controller.signal.aborted) modelError.value = error(e)
  } finally {
    if (modelRequest === controller) {
      modelRequest = undefined
      busy.value = false
    }
  }
}

const templateOptions = computed(() => templates.value.map(t => ({ value: t.id, label: t.name })))
const periodOptions = computed(() => [
  { value: 'daily', label: l('每天', 'Daily') }, { value: 'hourly', label: l('按小时', 'Hourly') },
  { value: 'minutely', label: l('按分钟', 'Minutely') },
])
const modelOptions = computed(() => {
  const list = (catalog.value?.models ?? []).map(m => ({ value: m.id, label: m.id === m.display_name ? m.id : `${m.display_name} · ${m.id}` }))
  if (draft.model && !list.some(m => m.value === draft.model)) list.unshift({ value: draft.model, label: `${draft.model} · ${l('当前配置', 'Current configuration')}` })
  return list
})
const catalogModel = computed(() => catalog.value?.models.find(m => m.id === draft.model))
const chosenModel = computed(() => catalogModel.value ?? (draftSelection.value?.id === draft.model ? draftSelection.value : undefined))
const validEfforts = computed(() => chosenModel.value?.reasoning_efforts ?? [])
const effortOptions = computed(() => {
  const levels = [...validEfforts.value]
  if (draft.reasoning_effort && !levels.includes(draft.reasoning_effort)) levels.push(draft.reasoning_effort)
  return [{ value: '', label: l('默认（不指定）', 'Default (unspecified)') }, ...levels.map(value => ({ value, label: effort(value) }))]
})
const canSave = computed(() => {
  if (!draft.name || !draft.template_id || !draft.model || !draft.api_key_id || !selected.size || accountsLoading.value || accountError.value) return false
  if (chosenModel.value && (!draft.reasoning_effort || validEfforts.value.includes(draft.reasoning_effort))) return true
  return props.task?.model === draft.model && (!draft.reasoning_effort || props.task.reasoning_effort === draft.reasoning_effort)
})
function changeModel(value: string | number | boolean | null) {
  if (typeof value !== 'string' || value === draft.model) return
  draftSelection.value = catalog.value?.models.find(m => m.id === value)
  draft.model = value
  draft.reasoning_effort = ''
}
function changePeriod(value: string | number | boolean | null) {
  if (value === 'daily' || value === 'hourly' || value === 'minutely') { draft.period = value as QualityPeriod; draft.every = 1 }
}
async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const [all, ts] = await Promise.all([api.accounts(), api.templates()])
    if (!alive) return
    templates.value = ts
    if (!draft.template_id) draft.template_id = ts.find(t => t.id === 'pelican')?.id ?? ts[0]?.id ?? ''
    modelSources.value = all
    void loadKeys()
    const task = props.task
    if (task?.api_key_valid) assignKey({ id: task.api_key_id, name: task.api_key_name, group_id: task.api_group_id, group_name: task.api_group_name })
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
onMounted(() => { void load(); clock = setInterval(() => { now.value = Date.now() }, 15000) })
onBeforeUnmount(() => { alive = false; clearInterval(clock); clearTimeout(keyTimer); modelRequest?.abort(); keyRequest?.abort(); accountRequest?.abort() })
</script>
