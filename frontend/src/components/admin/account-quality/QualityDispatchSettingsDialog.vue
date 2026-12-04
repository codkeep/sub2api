<template>
  <BaseDialog :show="true" :title="l('并发设置', 'Concurrency settings')" width="wide" @close="close">
    <p v-if="loading" role="status" class="py-6 text-sm text-gray-500 dark:text-dark-300">{{ l('正在读取设置…', 'Loading settings…') }}</p>
    <QualityNotice v-else-if="!settings" tone="error">{{ message }}</QualityNotice>
    <form v-else id="quality-dispatch-settings" class="space-y-4" @submit.prevent="save">
      <QualitySection :title="l('监测执行上限', 'Monitoring limits')" icon="bolt">
        <div class="grid gap-4 sm:grid-cols-2 sm:gap-6">
          <label class="block">
            <span class="input-label">{{ l('总并发', 'Total concurrency') }}</span>
            <input v-model.number="settings.total_concurrency" type="number" min="1" :max="maxConcurrency" step="1" required class="input max-w-40" :disabled="saving" />
            <span class="input-hint mt-1 block">{{ l('所有任务合计可同时测试的账号数，默认 2。', 'Maximum simultaneous checks across all tasks. Default: 2.') }}</span>
          </label>
          <label class="block">
            <span class="input-label">{{ l('单任务并发', 'Per-task concurrency') }}</span>
            <input v-model.number="settings.task_concurrency" type="number" min="1" :max="taskMax" step="1" required class="input max-w-40" :disabled="saving" />
            <span class="input-hint mt-1 block">{{ l('每轮任务可同时测试的账号数，默认 2，不可超过总并发。', 'Maximum simultaneous checks within one run. Default: 2, capped by the total limit.') }}</span>
          </label>
        </div>
      </QualitySection>
      <QualityNotice>
        <div class="space-y-1 leading-relaxed">
          <p>{{ l('保存后应用于后续调度，不会中断正在执行的请求，也不会丢弃排队账号。', 'Changes apply to future dispatches without interrupting running requests or dropping queued accounts.') }}</p>
          <p>{{ l('同一账号不会被多个监测任务同时测试。实际并发仍受 API 密钥所属用户、账号容量与上游限流约束。', 'Monitoring tasks never check the same account simultaneously. Actual concurrency is still subject to gateway user and account limits and upstream rate limits.') }}</p>
        </div>
      </QualityNotice>
    </form>
    <template #footer>
      <QualityDialogActions
        :form="settings ? 'quality-dispatch-settings' : undefined"
        :save-label="l('保存设置', 'Save settings')"
        :busy="saving"
        :error-message="settings ? message : undefined"
        :disabled="loading"
        :retry="!!message && !loading"
        @close="close"
        @retry="load"
      />
    </template>
  </BaseDialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { accountQuality as api, type QualityDispatchSettings } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import { useAppStore } from '@/stores/app'
import QualityDialogActions from './QualityDialogActions.vue'
import QualityNotice from './QualityNotice.vue'
import QualitySection from './QualitySection.vue'
import { useQualityUI } from './qualityUI'

const emit = defineEmits<{ close: [] }>()
const { l, error } = useQualityUI()
const app = useAppStore()
const maxConcurrency = 32
const settings = ref<QualityDispatchSettings>()
const message = ref(''), loading = ref(true), saving = ref(false)
const taskMax = computed(() => {
  const n = settings.value?.total_concurrency
  return typeof n === 'number' && n >= 1 && n <= maxConcurrency ? n : maxConcurrency
})
let controller: AbortController | undefined

async function load() {
  controller?.abort()
  const request = new AbortController()
  controller = request
  loading.value = true; message.value = ''
  try {
    const value = await api.dispatchSettings(request.signal)
    if (!request.signal.aborted) settings.value = value
  } catch (e) {
    if (!request.signal.aborted) { settings.value = undefined; message.value = error(e) }
  } finally {
    if (!request.signal.aborted) loading.value = false
  }
}
async function save() {
  const value = settings.value
  if (!value || saving.value || loading.value) return
  if (!Number.isInteger(value.total_concurrency) || value.total_concurrency < 1 || value.total_concurrency > maxConcurrency ||
      !Number.isInteger(value.task_concurrency) || value.task_concurrency < 1 || value.task_concurrency > value.total_concurrency) {
    message.value = l('总并发须为 1–32 的整数，单任务并发须为 1 至总并发的整数。', 'Enter a total limit of 1–32 and a per-task limit between 1 and the total.')
    return
  }
  saving.value = true; message.value = ''
  try {
    await api.saveDispatchSettings(value)
    app.showSuccess(l('并发设置已保存', 'Concurrency settings saved'))
    emit('close')
  } catch (e) { message.value = error(e) }
  finally { saving.value = false }
}
function close() { if (!saving.value) emit('close') }
onMounted(load)
onBeforeUnmount(() => controller?.abort())
</script>
