<template>
  <BaseDialog :show="true" :title="l('模型测试模板', 'Model test templates')" width="extra-wide" @close="close">
    <QualityNotice v-if="loadError" tone="error">
      {{ loadError }}
      <template #actions><button type="button" class="btn btn-secondary btn-sm" @click="load">{{ l('重试', 'Retry') }}</button></template>
    </QualityNotice>
    <p v-else-if="loading" role="status" class="py-6 text-sm text-gray-500 dark:text-dark-300">{{ l('正在读取模板…', 'Loading templates…') }}</p>
    <div v-else class="grid items-start gap-4 md:grid-cols-[minmax(12rem,15rem)_minmax(0,1fr)]">
      <QualitySection :title="l('模板库', 'Template library')" :description="l(`${templates.length} 个已保存模板`, `${templates.length} saved templates`)" flush>
        <div class="space-y-1 p-2.5">
          <button type="button" class="btn btn-secondary w-full justify-start" :disabled="saving" @click="newTemplate">
            <Icon name="plus" size="sm" aria-hidden="true" />{{ l('新建模板', 'New template') }}
          </button>
          <nav v-if="templates.length" :aria-label="l('已保存模板', 'Saved templates')" class="max-h-44 space-y-1 overflow-y-auto overscroll-contain py-1 md:max-h-[50vh]">
            <button v-for="template in templates" :key="template.id" type="button" class="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left text-sm focus-visible:outline-primary-500" :class="draft?.id === template.id ? 'bg-primary-50 font-semibold text-primary-700 dark:bg-primary-900/25 dark:text-primary-300' : 'text-gray-700 hover:bg-gray-100 dark:text-dark-200 dark:hover:bg-dark-700'" :aria-current="draft?.id === template.id ? true : undefined" :disabled="saving" @click="select(template)">
              <span class="min-w-0 [overflow-wrap:anywhere]">{{ template.name }}</span>
              <Icon v-if="draft?.id === template.id" name="check" size="sm" class="shrink-0" aria-hidden="true" />
            </button>
          </nav>
        </div>
      </QualitySection>
      <QualitySection v-if="draft" :title="draft.id ? l('编辑模板', 'Edit template') : l('新建模板', 'New template')" icon="edit">
        <form id="quality-template-form" class="space-y-4" @submit.prevent="save">
          <label class="block"><span class="input-label">{{ l('模板名称', 'Template name') }}</span><input ref="nameInput" v-model.trim="draft.name" class="input" :disabled="saving" required maxlength="160" /></label>
          <label class="block"><span class="input-label">{{ l('提示词', 'Prompt') }}</span><textarea ref="promptInput" v-model="draft.prompt" class="input min-h-48 w-full resize-y font-mono text-sm" :disabled="saving" required :maxlength="promptLimit" /></label>
          <div class="space-y-2 border-t border-gray-100 pt-3 dark:border-dark-700">
            <p class="text-xs font-semibold text-gray-800 dark:text-gray-200">{{ l('插入占位符', 'Insert placeholder') }}</p>
            <div class="flex flex-wrap gap-2">
              <button v-for="item in placeholders" :key="item.token" type="button" class="btn btn-secondary btn-sm flex-wrap gap-1.5" :title="item.label" :disabled="saving" @click="insertPlaceholder(item.token)"><code class="text-primary-700 dark:text-primary-300">{{ item.token }}</code><span>{{ item.label }}</span></button>
            </div>
            <p class="input-hint">{{ l('已知占位符在发送前替换，未知占位符保留原样。兼容大写 CODE 及鹈鹕模板旧写法。', 'Known placeholders are expanded before sending; unknown placeholders are left intact. Uppercase CODE and the legacy pelican syntax still work.') }}</p>
            <p v-if="placeholderMessage" role="status" class="text-xs text-amber-700 dark:text-amber-300">{{ placeholderMessage }}</p>
          </div>
          <QualityNotice>
            <p>{{ l('提示词和替换值将发送给上游。改动不影响已入队或已结束任务的历史快照。', 'Prompts and expanded values are sent upstream. Edits do not change queued or historical snapshots.') }}</p>
            <p class="mt-1">{{ l('ChatGPT 监测使用精简指令，不附加完整 Codex 工作提示词。Token 用量以上游返回为准。', 'ChatGPT monitoring uses short instructions instead of the full Codex working prompt. Token usage is reported by the upstream provider.') }}</p>
          </QualityNotice>
        </form>
      </QualitySection>
    </div>
    <template #footer>
      <QualityDialogActions :form="draft && !loadError ? 'quality-template-form' : undefined" :save-label="l('保存模板', 'Save template')" :busy="saving" :error-message="message" :disabled="loading" @close="close" />
    </template>
  </BaseDialog>
</template>
<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import { accountQuality as api, type QualityTemplate } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import Icon from '@/components/icons/Icon.vue'
import { useAppStore } from '@/stores/app'
import QualityDialogActions from './QualityDialogActions.vue'
import QualityNotice from './QualityNotice.vue'
import QualitySection from './QualitySection.vue'
import { useQualityUI } from './qualityUI'

const emit = defineEmits<{ close: [] }>()
const { l, error } = useQualityUI()
const app = useAppStore()
const templates = ref<QualityTemplate[]>([]), draft = ref<QualityTemplate | null>(null)
const loading = ref(false), saving = ref(false), loadError = ref(''), message = ref('')
const nameInput = ref<HTMLInputElement>(), promptInput = ref<HTMLTextAreaElement>()
const promptLimit = 8192
const placeholderMessage = ref('')
const placeholders = computed(() => [
  { token: '{{code}}', label: l('随机 8 位大写字母', '8 random uppercase letters') },
  { token: '{{model}}', label: l('测试模型', 'Test model') },
  { token: '{{account_id}}', label: l('账号 ID', 'Account ID') },
])
function select(t?: QualityTemplate) {
  message.value = ''; placeholderMessage.value = ''
  draft.value = t ? { ...t } : { id: '', revision: 0, name: '', prompt: '' }
}
function newTemplate() {
  select()
  void nextTick(() => nameInput.value?.focus())
}
function insertPlaceholder(token: string) {
  const field = promptInput.value
  if (!field || !draft.value || saving.value) return
  const { selectionStart, selectionEnd } = field
  const text = draft.value.prompt.slice(0, selectionStart) + token + draft.value.prompt.slice(selectionEnd)
  placeholderMessage.value = ''
  if (text.length > promptLimit) {
    placeholderMessage.value = l('插入后会超过提示词长度上限，请先缩短提示词。', 'This placeholder would exceed the prompt length limit. Shorten the prompt first.')
    return
  }
  draft.value.prompt = text
  void nextTick(() => {
    field.focus()
    field.setSelectionRange(selectionStart + token.length, selectionStart + token.length)
  })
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
