<template>
  <AppLayout>
    <div class="mx-auto max-w-screen-2xl space-y-5">
      <header class="space-y-4 border-b border-gray-200 pb-4 dark:border-dark-700">
        <div class="flex flex-wrap items-center justify-between gap-4">
          <div class="flex min-w-0 items-start gap-3.5">
            <span class="hidden h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary-200 bg-primary-50 text-primary-700 dark:border-primary-800/50 dark:bg-primary-900/30 dark:text-primary-300 sm:flex" aria-hidden="true"><Icon name="chartBar" size="lg" /></span>
            <div class="min-w-0">
              <h1 class="page-title">{{ l('账户质量监控', 'Account quality monitoring') }}</h1>
              <p class="page-description max-w-2xl">{{ l('定期检查账号的模型输出，复核结果并调整异常账号的调度优先级。', 'Check model output regularly, review results, and adjust scheduling priority for affected accounts.') }}</p>
            </div>
          </div>
          <button type="button" class="btn btn-primary gap-1.5" @click="edit()"><Icon name="plus" size="sm" aria-hidden="true" />{{ l('添加监控任务', 'Add monitoring task') }}</button>
        </div>
        <div class="flex flex-wrap items-center gap-2" role="group" :aria-label="l('监控工具', 'Monitoring tools')">
          <button type="button" class="btn btn-secondary btn-sm gap-1.5" @click="templatesOpen = true"><Icon name="clipboard" size="sm" aria-hidden="true" />{{ l('模型测试模板', 'Test templates') }}</button>
          <button type="button" class="btn btn-secondary btn-sm gap-1.5" @click="dispatchOpen = true"><Icon name="bolt" size="sm" aria-hidden="true" />{{ l('并发设置', 'Concurrency settings') }}</button>
          <button type="button" class="btn btn-secondary btn-sm gap-1.5" @click="settingsOpen = true"><Icon name="shield" size="sm" aria-hidden="true" />{{ l('降级设置', 'Demotion settings') }}</button>
          <button type="button" class="btn btn-secondary btn-sm gap-1.5" @click="retryOpen = true"><Icon name="refresh" size="sm" aria-hidden="true" />{{ l('重试设置', 'Retry settings') }}</button>
        </div>
      </header>

      <section class="space-y-3" aria-labelledby="quality-task-list-heading">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-2.5">
            <h2 id="quality-task-list-heading" class="text-base font-semibold text-gray-900 dark:text-gray-100">{{ l('监控任务', 'Monitoring tasks') }}</h2>
            <span v-if="!initialLoading && (!message || tasks.length)" class="badge badge-gray tabular-nums">{{ l(`共 ${total} 个`, `${total} total`) }}</span>
          </div>
          <button type="button" class="btn btn-secondary btn-sm gap-1.5" :disabled="listLoading" @click="load(false, true)">
            <Icon name="refresh" size="xs" :class="listLoading && 'motion-safe:animate-spin'" aria-hidden="true" />{{ l('刷新', 'Refresh') }}
          </button>
        </div>
        <QualityNotice v-if="message" tone="error">{{ message }}</QualityNotice>
        <p v-if="initialLoading" role="status" class="rounded-xl border border-gray-200 bg-white px-4 py-12 text-center text-sm text-gray-500 dark:border-dark-700 dark:bg-dark-800 dark:text-dark-300">{{ l('正在读取监控任务…', 'Loading monitoring tasks…') }}</p>
        <ul v-else-if="tasks.length" class="space-y-3" role="list">
          <li v-for="task in tasks" :key="task.id">
            <QualityTaskCard
              :task="task"
              :pending="pending.has(task.id)"
              @review="inspect(task)"
              @accounts="inspect(task, 'accounts')"
              @run-details="inspect(task, 'runs', $event)"
              @preview="inspect(task, 'latest', undefined, $event)"
              @toggle="toggle(task, $event)"
              @run="run(task)"
              @edit="edit(task)"
              @copy="copy(task)"
              @remove="deleteCandidate = task"
            />
          </li>
        </ul>
        <div v-else-if="!message" class="rounded-xl border border-dashed border-gray-200 bg-white dark:border-dark-700 dark:bg-dark-800">
          <EmptyState :title="l('没有监控任务', 'No monitoring tasks')" :description="l('选择账号、模型和模板后即可开始监测。', 'Choose accounts, a model, and a template to start monitoring.')" :action-text="l('添加监控任务', 'Add monitoring task')" @action="edit()" />
        </div>
        <Pagination v-if="total > pageSize" :page="page" :total="total" :page-size="pageSize" :show-page-size-selector="false" @update:page="setPage" />
      </section>
    </div>
    <QualityTaskFormDialog v-if="formOpen" :task="editing" :copy-from="copying" @close="formOpen = false" @saved="saved" />
    <QualityDemotionSettingsDialog v-if="settingsOpen" @close="settingsOpen = false" />
    <QualityRetrySettingsDialog v-if="retryOpen" @close="retryOpen = false" />
    <QualityDispatchSettingsDialog v-if="dispatchOpen" @close="dispatchOpen = false" />
    <QualityTemplateDialog v-if="templatesOpen" @close="templatesOpen = false; load(false, true)" />
    <QualityTaskDetailsDialog v-if="inspecting" :key="inspecting.id" :task="tasks.find(task => task.id === inspecting?.id) ?? inspecting" :initial-tab="inspectTab" :initial-run="inspectRun" :initial-result="inspectResult" @close="inspecting = undefined" />
    <ConfirmDialog :show="!!deleteCandidate" :title="l('删除监控任务', 'Delete monitoring task')" :message="l(`永久删除「${deleteCandidate?.name ?? ''}」的配置、监测批次和全部结果？共享模板、账号和用量日志不会被删除。`, `Permanently delete '${deleteCandidate?.name ?? ''}', its configuration, runs, and all results? Shared templates, accounts, and usage logs are kept.`)" danger @cancel="deleteCandidate = undefined" @confirm="remove" />
  </AppLayout>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue'
