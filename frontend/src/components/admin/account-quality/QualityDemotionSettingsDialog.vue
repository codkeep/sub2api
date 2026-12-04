<template>
  <BaseDialog :show="true" :title="l('降级设置', 'Demotion settings')" width="wide" @close="close">
    <p v-if="loading" role="status" class="py-6 text-sm text-gray-500 dark:text-dark-300">{{ l('正在读取设置…', 'Loading settings…') }}</p>
    <QualityNotice v-else-if="!settings" tone="error">{{ message }}</QualityNotice>
    <form v-else id="quality-demotion-settings" class="space-y-5" @submit.prevent="save">
      <QualitySection :title="l('默认恢复时间', 'Default recovery window')" icon="clock">
        <label for="quality-default-demotion" class="input-label">{{ l('默认降级时长（分钟）', 'Default demotion duration (minutes)') }}</label>
        <input id="quality-default-demotion" v-model.number="settings.default_minutes" type="number" min="1" max="43200" required class="input max-w-56" :disabled="saving" />
        <p class="input-hint mt-2">{{ l('手动降级、模板未命中降级和未指定时长的关键词规则使用此设置。到期自动恢复基础优先级。', 'Used for manual demotions, template fallback demotions and keyword rules without their own duration. Base priority returns after expiry.') }}</p>
      </QualitySection>
      <QualitySection :title="l('关键词自动降级', 'Keyword-based demotion')" :description="l('规则适用于所有监测任务。', 'Rules apply to all monitoring tasks.')">
        <div class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-gray-50 p-3 dark:bg-dark-900/40">
            <p id="quality-demotion-auto-label" class="text-sm font-semibold">{{ l('启用关键词自动降级', 'Enable keyword-based demotion') }}</p>
            <Toggle v-model="settings.auto_enabled" :disabled="saving" aria-labelledby="quality-demotion-auto-label" />
          </div>
          <p class="input-hint">{{ l('仅匹配质量监控收到的模型文本或上游错误，不区分大小写，按包含关键词匹配。多条命中时，单独设置时长的规则优先，同优先级按列表顺序取第一条。', 'Matches literal substrings in monitored model text or upstream errors, case-insensitively. Rules with a custom duration take priority; ties use the first listed rule.') }}</p>
          <div class="flex flex-wrap items-center justify-between gap-2">
            <p class="text-xs font-semibold text-gray-700 dark:text-gray-200">{{ l(`关键词 · ${rules.length} / 50`, `Keywords · ${rules.length} / 50`) }}</p>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="saving || rules.length >= 50" @click="addRule">{{ l('添加关键词', 'Add keyword') }}</button>
          </div>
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
        </div>
      </QualitySection>
    </form>
    <template #footer>
      <QualityDialogActions :form="settings ? 'quality-demotion-settings' : undefined" :save-label="l('保存设置', 'Save settings')" :busy="saving" :error-message="settings ? message : undefined" :disabled="loading" :retry="!!message && !loading" @close="close" @retry="load" />
    </template>
  </BaseDialog>
</template>
<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { accountQuality as api, type QualityDemotionSettings } from '@/api/admin/accountQuality'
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
