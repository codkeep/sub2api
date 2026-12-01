<template>
  <BaseDialog :show="true" :title="title" width="extra-wide" manage-popovers @close="close">
    <p v-if="loading" role="status" class="py-6 text-sm text-gray-500 dark:text-dark-300">{{ l('正在载入模板…', 'Loading templates…') }}</p>
    <QualityNotice v-else-if="loadError" tone="error">
      {{ loadError }}
      <template #actions><button type="button" class="btn btn-secondary btn-sm" @click="load">{{ l('重试', 'Retry') }}</button></template>
    </QualityNotice>
    <form v-else id="quality-task-form" class="space-y-4" @submit.prevent="save">
      <QualityNotice v-if="copyFrom">{{ l('复制配置，不复制监测记录。副本默认暂停，请确认配置后保存。', 'Copies the configuration only. The copy starts paused unless you enable it here.') }}</QualityNotice>
      <QualitySection step="01" :title="l('基本信息与调用凭据', 'Task and credentials')">
        <div class="space-y-4">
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
            <div class="flex items-stretch gap-2">
              <div class="flex min-w-0 flex-1 items-center gap-2 rounded-xl border border-gray-200 px-3 py-2 text-sm dark:border-dark-600">
                <Icon name="key" size="sm" class="shrink-0 text-gray-400" aria-hidden="true" />
                <div v-if="chosenKey" class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <span class="max-w-full truncate font-medium text-gray-900 dark:text-white" :title="chosenKey.name">{{ chosenKey.name }}</span>
                  <span class="whitespace-nowrap font-mono text-xs text-gray-500 dark:text-gray-400">#{{ chosenKey.id }}</span>
                  <GroupBadge class="max-w-full" :name="chosenKey.group_name" :show-rate="false" :title="chosenKey.group_name" />
                </div>
                <span v-else class="text-gray-500 dark:text-gray-400">{{ l('未选择 API 密钥', 'No API key selected') }}</span>
              </div>
              <button type="button" class="btn btn-secondary shrink-0" aria-haspopup="dialog" :disabled="saving" @click="keyPickerOpen = true">
                {{ chosenKey ? l('更换密钥', 'Change key') : l('选择密钥', 'Choose key') }}
              </button>
            </div>
            <p v-if="original && !original.api_key_valid && !chosenKey" class="text-sm text-amber-700 dark:text-amber-300">{{ l('请绑定你自己的有效密钥，并确认监测账号和模型。', 'Bind your own active key and confirm the accounts and model.') }}</p>
            <p class="input-hint">{{ l('监测使用所选密钥、你的额度和密钥分组的计费规则。若启用 IP 白名单，须允许 127.0.0.1。', 'Monitoring uses the selected key, your quota, and the group’s billing rules. If an IP allowlist is configured, allow 127.0.0.1.') }}</p>
          </fieldset>
        </div>
      </QualitySection>
      <QualitySection step="02" :title="l('监测账号', 'Accounts to monitor')" :description="chosenKey ? `${chosenKey.group_name} · #${chosenKey.group_id}` : undefined">
        <QualityNotice v-if="!chosenKey">{{ l('先选择 API 密钥，再勾选其分组中的账号。', 'Choose an API key to see the accounts in its group.') }}</QualityNotice>
        <div v-else class="space-y-3">
          <QualityNotice v-if="omittedAccounts">{{ copyFrom ? l(`有 ${omittedAccounts} 个原账号未开启调度或已离开该分组，不会复制。`, `${omittedAccounts} original account(s) are excluded because scheduling is off or they left this group.`) : l(`有 ${omittedAccounts} 个原账号未显示。仍在原分组但关闭调度的账号会保留配置；不再属于该分组的账号将在保存时移除。`, `${omittedAccounts} original account(s) are hidden. Accounts with scheduling off remain configured if they are still in this group. Accounts no longer in the group are removed on save.`) }}</QualityNotice>
          <p v-if="accountsLoading" role="status" class="input-hint">{{ l('正在读取分组账号…', 'Loading group accounts…') }}</p>
          <QualityNotice v-else-if="accountError" tone="error">
            {{ accountError }}
            <template #actions><button type="button" class="btn btn-secondary btn-sm" @click="loadTargetAccounts(chosenKey)">{{ l('重新读取', 'Reload') }}</button></template>
          </QualityNotice>
          <QualityAccountTable v-else ref="accountScroll" :rows="visible" :now="now" :capacity="capacity" :selected="selected" :disabled="saving" :empty-text="search.trim() ? l('没有匹配的账号。', 'No matching accounts.') : l('该分组没有启用调度的账号。', 'No accounts in this group have scheduling enabled.')" @toggle="toggle">
            <template #toolbar>
              <div class="flex flex-wrap items-center gap-2.5">
                <QualitySearchInput v-model="search" class="w-full md:max-w-xs" :label="l('搜索账号', 'Search accounts')" :placeholder="l('搜索名称、平台、类型或 ID', 'Search name, platform, type or ID')" />
                <span class="mr-auto text-xs font-medium tabular-nums text-primary-700 dark:text-primary-300" aria-live="polite">{{ l(`已选 ${selected.size} 个`, `${selected.size} selected`) }}</span>
                <button type="button" class="btn btn-secondary btn-sm" :disabled="saving || !accounts.length || allSelected" @click="selectAll">{{ l('全选分组内已开启调度的账号', 'Select all schedulable in group') }}</button>
                <button type="button" class="btn btn-secondary btn-sm" :disabled="saving || !selected.size" @click="selected.clear()">{{ l('清空选择', 'Clear selection') }}</button>
              </div>
            </template>
            <template v-if="filtered.length > pageSize" #footer>
              <nav class="flex items-center justify-end gap-3 text-sm" :aria-label="l('监测账号分页', 'Account pagination')">
                <button type="button" class="btn btn-secondary btn-sm" :disabled="page === 1" @click="page--">{{ l('上一页', 'Previous') }}</button>
                <span class="tabular-nums">{{ page }} / {{ pageCount }}</span>
                <button type="button" class="btn btn-secondary btn-sm" :disabled="page === pageCount" @click="page++">{{ l('下一页', 'Next') }}</button>
              </nav>
            </template>
          </QualityAccountTable>
        </div>
      </QualitySection>
      <QualitySection step="03" :title="l('测试模型', 'Test model')" :description="l('从所选密钥分组的指定账号获取模型目录。', 'Fetch a model catalog from an account in the selected key’s group.')">
        <div class="space-y-3">
          <div>
            <label for="quality-model-source" class="input-label">{{ l('模型来源账号', 'Model source account') }}</label>
            <div class="flex items-center gap-2">
              <div class="min-w-0 flex-1">
                <Select id="quality-model-source" :model-value="sourceID" :options="sourceOptions" :disabled="!sourceOptions.length || saving" searchable :option-limit="100" :overflow-text="l('仅显示前 100 个匹配账号，请缩小搜索范围。', 'Showing the first 100 matches. Refine your search to find other accounts.')" :placeholder="sourcePlaceholder" :aria-label="l('模型来源账号', 'Model source account')" @update:model-value="changeSource" />
              </div>
              <button type="button" class="btn btn-secondary shrink-0" :disabled="!sourceID || busy || saving" @click="fetchModels">{{ busy ? l('获取中…', 'Fetching…') : l('获取模型', 'Fetch models') }}</button>
            </div>
            <p class="input-hint">{{ l('仅显示所选密钥分组内的正常账号。来源只用于读取模型目录，不要求开启调度或加入监测。', 'Only active accounts in the selected key’s group are shown. A catalog source does not need to be schedulable or monitored.') }}</p>
          </div>
          <div class="grid gap-4 sm:grid-cols-2">
            <div>
              <label for="quality-model" class="input-label">{{ l('测试模型', 'Test model') }}</label>
              <Select id="quality-model" :model-value="draft.model" :options="modelOptions" :disabled="!modelOptions.length || saving" searchable :placeholder="l('获取后选择测试模型', 'Fetch models, then select one')" :aria-label="l('测试模型', 'Test model')" @update:model-value="changeModel" />
            </div>
            <div>
              <label for="quality-effort" class="input-label">{{ l('思考等级', 'Reasoning effort') }}</label>
              <Select id="quality-effort" v-model="draft.reasoning_effort" :options="effortOptions" :disabled="!draft.model || saving" :placeholder="l('默认（不指定）', 'Default (unspecified)')" :aria-label="l('思考等级', 'Reasoning effort')" />
            </div>
          </div>
          <div class="space-y-1 text-sm" aria-live="polite">
            <QualityNotice v-if="modelError" tone="error">{{ modelError }}</QualityNotice>
            <p v-if="catalog?.fallback" class="text-amber-700 dark:text-amber-300">{{ l('该账号的上游模型目录未能读取，已改用账号配置或内置目录。', 'The upstream catalog was unavailable. Account configuration or built-in models are shown instead.') }}</p>
            <p v-if="catalog && !catalog.models.length" class="text-gray-500 dark:text-dark-300">{{ l('该目录没有可用于质量监测的模型。', 'No supported quality-monitoring models in this catalog.') }}</p>
            <p v-if="selectedHasTypeSafe" class="input-hint">{{ l('TypeSafe 账号只返回结构化评估结果，不生成 SVG。', 'TypeSafe accounts return structured assessments, not SVG.') }}</p>
            <p v-if="draft.reasoning_effort" class="input-hint">{{ l('不支持所选思考等级的账号会跳过，不会改用默认等级。', 'Accounts that do not support the chosen reasoning effort are skipped.') }}</p>
          </div>
        </div>
      </QualitySection>
      <QualitySection step="04" :title="l('执行计划与保留', 'Schedule and retention')">
        <div class="grid gap-4 sm:grid-cols-2">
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
        </div>
        <div class="mt-4 flex items-center justify-between gap-4 rounded-lg bg-gray-50 p-3 dark:bg-dark-900/40">
          <div class="min-w-0 space-y-1">
            <p id="quality-task-enabled" class="text-sm font-semibold">{{ l('启用定时监测', 'Enable scheduled monitoring') }}</p>
            <p class="input-hint">{{ l('启用后会按周期发送真实请求，可能消耗额度；上一轮未结束时不重复排队。', 'Scheduled runs send real requests and may use quota. Runs do not overlap.') }}</p>
          </div>
          <Toggle v-model="draft.enabled" :disabled="saving" aria-labelledby="quality-task-enabled" />
        </div>
        <p class="input-hint mt-2">{{ l('调小保留条数会清理超额历史。', 'Reducing retention deletes older results beyond the limit.') }}</p>
      </QualitySection>
    </form>
    <template #footer>
      <QualityDialogActions form="quality-task-form" :save-label="l('保存任务', 'Save task')" :close-label="l('取消', 'Cancel')" :busy="saving" :error-message="message" :hint="saveHint" :disabled="loading || !!loadError || !canSave || keyPickerOpen" @close="close" />
    </template>
  </BaseDialog>
  <QualityKeyPickerDialog :show="keyPickerOpen" :selected-key="chosenKey" @close="keyPickerOpen = false" @pick="pickKey" />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { accountQuality as api, type QualityAccount, type QualityAPIKey, type QualityCatalog, type QualityModel, type QualityModelSource, type QualityPeriod, type QualityTask, type QualityTaskInput, type QualityTemplate } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import GroupBadge from '@/components/common/GroupBadge.vue'
