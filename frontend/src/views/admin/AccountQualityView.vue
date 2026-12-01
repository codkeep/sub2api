<template>
  <AppLayout>
    <TablePageLayout>
      <template #actions>
        <header class="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 class="page-title">{{ l('账户质量监控', 'Account quality monitoring') }}</h1>
            <p class="page-description">{{ l('按任务定时检查账号的模型输出，复核历史结果并按需临时降级。', 'Schedule model output checks, review results, and temporarily demote accounts when needed.') }}</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="btn btn-secondary" @click="settingsOpen = true">
              <Icon name="cog" size="sm" class="mr-1.5" />{{ l('降级设置', 'Demotion settings') }}
            </button>
            <button type="button" class="btn btn-secondary" @click="retryOpen = true">
              <Icon name="refresh" size="sm" class="mr-1.5" />{{ l('重试设置', 'Retry settings') }}
            </button>
            <button type="button" class="btn btn-secondary" @click="templatesOpen = true">
              <Icon name="clipboard" size="sm" class="mr-1.5" />{{ l('模型测试模板', 'Model test templates') }}
            </button>
            <button type="button" class="btn btn-primary" @click="edit()">
              <Icon name="plus" size="sm" class="mr-1.5" />{{ l('添加监控任务', 'Add monitoring task') }}
            </button>
          </div>
        </header>
      </template>
      <template #filters>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <p v-if="message" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ message }}</p>
          <p v-else class="text-sm text-gray-500 dark:text-dark-300">{{ l(`共 ${total} 个任务`, `${total} monitoring task(s)`) }}</p>
          <button type="button" class="btn btn-secondary btn-sm" :disabled="listLoading" @click="load(false, true)">
            <Icon name="refresh" size="sm" class="mr-1.5" />{{ l('刷新', 'Refresh') }}
          </button>
        </div>
      </template>
      <template #table>
        <DataTable :columns="columns" :data="tasks" :loading="initialLoading" row-key="id">
          <template #cell-name="{ row }">
            <button class="text-left font-semibold text-primary-600 hover:underline dark:text-primary-400" type="button" @click="inspect(row)">{{ row.name }}</button>
            <span class="muted max-w-52 truncate" :title="row.template_name">{{ row.template_name }}</span>
          </template>
          <template #cell-model="{ row }">
            <span class="font-mono text-sm">{{ row.model }}</span>
            <span class="muted">{{ l('思考等级', 'Effort') }} · {{ effort(row.reasoning_effort) }}</span>
          </template>
          <template #cell-period="{ row }">
            <span>{{ schedule(row) }}</span>
            <span v-if="row.enabled" class="muted">{{ l('下次', 'Next') }} {{ date(row.next_at) }}</span>
            <span v-else class="muted">{{ l('已暂停', 'Paused') }}</span>
            <span v-if="!row.api_key_valid" class="block text-xs text-amber-700 dark:text-amber-300">{{ row.api_key_hidden ? l('原密钥对你不可用', 'Original key is unavailable to you') : l('请编辑并绑定有效密钥', 'Edit to bind an active key') }}</span>
          </template>
          <template #cell-account_count="{ row }">
            <button type="button" class="text-primary-600 hover:underline dark:text-primary-400" @click="inspect(row, 'accounts')">{{ row.follow_eligible ? l('全部可调度', 'All schedulable') : l(`${row.account_count} 个`, `${row.account_count} selected`) }}</button>
          </template>
          <template #cell-enabled="{ row }">
            <Toggle :model-value="row.enabled" :disabled="pending.has(row.id) || (!row.enabled && !row.api_key_valid)" class="disabled:cursor-not-allowed disabled:opacity-60" :aria-label="l(`定时监测：${row.name}`, `Schedule: ${row.name}`)" @update:model-value="toggle(row, $event)" />
          </template>
          <template #cell-latest="{ row }">
            <button v-if="row.latest.id" type="button" class="text-left hover:underline" @click="inspect(row, 'runs', row.latest)">
              <span class="font-medium">{{ date(row.latest.started_at || row.latest.queued_at) }}</span>
              <span class="muted">{{ runStatus(row.latest) }} · {{ duration(row.latest.started_at, row.latest.finished_at) }}</span>
              <span v-if="!row.latest.finished_at" class="muted">{{ row.latest.done_count }}/{{ row.latest.total_count }}</span>
            </button>
            <span v-else class="muted">{{ runStatus(row.latest) }}</span>
          </template>
          <template #cell-preview_id="{ row }">
            <button v-if="row.preview_id" type="button" class="block w-28 text-left hover:text-primary-600 dark:hover:text-primary-400" :title="l('查看这张监测结果', 'View this result')" @click="inspect(row, 'latest', undefined, row.preview_id)">
              <div class="aspect-[4/3] overflow-hidden rounded-md border border-gray-200 dark:border-dark-700">
                <QualitySVGThumbnail :key="row.preview_id" :task-id="row.id" :job-id="row.preview_id" />
              </div>
              <span class="muted mt-1" :title="date(row.preview_finished_at)">{{ date(row.preview_finished_at) }}</span>
            </button>
            <span v-else class="muted">{{ l('暂无 SVG', 'No SVG yet') }}</span>
          </template>
          <template #cell-actions="{ row }">
            <div class="flex flex-wrap gap-1.5">
              <button type="button" class="btn btn-secondary btn-sm" :disabled="!row.api_key_valid || row.active || pending.has(row.id)" @click="run(row)">{{ l('立即监测', 'Run now') }}</button>
              <button type="button" class="btn btn-secondary btn-sm" :disabled="pending.has(row.id)" @click="edit(row)">{{ l('编辑', 'Edit') }}</button>
              <button type="button" class="btn btn-secondary btn-sm" :title="l('复制任务', 'Copy task')" @click="copy(row)"><Icon name="copy" size="xs" aria-hidden="true" />{{ l('复制', 'Copy') }}</button>
              <button type="button" class="btn btn-secondary btn-sm" :disabled="row.active || pending.has(row.id)" :aria-label="l('删除任务', 'Delete task')" :title="l('删除任务', 'Delete task')" @click="deleteCandidate = row"><Icon name="trash" size="sm" /></button>
            </div>
          </template>
          <template #empty>
            <EmptyState :title="l('没有监控任务', 'No monitoring tasks')" :description="l('选择账号、模型和模板后即可开始监测。', 'Choose accounts, a model, and a template to start monitoring.')" :action-text="l('添加监控任务', 'Add monitoring task')" @action="edit()" />
          </template>
        </DataTable>
      </template>
      <template #pagination>
        <Pagination v-if="total > pageSize" :page="page" :total="total" :page-size="pageSize" :show-page-size-selector="false" @update:page="setPage" />
      </template>
    </TablePageLayout>
    <QualityTaskFormDialog v-if="formOpen" :task="editing" :copy-from="copying" @close="formOpen = false" @saved="saved" />
    <QualityDemotionSettingsDialog v-if="settingsOpen" @close="settingsOpen = false" />
    <QualityRetrySettingsDialog v-if="retryOpen" @close="retryOpen = false" />
    <QualityTemplateDialog v-if="templatesOpen" @close="templatesOpen = false; load(false, true)" />
    <QualityTaskDetailsDialog v-if="inspecting" :key="inspecting.id" :task="tasks.find(task => task.id === inspecting?.id) ?? inspecting" :initial-tab="inspectTab" :initial-run="inspectRun" :initial-result="inspectResult" @close="inspecting = undefined" />
    <ConfirmDialog :show="!!deleteCandidate" :title="l('删除监控任务', 'Delete monitoring task')" :message="l(`永久删除「${deleteCandidate?.name ?? ''}」的配置、监测批次和全部结果？共享模板、账号和用量日志不会被删除。`, `Permanently delete '${deleteCandidate?.name ?? ''}', its configuration, runs, and all results? Shared templates, accounts, and usage logs are kept.`)" danger @cancel="deleteCandidate = undefined" @confirm="remove" />
  </AppLayout>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue'
