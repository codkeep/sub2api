<template>
  <BaseDialog :show="true" :title="l('重试设置', 'Retry settings')" width="wide" @close="close">
    <p v-if="loading" class="text-sm text-gray-500 dark:text-dark-300">{{ l('正在读取设置…', 'Loading settings…') }}</p>
    <p v-else-if="!settings" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ message }}</p>
    <form v-else id="quality-retry-settings" class="space-y-4" @submit.prevent="save">
      <div class="flex items-center justify-between gap-4 rounded-xl border border-gray-200 p-4 dark:border-dark-700">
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
        <textarea v-model="keywordText" class="input min-h-28" maxlength="25650" placeholder="Gateway Timeout" :disabled="saving" />
        <span class="input-hint mt-1 block">{{ l('仅匹配失败原因，不区分大小写；任一关键词命中即重试，最多 50 个。', 'Only failure reasons are matched. A case-insensitive substring match on any of up to 50 keywords triggers a retry.') }}</span>
      </label>
      <p v-if="message" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ message }}</p>
    </form>
    <template #footer>
      <div class="flex justify-end gap-2">
        <button v-if="message && !loading" type="button" class="btn btn-secondary mr-auto" :disabled="saving" @click="load">{{ l('重新读取', 'Reload') }}</button>
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="close">{{ l('关闭', 'Close') }}</button>
        <button v-if="settings" form="quality-retry-settings" type="submit" class="btn btn-primary" :disabled="saving || loading">{{ saving ? l('保存中…', 'Saving…') : l('保存设置', 'Save settings') }}</button>
      </div>
    </template>
  </BaseDialog>
</template>
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { accountQuality as api, type QualityRetrySettings } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import Toggle from '@/components/common/Toggle.vue'
import { useAppStore } from '@/stores/app'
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