import { accountQuality as api, type QualityRun, type QualityTask } from '@/api/admin/accountQuality'
import AppLayout from '@/components/layout/AppLayout.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import Pagination from '@/components/common/Pagination.vue'
import ConfirmDialog from '@/components/common/ConfirmDialog.vue'
import Icon from '@/components/icons/Icon.vue'
import QualityTaskCard from '@/components/admin/account-quality/QualityTaskCard.vue'
import QualityNotice from '@/components/admin/account-quality/QualityNotice.vue'
import QualityTaskFormDialog from '@/components/admin/account-quality/QualityTaskFormDialog.vue'
import QualityTemplateDialog from '@/components/admin/account-quality/QualityTemplateDialog.vue'
import QualityTaskDetailsDialog from '@/components/admin/account-quality/QualityTaskDetailsDialog.vue'
import QualityDemotionSettingsDialog from '@/components/admin/account-quality/QualityDemotionSettingsDialog.vue'
import QualityRetrySettingsDialog from '@/components/admin/account-quality/QualityRetrySettingsDialog.vue'
import QualityDispatchSettingsDialog from '@/components/admin/account-quality/QualityDispatchSettingsDialog.vue'
import { useQualityUI } from '@/components/admin/account-quality/qualityUI'
import { useAppStore } from '@/stores/app'

const { l, error } = useQualityUI()
const app = useAppStore()
const tasks = shallowRef<QualityTask[]>([]), page = ref(1), total = ref(0), pageSize = ref(20)
const listLoading = ref(false), initialLoading = ref(true), message = ref('')
const formOpen = ref(false), templatesOpen = ref(false), settingsOpen = ref(false), retryOpen = ref(false), dispatchOpen = ref(false)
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