import { accountQuality as api, type QualityRun, type QualityTask } from '@/api/admin/accountQuality'
import AppLayout from '@/components/layout/AppLayout.vue'
import TablePageLayout from '@/components/layout/TablePageLayout.vue'
import DataTable from '@/components/common/DataTable.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import Pagination from '@/components/common/Pagination.vue'
import ConfirmDialog from '@/components/common/ConfirmDialog.vue'
import Toggle from '@/components/common/Toggle.vue'
import Icon from '@/components/icons/Icon.vue'
import QualityTaskFormDialog from '@/components/admin/account-quality/QualityTaskFormDialog.vue'
import QualityTemplateDialog from '@/components/admin/account-quality/QualityTemplateDialog.vue'
import QualityTaskDetailsDialog from '@/components/admin/account-quality/QualityTaskDetailsDialog.vue'
import QualityDemotionSettingsDialog from '@/components/admin/account-quality/QualityDemotionSettingsDialog.vue'
import QualityRetrySettingsDialog from '@/components/admin/account-quality/QualityRetrySettingsDialog.vue'
import QualitySVGThumbnail from '@/components/admin/account-quality/QualitySVGThumbnail.vue'
import { useQualityUI } from '@/components/admin/account-quality/qualityUI'
import { useAppStore } from '@/stores/app'

