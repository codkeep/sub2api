<template>
  <BaseDialog :show="true" :title="l('模型测试模板', 'Model test templates')" width="extra-wide" @close="close">
    <QualityNotice v-if="loadError" tone="error">
      {{ loadError }}
      <template #actions><button type="button" class="btn btn-secondary btn-sm" @click="load">{{ l('重试', 'Retry') }}</button></template>
    </QualityNotice>
    <p v-else-if="loading" role="status" class="py-6 text-sm text-gray-500 dark:text-dark-300">{{ l('正在读取模板…', 'Loading templates…') }}</p>
    <div v-else class="grid items-start gap-4 md:grid-cols-[minmax(11rem,14rem)_minmax(0,1fr)]">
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
        <form id="quality-template-form" class="space-y-4" novalidate @submit.prevent="save">
          <fieldset :disabled="saving" class="min-w-0 space-y-4">
            <label class="block"><span class="input-label">{{ l('模板名称', 'Template name') }}</span><input ref="nameInput" v-model.trim="draft.name" class="input" required maxlength="160" /></label>
            <nav :aria-label="l('模板配置', 'Template configuration')" class="grid grid-cols-2 gap-1 rounded-lg border border-gray-200 bg-gray-50 p-1 dark:border-dark-700 dark:bg-dark-900/50 sm:grid-cols-4">
              <button v-for="item in sections" :key="item.id" type="button" class="rounded-md px-2 py-2 text-sm font-medium focus-visible:outline-primary-500" :class="section === item.id ? 'bg-white text-primary-700 shadow-sm dark:bg-dark-700 dark:text-primary-200' : 'text-gray-600 hover:text-gray-900 dark:text-dark-200 dark:hover:text-white'" :aria-pressed="section === item.id" @click="section = item.id">{{ item.label }}</button>
            </nav>

            <div v-if="section === 'prompt'" class="space-y-4">
              <label class="block"><span class="input-label">{{ l('提示词', 'Prompt') }}</span><textarea ref="promptInput" v-model="draft.prompt" class="input min-h-40 w-full resize-y font-mono text-sm" required :maxlength="promptLimit" /></label>
              <div class="space-y-2 border-t border-gray-100 pt-3 dark:border-dark-700">
                <p class="text-xs font-semibold text-gray-800 dark:text-gray-200">{{ l('插入占位符', 'Insert placeholder') }}</p>
                <div class="flex flex-wrap gap-2">
                  <button v-for="item in placeholders" :key="item.token" type="button" class="btn btn-secondary btn-sm flex-wrap gap-1.5" :title="item.label" @click="insertPlaceholder(item.token)"><code class="text-primary-700 dark:text-primary-300">{{ item.token }}</code><span>{{ item.label }}</span></button>
                </div>
                <p class="input-hint">{{ l('已知占位符在发送前替换。兼容大写 CODE 及鹈鹕模板旧写法。', 'Known placeholders are expanded before sending. Uppercase CODE and the legacy pelican syntax still work.') }}</p>
                <p v-if="placeholderMessage" role="status" class="text-xs text-amber-700 dark:text-amber-300">{{ placeholderMessage }}</p>
              </div>
              <QualityNotice>{{ l('ChatGPT 监测使用精简指令，不附加完整 Codex 工作提示词。Token 用量以上游返回为准。', 'ChatGPT monitoring uses short instructions instead of the full Codex working prompt. Token usage is reported by the upstream provider.') }}</QualityNotice>
            </div>
            <div v-if="section === 'display'" class="space-y-3.5">
              <div><h4 class="text-sm font-semibold text-gray-900 dark:text-gray-100">{{ l('选择默认展示方式', 'Choose the default display') }}</h4><p class="input-hint">{{ l('应用到任务卡片、最新结果、批次记录及历史详情。原始文本仍可查看。', 'Used on task cards, latest results, runs and history. Original text stays available.') }}</p></div>
              <div role="group" :aria-label="l('结果展示方式', 'Output display mode')" class="grid gap-2.5 sm:grid-cols-2">
                <label v-for="mode in modes" :key="mode.id" class="flex cursor-pointer items-start gap-2.5 rounded-xl border p-3.5 transition-colors focus-within:ring-2 focus-within:ring-primary-500/30" :class="draft.result_format.display === mode.id ? 'border-primary-500/60 bg-primary-500/[0.06]' : 'border-gray-200 bg-gray-50/50 hover:border-gray-300 dark:border-dark-700 dark:bg-dark-900/30 dark:hover:border-dark-500'">
                  <input v-model="draft.result_format.display" type="radio" name="quality-format-display" :value="mode.id" class="mt-0.5 shrink-0 text-primary-600 focus:ring-primary-500" />
                  <span class="min-w-0"><span class="block text-sm font-semibold text-gray-900 dark:text-gray-100">{{ mode.label }}</span><span class="mt-0.5 block text-xs leading-relaxed text-gray-600 dark:text-dark-300">{{ mode.detail }}</span></span>
                </label>
              </div>
              <QualityNotice>{{ l('图片只预览模型返回的 SVG 或内嵌 PNG、JPEG、WebP、GIF，不会访问外部图片链接。没找到指定格式时保留原文。', 'Previews returned SVG or inline PNG, JPEG, WebP and GIF without fetching external URLs. If the selected format is not found, the original text is retained.') }}</QualityNotice>
            </div>
            <QualityFormatRules v-if="section === 'rules'" v-model="draft.result_format" />
            <QualityTemplateSample v-show="section === 'sample'" :key="draftKey" :format="draft.result_format" />
          </fieldset>
          <p class="border-t border-gray-100 pt-3 text-xs text-gray-500 dark:border-dark-700 dark:text-dark-300">{{ l('改动只影响新加入队列的监测，已排队和历史结果保留当时配置。', 'Changes only affect newly queued runs. Queued and historical results keep their original settings.') }}</p>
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
import { accountQuality as api, type QualityDisplayMode, type QualityResultFormat, type QualityTemplate } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import Icon from '@/components/icons/Icon.vue'
import { useAppStore } from '@/stores/app'
import QualityDialogActions from './QualityDialogActions.vue'
import QualityFormatRules from './QualityFormatRules.vue'
import QualityTemplateSample from './QualityTemplateSample.vue'
import { draftFormat, formatPayload } from './qualityResultFormat'
import QualityNotice from './QualityNotice.vue'
import QualitySection from './QualitySection.vue'
import { useQualityUI } from './qualityUI'

