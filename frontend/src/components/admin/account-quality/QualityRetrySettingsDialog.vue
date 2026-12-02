<template>
  <BaseDialog :show="true" :title="l('重试设置', 'Retry settings')" width="wide" @close="close">
    <p v-if="loading" role="status" class="py-6 text-sm text-gray-500 dark:text-dark-300">{{ l('正在读取设置…', 'Loading settings…') }}</p>
    <QualityNotice v-else-if="!settings" tone="error">{{ message }}</QualityNotice>
    <form v-else id="quality-retry-settings" class="space-y-4" @submit.prevent="save">
      <QualitySection :title="l('关键词自动重试', 'Keyword-based retries')">
        <div class="space-y-4">
          <div class="flex items-center justify-between gap-4 rounded-lg bg-gray-50 p-3 dark:bg-dark-900/40">
            <div>
              <p id="quality-retry-toggle-label" class="text-sm font-semibold">{{ l('失败时按关键词自动重试', 'Retry failed requests by keyword') }}</p>
              <p class="input-hint mt-1">{{ l('适用于所有监测任务。每次重试使用同一账号、模型、API 密钥及校验码，最后仅保留一条结果。', 'Applies to all tasks. Retries reuse the account, model, API key, and verification code, and produce one final result.') }}</p>
            </div>
            <Toggle v-model="settings.enabled" :disabled="saving" aria-labelledby="quality-retry-toggle-label" />
          </div>
          <label class="block">
            <span class="input-label">{{ l('额外重试次数', 'Additional attempts') }}</span>
            <input v-model.number="settings.retries" type="number" min="1" max="5" required class="input max-w-44" :disabled="saving" />
            <span class="input-hint mt-1 block">{{ l('不含首次请求。每次尝试都可能消耗额度。', 'Excludes the initial request. Each attempt may use quota.') }}</span>
          </label>
          <label class="block">
            <span class="input-label">{{ l('失败关键词（每行一个）', 'Failure keywords (one per line)') }}</span>
            <textarea v-model="keywordText" class="input min-h-28" maxlength="25650" placeholder="Too Many Requests" :disabled="saving" />
            <span class="input-hint mt-1 block">{{ l('仅对明确的上游 4xx 拒绝（不含 408）匹配关键词，不区分大小写；超时和 5xx 不自动重发。', 'Matches keywords case-insensitively only for confirmed upstream 4xx rejections (excluding 408). Timeouts and 5xx are never retried automatically.') }}</span>
          </label>
        </div>
      </QualitySection>
    </form>
    <template #footer>
      <QualityDialogActions :form="settings ? 'quality-retry-settings' : undefined" :save-label="l('保存设置', 'Save settings')" :busy="saving" :error-message="settings ? message : undefined" :disabled="loading" :retry="!!message && !loading" @close="close" @retry="load" />
    </template>
  </BaseDialog>
</template>
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { accountQuality as api, type QualityRetrySettings } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import Toggle from '@/components/common/Toggle.vue'
import { useAppStore } from '@/stores/app'
import QualityDialogActions from './QualityDialogActions.vue'
import QualityNotice from './QualityNotice.vue'
import QualitySection from './QualitySection.vue'
import { useQualityUI } from './qualityUI'

const emit = defineEmits<{ close: [] }>()
const { l, error } = useQualityUI()
const app = useAppStore()
const settings = ref<QualityRetrySettings>()
const keywordText = ref(''), message = ref(''), loading = ref(false), saving = ref(false)
async function load() {
  loading.value = true; message.value = ''
  try {
    const value = await api.retrySettings()
    settings.value = value; keywordText.value = value.keywords.join('\n')
  } catch (e) { settings.value = undefined; message.value = error(e) }
  finally { loading.value = false }
}
async function save() {
  if (!settings.value || saving.value || loading.value) return
  const keywords = keywordText.value.split('\n').map(v => v.trim()).filter(Boolean)
  if ((settings.value.enabled && !keywords.length) || keywords.length > 50 || new Set(keywords.map(v => v.toLowerCase())).size !== keywords.length) {
    message.value = l('启用时至少填写一个关键词，最多 50 个，不可重复。', 'Enter at least one keyword when enabled, up to 50 without duplicates.')
    return
  }
  saving.value = true; message.value = ''
  try {
    await api.saveRetrySettings({ ...settings.value, keywords })
    app.showSuccess(l('重试设置已保存', 'Retry settings saved'))
    emit('close')
  } catch (e) { message.value = error(e) }
  finally { saving.value = false }
}
function close() { if (!saving.value) emit('close') }
onMounted(load)
</script>
