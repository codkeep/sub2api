<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0 flex-1">
        <h4 class="text-sm font-semibold text-gray-900 dark:text-gray-100">{{ l('按关键词自动判定', 'Judge by keywords') }}</h4>
        <p class="input-hint">{{ l('从上到下判定，第一条命中生效。仅匹配原始文本（不区分大小写）。命中规则只标记状态，不影响重试或降级。', 'First match wins, top to bottom. Matching is case-insensitive and uses the original text. A matched rule only sets a verdict; it does not change retries or demotion.') }}</p>
      </div>
      <button v-if="format.rules.length" type="button" class="btn btn-secondary btn-sm shrink-0" :disabled="format.rules.length >= 12" @click="addRule"><Icon name="plus" size="sm" aria-hidden="true" />{{ l('添加规则', 'Add rule') }}</button>
    </div>

    <div v-if="!format.rules.length" class="space-y-3 rounded-xl border border-dashed border-gray-300 bg-gray-50/60 p-5 text-center dark:border-dark-600 dark:bg-dark-900/30">
      <p class="text-sm text-gray-600 dark:text-dark-200">{{ l('还没有规则。可从常用状态规则开始，或按自己的返回格式添加。', 'No rules yet. Start with common states or add one for your own response format.') }}</p>
      <div class="flex flex-wrap justify-center gap-2">
        <button type="button" class="btn btn-secondary btn-sm" @click="useExample">{{ l('使用示例规则', 'Use example rules') }}</button>
        <button type="button" class="btn btn-secondary btn-sm" @click="addRule"><Icon name="plus" size="sm" aria-hidden="true" />{{ l('添加规则', 'Add rule') }}</button>
      </div>
    </div>
    <ol v-else class="space-y-3">
      <li v-for="(rule, index) in format.rules" :key="ruleKey(rule)" class="overflow-hidden rounded-xl border border-gray-200 dark:border-dark-700">
        <header class="flex items-center justify-between gap-2 border-b border-gray-100 bg-gray-50/80 px-3.5 py-2 dark:border-dark-700 dark:bg-dark-900/35">
          <div class="flex min-w-0 items-center gap-2">
            <span class="rounded-md border border-gray-200 bg-white px-1.5 py-0.5 text-xs font-semibold tabular-nums text-gray-500 dark:border-dark-600 dark:bg-dark-800 dark:text-dark-200">{{ index + 1 }}</span>
            <QualityVerdictBadge :verdict="{ tone: rule.tone, label: rule.label }" />
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <button type="button" class="btn btn-secondary btn-sm !p-1.5" :disabled="index === 0" :aria-label="l(`上移规则 ${index + 1}`, `Move rule ${index + 1} up`)" :title="l('上移', 'Move up')" @click="move(index, -1)"><Icon name="chevronDown" class="rotate-180" size="sm" aria-hidden="true" /></button>
            <button type="button" class="btn btn-secondary btn-sm !p-1.5" :disabled="index === format.rules.length - 1" :aria-label="l(`下移规则 ${index + 1}`, `Move rule ${index + 1} down`)" :title="l('下移', 'Move down')" @click="move(index, 1)"><Icon name="chevronDown" size="sm" aria-hidden="true" /></button>
            <button type="button" class="btn btn-secondary btn-sm !p-1.5 hover:!text-red-600 dark:hover:!text-red-300" :aria-label="l(`删除规则 ${index + 1}`, `Remove rule ${index + 1}`)" :title="l('删除规则', 'Remove rule')" @click="format.rules.splice(index, 1)"><Icon name="trash" size="sm" aria-hidden="true" /></button>
          </div>
        </header>
        <div class="grid gap-3 p-3.5 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.25fr)]">
          <label class="block min-w-0"><span class="input-label">{{ l('状态名称', 'Status label') }}</span><input v-model="rule.label" class="input" maxlength="80" :placeholder="l('例如：校验码正确', 'e.g. Verification code matched')" /></label>
          <label class="block min-w-0"><span class="input-label">{{ l('状态等级', 'Severity') }}</span><select v-model="rule.tone" class="input"><option v-for="item in tones" :key="item.value" :value="item.value">{{ item.label }}</option></select></label>
          <label class="block min-w-0"><span class="input-label">{{ l('匹配方式', 'Matching') }}</span><select v-model="rule.match" class="input"><option value="any">{{ l('任一关键词', 'Any keyword') }}</option><option value="all">{{ l('全部关键词', 'All keywords') }}</option></select></label>
          <label class="block min-w-0 sm:col-span-3"><span class="input-label">{{ l('关键词（每行一个）', 'Keywords (one per line)') }}</span><textarea :value="rule.keywords.join('\n')" class="input min-h-20 w-full resize-y font-mono text-sm" maxlength="968" :placeholder="keywordExample" @input="changeKeywords(rule, $event)" /></label>
        </div>
      </li>
    </ol>
    <p class="input-hint">{{ placeholderHelp }}</p>
    <div class="grid items-center gap-2 rounded-lg border border-gray-200 bg-gray-50/70 p-3 dark:border-dark-700 dark:bg-dark-900/35 sm:grid-cols-[minmax(0,1fr)_minmax(9rem,12rem)]">
      <div class="min-w-0">
        <label :for="fallbackId" class="text-sm font-medium text-gray-800 dark:text-gray-100">{{ l('规则均未命中时', 'When no rule matches') }}</label>
        <p :id="`${fallbackId}-help`" class="input-hint">
          {{ format.fallback === 'demote' ? l('仅在监测成功获得产出时触发，使用「降级设置」中的默认时长。若同时命中关键词降级规则，则优先使用该规则的专属时长。', 'Applies only when the check returns an output. Uses the default in Demotion settings unless a matching demotion keyword has its own duration.') : l('仅用于已成功获得产出的记录。', 'Applies only when the model returned an output.') }}
          <span v-if="format.fallback === 'demote' && !format.rules.length" class="mt-1 block font-medium text-amber-700 dark:text-amber-300">{{ l('未配置判定规则，所有成功产出都会触发降级。', 'No judgment rules are configured. Every successful output will trigger demotion.') }}</span>
        </p>
      </div>
      <select :id="fallbackId" v-model="format.fallback" :aria-describedby="`${fallbackId}-help`" class="input">
        <option value="">{{ l('不作判定', 'No verdict') }}</option>
        <option v-for="item in tones" :key="item.value" :value="item.value">{{ item.label }}</option>
        <option value="demote">{{ l('自动降级', 'Auto-demote') }}</option>
      </select>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue'