const emit = defineEmits<{ close: [] }>()
const { l, error } = useQualityUI()
const app = useAppStore()
type TemplateDraft = QualityTemplate & { result_format: Required<QualityResultFormat> }
type Section = 'prompt' | 'display' | 'rules' | 'sample'
const templates = ref<QualityTemplate[]>([]), draft = ref<TemplateDraft | null>(null)
const section = ref<Section>('prompt'), draftKey = ref(0)
const sections = computed<{ id: Section; label: string }[]>(() => [
  { id: 'prompt', label: l('提示词', 'Prompt') }, { id: 'display', label: l('结果展示', 'Display') },
  { id: 'rules', label: l('关键词判定', 'Keyword rules') }, { id: 'sample', label: l('样例试跑', 'Try sample') },
])
const modes = computed<{ id: QualityDisplayMode; label: string; detail: string }[]>(() => [
  { id: 'auto', label: l('自动识别', 'Auto detect'), detail: l('优先显示内嵌图片和 SVG，没有图片时显示原文。', 'Show inline images or SVG, otherwise show text.') },
  { id: 'svg', label: l('SVG 预览', 'SVG preview'), detail: l('适合代码块中的图表、图标和鹈鹕测试。', 'For diagrams, icons and the pelican test, including code blocks.') },
  { id: 'image', label: l('栅格图片', 'Raster image'), detail: l('识别模型直接返回的图片或内嵌 Base64 图片。', 'Show model-returned or embedded base64 images.') },
  { id: 'text', label: l('原始文本', 'Original text'), detail: l('不渲染图片，适合检查回答、代码和 JSON。', 'Do not render images; useful for answers, code or JSON.') },
])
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
  draft.value = { ...(t || { id: '', revision: 0, name: '', prompt: '' }), result_format: draftFormat(t?.result_format) }
  section.value = 'prompt'; draftKey.value++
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
  if (new TextEncoder().encode(text).length > promptLimit) {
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
  const encoder = new TextEncoder()
  if (!draft.value.name.trim() || encoder.encode(draft.value.name).length > 160) {
    message.value = l('请输入不超过 160 字节的模板名称。', 'Enter a template name of at most 160 bytes.')
    nameInput.value?.focus()
    return
  }
  if (!draft.value.prompt.trim() || encoder.encode(draft.value.prompt).length > promptLimit) {
    section.value = 'prompt'
    message.value = l('请输入不超过 8192 字节的提示词。', 'Enter a prompt of at most 8192 bytes.')
    void nextTick(() => promptInput.value?.focus())
    return
  }
  saving.value = true
  message.value = ''
  try {
    const t = await api.saveTemplate({ ...draft.value, result_format: formatPayload(draft.value.result_format) })
    templates.value = [...templates.value.filter(v => v.id !== t.id), t].sort((a, b) => a.name.localeCompare(b.name))
    select(t)
    app.showSuccess(l('测试模板已保存', 'Test template saved'))
  } catch (e) { message.value = error(e) }
  finally { saving.value = false }
}
function close() { if (!saving.value) emit('close') }
onMounted(load)
</script>
