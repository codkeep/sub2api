<template>
  <BaseDialog :show="true" :title="l('模型测试模板', 'Model test templates')" width="wide" @close="close">
    <div class="grid gap-4 sm:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)]">
      <aside class="space-y-2 border-gray-200 dark:border-dark-700 sm:border-r sm:pr-4">
        <button type="button" class="btn btn-secondary w-full" :disabled="loading || saving || !!loadError" @click="select()">
          <Icon name="plus" size="sm" class="mr-1.5" />{{ l('添加模板', 'Add template') }}
        </button>
        <div class="max-h-44 space-y-1 overflow-y-auto sm:max-h-[55vh]">
          <button v-for="t in templates" :key="t.id" type="button" class="block w-full rounded-lg px-3 py-2 text-left text-sm" :class="draft?.id === t.id ? 'bg-primary-50 font-medium text-primary-700 dark:bg-primary-900/20 dark:text-primary-300' : 'hover:bg-gray-100 dark:hover:bg-dark-700'" :disabled="saving" @click="select(t)">{{ t.name }}</button>
        </div>
      </aside>
      <div v-if="loadError" class="space-y-3">
        <p role="alert" class="text-sm text-red-600 dark:text-red-400">{{ loadError }}</p>
        <button type="button" class="btn btn-secondary" @click="load">{{ l('重试', 'Retry') }}</button>
      </div>
      <p v-else-if="loading" class="text-sm text-gray-500">{{ l('正在读取模板…', 'Loading templates…') }}</p>
      <form v-else-if="draft" id="quality-template-form" class="min-w-0 space-y-4" @submit.prevent="save">
        <p class="font-semibold text-gray-900 dark:text-gray-100">{{ draft.id ? l('编辑模板', 'Edit template') : l('新建模板', 'New template') }}</p>
        <label><span class="input-label">{{ l('模板名称', 'Template name') }}</span><input v-model.trim="draft.name" class="input" required maxlength="160" /></label>
        <label><span class="input-label">{{ l('提示词', 'Prompt') }}</span><textarea v-model="draft.prompt" class="input min-h-36 w-full font-mono text-sm" required maxlength="8192" /></label>
        <div class="space-y-2">
          <p class="input-hint">{{ l('点击插入占位符。发送前自动替换已知变量；未知占位符保持原样。也兼容大写 CODE 与鹈鹕模板旧写法。', 'Click a placeholder to insert it. Known variables are expanded before sending; unknown variables are left intact. Uppercase CODE and the legacy pelican syntax still work.') }}</p>
          <div class="flex flex-wrap gap-2">
            <button v-for="item in placeholders" :key="item.token" type="button" class="btn btn-secondary btn-sm gap-1.5" :disabled="saving" @click="draft.prompt += item.token"><code>{{ item.token }}</code><span>{{ item.label }}</span></button>
          </div>
          <p class="input-hint">{{ l('提示词及替换值会发送给上游模型。编辑模板不会改变已入队或已结束的历史快照。', 'The prompt and expanded values are sent upstream. Edits do not change queued or historical snapshots.') }}</p>
          <p class="input-hint">{{ l('ChatGPT 监测使用精简指令，不加载完整的 Codex 工作提示词。Token 用量以上游返回为准。', 'ChatGPT monitoring uses short instructions instead of the full Codex working prompt. Token usage is reported by the upstream provider.') }}</p>
        </div>
        <p v-if="message" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ message }}</p>
      </form>
    </div>
    <template #footer>
      <div class="flex justify-end gap-3">
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="close">{{ l('关闭', 'Close') }}</button>
        <button v-if="draft && !loadError" type="submit" form="quality-template-form" class="btn btn-primary" :disabled="saving || loading">{{ saving ? l('保存中…', 'Saving…') : l('保存模板', 'Save template') }}</button>
      </div>
    </template>
  </BaseDialog>
</template>
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { accountQuality as api, type QualityTemplate } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import Icon from '@/components/icons/Icon.vue'
import { useAppStore } from '@/stores/app'
import { useQualityUI } from './qualityUI'

const emit = defineEmits<{ close: [] }>()
const { l, error } = useQualityUI()
const app = useAppStore()
const templates = ref<QualityTemplate[]>([]), draft = ref<QualityTemplate | null>(null)
const loading = ref(false), saving = ref(false), loadError = ref(''), message = ref('')
const placeholders = computed(() => [
  { token: '{{code}}', label: l('随机 8 位大写字母', '8 random uppercase letters') },
  { token: '{{model}}', label: l('测试模型', 'Test model') },
  { token: '{{account_id}}', label: l('账号 ID', 'Account ID') },
])
function select(t?: QualityTemplate) {
  message.value = ''
  draft.value = t ? { ...t } : { id: '', revision: 0, name: '', prompt: '' }
}
async function load() {
  loading.value = true
  loadError.value = ''
  try { templates.value = await api.templates(); select(templates.value[0]) }
  catch (e) { loadError.value = error(e) }
  finally { loading.value = false }
}
async function save() {
  if (saving.value || !draft.value) return
  saving.value = true
  message.value = ''
  try {
    const t = await api.saveTemplate(draft.value)
    templates.value = [...templates.value.filter(v => v.id !== t.id), t].sort((a, b) => a.name.localeCompare(b.name))
    select(t)
    app.showSuccess(l('测试模板已保存', 'Test template saved'))
  } catch (e) { message.value = error(e) }
  finally { saving.value = false }
}
function close() { if (!saving.value) emit('close') }
onMounted(load)
</script>