import Select from '@/components/common/Select.vue'
import Icon from '@/components/icons/Icon.vue'
import { platformLabel } from '@/utils/platformColors'
import Toggle from '@/components/common/Toggle.vue'
import QualityAccountTable from './QualityAccountTable.vue'
import QualityDialogActions from './QualityDialogActions.vue'
import QualityNotice from './QualityNotice.vue'
import QualitySearchInput from './QualitySearchInput.vue'
import QualitySection from './QualitySection.vue'
import QualityKeyPickerDialog from './QualityKeyPickerDialog.vue'
import { useQualityCapacity } from './useQualityCapacity'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ task?: QualityTask; copyFrom?: QualityTask }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const { l, error, effort } = useQualityUI()
const original = props.task ?? props.copyFrom
const title = computed(() => props.copyFrom ? l('复制监控任务', 'Copy monitoring task') : props.task ? l('编辑监控任务', 'Edit monitoring task') : l('添加监控任务', 'Add monitoring task'))
function copyName(name: string) {
  const suffix = l('（副本）', ' (copy)')
  const encoder = new TextEncoder()
  let bytes = encoder.encode(suffix).length
  let trimmed = ''
  for (const char of name) {
    bytes += encoder.encode(char).length
    if (bytes > 160) break
    trimmed += char
  }
  return trimmed.trimEnd() + suffix
}
const draft = reactive<QualityTaskInput>({
  revision: props.task?.revision ?? 0, name: props.copyFrom ? copyName(props.copyFrom.name) : original?.name ?? '', template_id: original?.template_id ?? '',
  model: original?.model ?? '', reasoning_effort: original?.reasoning_effort ?? '',
  enabled: props.task?.enabled ?? false, period: original?.period ?? 'daily', every: original?.every ?? 1,
  daily_at: original?.daily_at || '03:00', zone: original?.zone || 'Asia/Hong_Kong',
  keep_count: original?.keep_count ?? 10, api_key_id: 0, api_group_id: 0, account_ids: [],
})
const templates = shallowRef<QualityTemplate[]>([])
const accounts = shallowRef<QualityAccount[]>([])
const modelSources = shallowRef<QualityModelSource[]>([])
const selected = reactive(new Set<number>())
const search = ref(''), page = ref(1), loading = ref(true), saving = ref(false), loadError = ref(''), message = ref('')
const pageSize = 25
const omittedAccounts = ref(0)
const allSelected = computed(() => accounts.value.every(a => selected.has(a.id)))
const filtered = computed(() => {
  const key = search.value.trim().toLocaleLowerCase()
  return !key ? accounts.value : accounts.value.filter(a => [a.name, a.platform && platformLabel(a.platform), a.platform, a.type].some(value => value?.toLocaleLowerCase().includes(key)) || String(a.id) === key)
})
const pageCount = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)))
const visible = computed(() => filtered.value.slice((page.value - 1) * pageSize, page.value * pageSize))
const capacity = useQualityCapacity(() => visible.value)
const now = ref(Date.now())
let clock: ReturnType<typeof setInterval> | undefined
const accountScroll = ref<InstanceType<typeof QualityAccountTable>>()
watch(search, () => { page.value = 1 })
watch([search, page], () => accountScroll.value?.resetScroll(), { flush: 'post' })
function toggle(id: number) { if (selected.has(id)) selected.delete(id); else selected.add(id) }
function selectAll() { for (const a of accounts.value) selected.add(a.id) }

