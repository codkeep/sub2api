<template>
  <div class="space-y-3.5">
    <div>
      <h4 class="text-sm font-semibold text-gray-900 dark:text-gray-100">{{ l('用样例检查展示和判定', 'Try display and judgment with a sample') }}</h4>
      <p class="input-hint">{{ l('粘贴一次真实的模型产出，或载入示例。使用当前未保存配置，不调用模型、不消耗额度。', 'Paste a model response or load an example. Uses the current draft without calling a model or using quota.') }}</p>
    </div>
    <div class="grid items-start gap-3 lg:grid-cols-2">
      <div class="min-w-0 space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label :for="sampleID" class="text-xs font-semibold text-gray-700 dark:text-gray-200">{{ l('样例原文', 'Sample output') }}</label>
          <div class="flex flex-wrap gap-1.5">
            <button type="button" class="btn btn-secondary btn-sm" @click="sample = textExample">{{ l('文本示例', 'Text example') }}</button>
            <button type="button" class="btn btn-secondary btn-sm" @click="sample = svgExample">{{ l('SVG 示例', 'SVG example') }}</button>
          </div>
        </div>
        <textarea :id="sampleID" v-model="sample" class="input min-h-40 w-full resize-y font-mono text-xs" maxlength="131072" :placeholder="l('在这里粘贴模型的原始输出…', 'Paste the original model output here…')" />
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs tabular-nums text-gray-500 dark:text-dark-300">{{ byteCount.toLocaleString() }} / 131,072 B</span>
          <button type="button" class="btn btn-primary btn-sm" :disabled="busy || !sample.trim() || byteCount > 131072" @click="run"><Icon name="play" size="xs" aria-hidden="true" />{{ busy ? l('判定中…', 'Evaluating…') : l('试跑样例', 'Run sample') }}</button>
        </div>
      </div>
      <QualitySection :title="l('预览结果', 'Preview result')" icon="eye" flush aria-live="polite">
        <div v-if="result" class="min-w-0 space-y-2 p-3">
          <div class="flex flex-wrap items-center gap-2 text-xs text-gray-600 dark:text-dark-200">
            <span v-if="result.verdict.tone">{{ l('模板判定', 'Verdict') }}</span><QualityVerdictBadge :verdict="result.verdict" />
            <span v-if="!result.verdict.tone" class="badge badge-gray">{{ l('未作判定', 'No verdict') }}</span>
          </div>
          <p v-if="result.verdict.matched_keywords?.length" class="[overflow-wrap:anywhere] text-xs text-gray-600 dark:text-dark-200">{{ l('命中：', 'Matched: ') }}<code>{{ result.verdict.matched_keywords.join(' / ') }}</code></p>
          <p v-else-if="result.verdict.fallback" class="text-xs text-gray-600 dark:text-dark-200">{{ result.verdict.demote ? l('实际监测时会触发降级；样例试跑不会修改任何账号。', 'A live check would trigger demotion. This sample does not change any account.') : l('未命中规则，使用默认状态。', 'No rule matched; the fallback was used.') }}</p>
          <div class="overflow-hidden rounded-lg border border-gray-200 dark:border-dark-700">
            <QualityPreview v-if="imageKind" :output="imageKind === 'svg' ? sample : result.image || ''" :kind="imageKind" />
            <pre v-else class="max-h-48 overflow-auto whitespace-pre-wrap p-3 font-mono text-xs text-gray-700 [overflow-wrap:anywhere] dark:text-dark-200">{{ sample }}</pre>
          </div>
          <p v-if="!imageKind && (format.display === 'svg' || format.display === 'image')" class="text-xs text-amber-700 dark:text-amber-300">{{ l('未找到指定类型的图片，回退到原始文本。', 'No image of the selected type was found. Showing original text.') }}</p>
        </div>
        <div v-else-if="message" class="p-3"><QualityNotice tone="error">{{ message }}</QualityNotice></div>
        <p v-else class="p-5 text-sm text-gray-500 dark:text-dark-300">{{ busy ? l('正在生成预览…', 'Preparing preview…') : l('试跑后将在这里看到展示效果及规则命中结果。', 'Run the sample to see how it displays and which rule matches.') }}</p>
      </QualitySection>
    </div>
    <p class="input-hint">{{ l('试跑占位值：校验码 ABCDEFGH，模型 demo-model，账号 ID 123。', 'Sample placeholders: code ABCDEFGH, model demo-model, account ID 123.') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import { accountQuality as api, type QualityResultFormat, type QualitySampleResult } from '@/api/admin/accountQuality'
import Icon from '@/components/icons/Icon.vue'
import QualityNotice from './QualityNotice.vue'
import QualityPreview from './QualityPreview.vue'
import QualitySection from './QualitySection.vue'
import QualityVerdictBadge from './QualityVerdictBadge.vue'
import { formatPayload } from './qualityResultFormat'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ format: Required<QualityResultFormat> }>()
const { l, error } = useQualityUI()
const sampleID = `quality-sample-${useId()}`
const sample = ref(''), busy = ref(false), message = ref(''), result = shallowRef<QualitySampleResult>()
const byteCount = computed(() => new TextEncoder().encode(sample.value).length)
const imageKind = computed(() => result.value?.kind === 'svg' || result.value?.kind === 'image' ? result.value.kind : undefined)
const textExample = 'STATUS: PASS\nCODE: ABCDEFGH'
const svgExample = `<svg viewBox="0 0 320 132" xmlns="http://www.w3.org/2000/svg">
  <rect width="320" height="132" rx="16" fill="#14354a"/>
  <circle cx="49" cy="57" r="17" fill="#34d399"/>
  <path d="m41 57 6 6 10-12" fill="none" stroke="#14354a" stroke-width="3"/>
  <text x="78" y="63" fill="#fff" font-family="sans-serif" font-size="19">STATUS: PASS</text>
  <text x="286" y="104" text-anchor="end" fill="#b3ccd8" font-family="monospace" font-size="15">ABCDEFGH</text>
</svg>`
let request: AbortController | undefined
function invalidate() {
  request?.abort()
  request = undefined
  result.value = undefined
  message.value = ''
  busy.value = false
}
watch([sample, () => props.format], invalidate, { deep: true })
onBeforeUnmount(invalidate)
async function run() {
  if (busy.value || !sample.value.trim() || byteCount.value > 131072) return
  const controller = new AbortController()
  request = controller
  busy.value = true
  message.value = ''
  try {
    const value = await api.previewTemplate(formatPayload(props.format), sample.value, controller.signal)
    if (!controller.signal.aborted) result.value = value
  } catch (e) {
    if (!controller.signal.aborted) message.value = error(e)
  } finally {
    if (request === controller) { request = undefined; busy.value = false }
  }
}
</script>