import type { QualityResultFormat, QualityRule, QualityTone } from '@/api/admin/accountQuality'
import Icon from '@/components/icons/Icon.vue'
import QualityVerdictBadge from './QualityVerdictBadge.vue'
import { useQualityUI } from './qualityUI'

const format = defineModel<Required<QualityResultFormat>>({ required: true })
const { l } = useQualityUI()
const fallbackId = `quality-verdict-fallback-${useId()}`
const keywordExample = 'STATUS: PASS\n{{code}}'
const placeholderHelp = computed(() => l('支持 {{code}}、{{model}} 和 {{account_id}}。例如，已在提示词使用 {{code}} 时，可判定返回是否含本次校验码。每条规则最多 8 个关键词。', 'Supports {{code}}, {{model}} and {{account_id}}. If the prompt uses {{code}}, you can check that the output contains that run’s code. Up to 8 keywords per rule.'))
const tones = computed<{ value: QualityTone; label: string }[]>(() => [
  { value: 'pass', label: l('通过', 'Pass') }, { value: 'warning', label: l('警告', 'Warning') }, { value: 'fail', label: l('不通过', 'Fail') },
])
const keys = new WeakMap<QualityRule, number>()
let serial = 0
function ruleKey(rule: QualityRule) {
  if (!keys.has(rule)) keys.set(rule, ++serial)
  return keys.get(rule)!
}
function addRule() {
  if (format.value.rules.length < 12) format.value.rules.push({ label: '', tone: 'pass', match: 'any', keywords: [] })
}
function useExample() {
  format.value.rules = [
    { label: l('不符合要求', 'Requirements not met'), tone: 'fail', match: 'any', keywords: ['STATUS: FAIL'] },
    { label: l('需要人工复核', 'Manual review needed'), tone: 'warning', match: 'any', keywords: ['STATUS: REVIEW'] },
    { label: l('符合要求', 'Meets requirements'), tone: 'pass', match: 'any', keywords: ['STATUS: PASS'] },
  ]
}
function move(index: number, direction: number) {
  const rules = format.value.rules, next = index + direction
  if (next < 0 || next >= rules.length) return
  const [rule] = rules.splice(index, 1)
  rules.splice(next, 0, rule)
}
function changeKeywords(rule: QualityRule, event: Event) {
  rule.keywords = (event.target as HTMLTextAreaElement).value.split(/\r?\n/)
}
</script>