const sourceID = ref<number | null>(null)
const sourceOptions = computed(() => modelSources.value.map(a => ({
  value: a.id,
  label: `${a.name} · ${a.platform ? platformLabel(a.platform) : '—'} / ${a.type || '—'} · #${a.id}`,
})))
const selectedHasTypeSafe = computed(() => accounts.value.some(a => a.platform === 'typesafe' && selected.has(a.id)))
const catalog = shallowRef<QualityCatalog | null>(null)
const draftSelection = shallowRef<QualityModel>()
const busy = ref(false), modelError = ref('')
let modelRequest: AbortController | undefined, alive = true
const chosenKey = shallowRef<QualityAPIKey>()
const keyPickerOpen = ref(false), accountsLoading = ref(false), accountError = ref('')
const sourcePlaceholder = computed(() => {
  if (!chosenKey.value) return l('请先选择 API 密钥', 'Choose an API key first')
  if (accountsLoading.value) return l('正在读取分组账号…', 'Loading group accounts…')
  if (accountError.value) return l('请先重新读取分组账号', 'Reload the group accounts first')
  if (!sourceOptions.value.length) return l('分组内没有可用的来源账号', 'No usable source accounts in this group')
  return l('从密钥分组选择来源账号', 'Choose a source from the key’s group')
})
let accountRequest: AbortController | undefined
function matchesSavedKey(key: QualityAPIKey) {
  return original?.api_key_valid && original.api_key_id === key.id && original.api_group_id === key.group_id
}
async function loadTargetAccounts(key: QualityAPIKey) {
  accountRequest?.abort()
  const controller = new AbortController()
  accountRequest = controller
  accountsLoading.value = true; accountError.value = ''; accounts.value = []; modelSources.value = []; selected.clear(); omittedAccounts.value = 0; page.value = 1
  const taskID = matchesSavedKey(key) ? original?.id : undefined
  try {
    const [group, existing] = await Promise.all([
      api.keyAccounts(key, controller.signal),
      taskID ? api.taskAccounts(taskID, controller.signal) : Promise.resolve([]),
    ])
    if (controller.signal.aborted) return
    accounts.value = group.accounts
    modelSources.value = group.model_sources
    const targetIDs = new Set(group.accounts.map(a => a.id))
    for (const account of existing) if (targetIDs.has(account.id)) selected.add(account.id)
    omittedAccounts.value = existing.length - selected.size
  } catch (e) {
    if (!controller.signal.aborted) { accountError.value = error(e); controller.abort() }
  }
  finally { if (accountRequest === controller) { accountRequest = undefined; accountsLoading.value = false } }
}
function assignKey(key: QualityAPIKey) {
  resetCatalog()
  sourceID.value = null
  search.value = ''
  const saved = matchesSavedKey(key) ? original : undefined
  draft.model = saved?.model ?? ''
  draft.reasoning_effort = saved?.reasoning_effort ?? ''
  chosenKey.value = key
  draft.api_key_id = key.id; draft.api_group_id = key.group_id
  void loadTargetAccounts(key)
}
function pickKey(key: QualityAPIKey) {
  keyPickerOpen.value = false
  if (chosenKey.value?.id === key.id && chosenKey.value.group_id === key.group_id) {
    chosenKey.value = key
    return
  }
  assignKey(key)
}
function changeSource(value: string | number | boolean | null) {
  const id = typeof value === 'number' && modelSources.value.some(a => a.id === value) ? value : null
  if (id === sourceID.value) return
  sourceID.value = id
  resetCatalog()
  const key = chosenKey.value
  const saved = key && matchesSavedKey(key) ? original : undefined
  if (!saved || saved.model !== draft.model) {
    draft.model = ''
    draft.reasoning_effort = ''
  } else {
    draft.reasoning_effort = saved.reasoning_effort
  }
}
function resetCatalog() {
  modelRequest?.abort()
  modelRequest = undefined
  busy.value = false
  catalog.value = null
  draftSelection.value = undefined
  modelError.value = ''
}
async function fetchModels() {
  const id = sourceID.value
  const key = chosenKey.value
  if (!key || !id || !modelSources.value.some(a => a.id === id) || busy.value) return
  const controller = new AbortController()
  modelRequest = controller
  busy.value = true
  modelError.value = ''
  try {
    const value = await api.models(key, id, controller.signal)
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
  return !!chosenKey.value && matchesSavedKey(chosenKey.value) && original?.model === draft.model && (!draft.reasoning_effort || original?.reasoning_effort === draft.reasoning_effort)
})
const saveHint = computed(() => {
  if (loading.value || loadError.value || saving.value || message.value) return ''
  if (!draft.name || !draft.template_id || !draft.api_key_id) return l('请填写名称，选择测试模板和调用密钥。', 'Enter a name and select a template and API key.')
  if (accountsLoading.value || accountError.value) return l('读取分组账号后才能保存。', 'Group accounts must load before saving.')
  if (!selected.size) return l('请至少选择一个监测账号。', 'Select at least one account to monitor.')
  if (!canSave.value) return l('请获取模型并确认测试模型和思考等级。', 'Fetch the catalog and confirm the test model and reasoning effort.')
  return l(`已选 ${selected.size} 个账号 · ${draft.enabled ? '保存后启用定时监测' : '保存为暂停状态'}`, `${selected.size} selected · ${draft.enabled ? 'Schedule enabled on save' : 'Save as paused'}`)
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
    const ts = await api.templates()
    if (!alive) return
    templates.value = ts
    if (!draft.template_id) draft.template_id = ts.find(t => t.id === 'pelican')?.id ?? ts[0]?.id ?? ''
    const task = original
    if (task?.api_key_valid) assignKey({ id: task.api_key_id, name: task.api_key_name, group_id: task.api_group_id, group_name: task.api_group_name })
  } catch (e) { if (alive) loadError.value = error(e) }
  finally { loading.value = false }
}
async function save() {
  if (!canSave.value || saving.value || keyPickerOpen.value) return
  saving.value = true
  message.value = ''
  try { await api.saveTask(props.task?.id, { ...draft, account_ids: [...selected] }); emit('saved') }
  catch (e) { message.value = error(e) }
  finally { saving.value = false }
}
function close() { if (!saving.value && !keyPickerOpen.value) emit('close') }
onMounted(() => { void load(); clock = setInterval(() => { now.value = Date.now() }, 15000) })
onBeforeUnmount(() => { alive = false; clearInterval(clock); modelRequest?.abort(); accountRequest?.abort() })
</script>