const { l, date, effort, schedule, duration, runStatus, error } = useQualityUI()
const app = useAppStore()
const columns = computed(() => [
  { key: 'name', label: l('任务 / 测试模板', 'Task / template') },
  { key: 'model', label: l('测试模型', 'Test model') },
  { key: 'period', label: l('定时周期', 'Schedule') },
  { key: 'enabled', label: l('定时启用', 'Schedule enabled') },
  { key: 'account_count', label: l('监测账号', 'Accounts') },
  { key: 'latest', label: l('最近监测 / 耗时', 'Latest run / duration') },
  { key: 'preview_id', label: l('结果', 'Result') },
  { key: 'actions', label: l('操作', 'Actions') },
])
const tasks = shallowRef<QualityTask[]>([]), page = ref(1), total = ref(0), pageSize = ref(20)
const listLoading = ref(false), initialLoading = ref(true), message = ref('')
const formOpen = ref(false), templatesOpen = ref(false), settingsOpen = ref(false), retryOpen = ref(false)
const editing = shallowRef<QualityTask>(), copying = shallowRef<QualityTask>(), inspecting = shallowRef<QualityTask>(), deleteCandidate = shallowRef<QualityTask>()
const inspectTab = ref<'latest' | 'runs' | 'accounts'>('latest')
const inspectRun = shallowRef<QualityRun>()
const inspectResult = ref<number>()
function inspect(task: QualityTask, tab: typeof inspectTab.value = 'latest', run?: QualityRun, result?: number) {
  inspectTab.value = tab; inspectRun.value = run; inspectResult.value = result; inspecting.value = task
}
const pending = reactive(new Set<number>())
let timer: ReturnType<typeof setInterval>, generation = 0, alive = true
async function load(skeleton = false, force = false) {
  if (listLoading.value && !force) return
  const token = ++generation
  listLoading.value = true
  if (skeleton) initialLoading.value = true
  try {
    const p = await api.tasks(page.value)
    if (!alive || token !== generation) return
    const last = Math.max(1, Math.ceil(p.total / p.page_size))
    if (page.value > last) { setPage(last); return }
    tasks.value = p.items; total.value = p.total; pageSize.value = p.page_size; message.value = ''
  } catch (e) { if (alive && token === generation) message.value = error(e) }
  finally { if (alive && token === generation) { initialLoading.value = false; listLoading.value = false } }
}
function setPage(p: number) { page.value = p; void load(true, true) }
function edit(task?: QualityTask) { editing.value = task; copying.value = undefined; formOpen.value = true }
function copy(task: QualityTask) { editing.value = undefined; copying.value = task; formOpen.value = true }
function saved() {
  formOpen.value = false
  app.showSuccess(copying.value ? l('已复制监控任务', 'Monitoring task copied') : l('监控任务已保存', 'Monitoring task saved'))
  if (!editing.value) page.value = 1
  void load(false, true)
}
async function mutate(task: QualityTask, action: () => Promise<unknown>, success: string) {
  if (pending.has(task.id)) return
  pending.add(task.id)
  try { await action(); app.showSuccess(success) }
  catch (e) { app.showError(error(e)) }
  finally { await load(false, true); pending.delete(task.id) }
}
function run(task: QualityTask) { void mutate(task, () => api.run(task.id), l('监测任务已排队', 'Monitoring run queued')) }
function toggle(task: QualityTask, enabled: boolean) {
  if (enabled === task.enabled) return
  void mutate(task, () => api.setEnabled(task.id, task.revision, enabled), !enabled ? l('定时监测已暂停，本轮不受影响', 'Schedule paused; current run is not interrupted') : l('定时监测已启用', 'Schedule enabled'))
}
function remove() {
  const selected = deleteCandidate.value
  deleteCandidate.value = undefined
  if (!selected) return
  void mutate(selected, async () => {
    await api.deleteTask(selected.id)
    if (!alive) return
    // Drop any stale list response already in flight before refreshing the page.
    generation++
    if (tasks.value.some(task => task.id === selected.id)) {
      tasks.value = tasks.value.filter(task => task.id !== selected.id)
      total.value = Math.max(0, total.value - 1)
    }
    if (inspecting.value?.id === selected.id) {
      inspecting.value = undefined; inspectRun.value = undefined; inspectResult.value = undefined
    }
    if (editing.value?.id === selected.id) {
      formOpen.value = false; editing.value = undefined
    }
  }, l('已删除监控任务及其数据', 'Monitoring task and its data deleted'))
}
onMounted(() => {
  void load(true)
  timer = setInterval(() => { if (!document.hidden) void load() }, 15000)
})
onBeforeUnmount(() => { alive = false; clearInterval(timer) })
</script>
<style scoped>
.muted { @apply block text-xs text-gray-500 dark:text-dark-300; }
</style>
