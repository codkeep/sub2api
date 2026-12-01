<template>
  <BaseDialog :show="true" :title="l('降级设置', 'Demotion settings')" width="wide" @close="close">
    <p v-if="loading" class="text-sm text-gray-500 dark:text-dark-300">{{ l('正在读取设置…', 'Loading settings…') }}</p>
    <div v-else-if="!settings" class="space-y-3">
      <p role="alert" class="text-sm text-red-600 dark:text-red-400">{{ message }}</p>
      <button type="button" class="btn btn-secondary btn-sm" @click="load">{{ l('重新读取', 'Reload') }}</button>
    </div>
    <form v-else id="quality-demotion-settings" class="space-y-5" @submit.prevent="save">
      <div class="rounded-xl border border-gray-200 p-4 dark:border-dark-700">
        <label for="quality-default-demotion" class="input-label">{{ l('默认降级时长（分钟）', 'Default demotion duration (minutes)') }}</label>
        <input id="quality-default-demotion" v-model.number="settings.default_minutes" type="number" min="1" max="43200" required class="input max-w-56" :disabled="saving" />
        <p class="input-hint mt-2">{{ l('手动降级和未指定时长的关键词规则使用此设置。到期自动恢复基础优先级。', 'Used for manual demotions and rules without their own duration. Base priority returns after expiry.') }}</p>
      </div>
      <section class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <label class="flex items-center gap-2 text-sm font-semibold">
            <input v-model="settings.auto_enabled" type="checkbox" class="checkbox" :disabled="saving" />
            {{ l('启用关键词自动降级', 'Enable keyword-based demotion') }}
          </label>
          <button type="button" class="btn btn-secondary btn-sm" :disabled="saving || rules.length >= 50" @click="addRule">{{ l('添加关键词', 'Add keyword') }}</button>
        </div>
        <p class="input-hint">{{ l('仅匹配质量监控收到的模型文本或上游错误，不区分大小写，按包含关键词匹配。多条命中时，单独设置时长的规则优先，同优先级按列表顺序取第一条。', 'Matches literal substrings in monitored model text or upstream errors, case-insensitively. Rules with a custom duration take priority; ties use the first listed rule.') }}</p>
        <p v-if="!rules.length" class="rounded-lg border border-dashed border-gray-200 p-4 text-sm text-gray-500 dark:border-dark-700 dark:text-dark-300">{{ l('暂无规则。添加关键词后才能开启自动降级。', 'No rules. Add a keyword before enabling automatic demotion.') }}</p>
        <div v-for="(rule, index) in rules" :key="rule.id" class="grid items-end gap-2 rounded-xl border border-gray-200 p-3 dark:border-dark-700 sm:grid-cols-[minmax(0,1fr)_9rem_auto]">
          <label class="min-w-0">
            <span class="input-label">{{ l(`关键词 ${index + 1}`, `Keyword ${index + 1}`) }}</span>
            <input v-model.trim="rule.keyword" class="input" required maxlength="240" :disabled="saving" />
          </label>
          <label>
            <span class="input-label">{{ l('时长（分钟）', 'Duration (min)') }}</span>
            <input v-model.number="rule.minutes" class="input" type="number" min="1" max="43200" :placeholder="l('使用默认', 'Use default')" :disabled="saving" />
          </label>
          <button type="button" class="btn btn-secondary" :disabled="saving" @click="rules.splice(index, 1)">{{ l('移除', 'Remove') }}</button>
        </div>
        <p class="input-hint">{{ l('已降级的账号不会因命中较短的规则而提前恢复；修改设置也不会改变已生效的恢复时间。', 'A shorter rule will not end an existing demotion early. Changing settings does not modify existing recovery times.') }}</p>
      </section>
      <p v-if="message" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ message }}</p>
    </form>
    <template #footer>
      <div class="flex justify-end gap-2">
        <button v-if="settings && message" type="button" class="btn btn-secondary mr-auto" :disabled="saving" @click="load">{{ l('重新读取', 'Reload') }}</button>
        <button type="button" class="btn btn-secondary" :disabled="saving" @click="close">{{ l('关闭', 'Close') }}</button>
        <button v-if="settings" form="quality-demotion-settings" type="submit" class="btn btn-primary" :disabled="saving || loading">{{ saving ? l('保存中…', 'Saving…') : l('保存设置', 'Save settings') }}</button>
      </div>
    </template>
  </BaseDialog>
</template>
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { accountQuality as api, type QualityDemotionSettings } from '@/api/admin/accountQuality'
import BaseDialog from '@/components/common/BaseDialog.vue'
import { useAppStore } from '@/stores/app'
import { useQualityUI } from './qualityUI'

const emit = defineEmits<{ close: [] }>()
const { l, error } = useQualityUI()
const app = useAppStore()
const settings = ref<QualityDemotionSettings | null>(null)
const rules = ref<{ id: number; keyword: string; minutes: number | '' }[]>([])
const loading = ref(false), saving = ref(false), message = ref('')
let nextId = 0
function addRule() { rules.value.push({ id: ++nextId, keyword: '', minutes: '' }) }
function setDraft(value: QualityDemotionSettings) {
  settings.value = value
  rules.value = value.rules.map(r => ({ id: ++nextId, keyword: r.keyword, minutes: r.minutes ?? '' }))
}
async function load() {
  loading.value = true; message.value = ''
  try { setDraft(await api.demotionSettings()) }
  catch (e) { message.value = error(e) }
  finally { loading.value = false }
}
async function save() {
  if (!settings.value || saving.value || loading.value) return
  saving.value = true; message.value = ''
  try {
    setDraft(await api.saveDemotionSettings({ ...settings.value, rules: rules.value.map(r => ({ keyword: r.keyword, minutes: r.minutes === '' ? null : r.minutes })) }))
    app.showSuccess(l('降级设置已保存', 'Demotion settings saved'))
    emit('close')
  } catch (e) { message.value = error(e) }
  finally { saving.value = false }
}
function close() { if (!saving.value) emit('close') }
onMounted(load)
</script>
