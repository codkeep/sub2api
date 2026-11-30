<template>
  <BaseDialog
    :show="true"
    :title="l('监控时间与测试模板', 'Schedule and prompt templates')"
    width="wide"
    @close="close"
  >
    <form id="quality-settings" class="space-y-5" @submit.prevent="save">
      <label class="flex items-center gap-2"
        ><input v-model="draft.enabled" type="checkbox" />{{
          l('启用每日监测', 'Enable daily monitoring')
        }}</label
      >
      <p class="text-sm text-gray-500">
        {{
          l(
            '每次会向符合条件的账号发送真实请求，消耗该账号额度。关闭定时监控会取消尚未开始的定时任务，不影响手动监测。',
            'Each eligible account receives a real, quota-consuming request. Disabling the schedule cancels scheduled probes that have not started; manual probes remain available.',
          )
        }}
      </p>
      <div class="grid gap-3 sm:grid-cols-2">
        <label
          >{{ l('每日时间', 'Daily time')
          }}<input v-model="draft.daily_at" class="input" type="time" required
        /></label>
        <label
          >{{ l('时区（IANA）', 'Time zone (IANA)')
          }}<input
            v-model.trim="draft.zone"
            class="input"
            list="quality-zones"
            required
            maxlength="80"
          /><datalist id="quality-zones">
            <option v-for="z in zones" :key="z">{{ z }}</option>
          </datalist></label
        >
        <label
          >{{ l('请求的文本模型', 'Requested text model')
          }}<input v-model.trim="draft.model" class="input" required maxlength="128"
        /></label>
        <label
          >{{ l('每账号保留的历史数（1–100）', 'History per account (1–100)')
          }}<input
            v-model.number="draft.keep_count"
            class="input"
            type="number"
            required
            min="1"
            max="100"
        /></label>
      </div>
      <div class="border-t pt-4 dark:border-dark-700">
        <label
          >{{ l('监控使用的模板', 'Active probe template')
          }}<select v-model="draft.active_template" class="input">
            <option v-for="t in draft.templates" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select></label
        >
        <div class="my-2 flex gap-3">
          <button
            type="button"
            class="btn btn-secondary"
            :disabled="draft.templates.length >= 32"
            @click="add"
          >
            {{ l('新建模板', 'New template') }}</button
          ><button
            type="button"
            class="btn btn-secondary"
            :disabled="draft.templates.length <= 1"
            @click="remove"
          >
            {{ l('删除所选模板', 'Delete selected template') }}
          </button>
        </div>
        <div v-if="selected" class="space-y-2">
          <label
            >{{ l('模板名称', 'Template name')
            }}<input v-model.trim="selected.name" class="input" required maxlength="80" /></label
          ><label
            >{{ l('提示词', 'Prompt')
            }}<textarea v-model="selected.prompt" class="input min-h-28" rows="4" required />
          </label>
        </div>
        <p
          class="mt-2 text-xs text-gray-500"
          v-text="
            l(
              '每次请求前，系统把 {{CODE}} 或预设中的整段括号替换为同一组 8 位随机大写字母；不需要校验码的模板可不写占位符。',
              'Before sending, {{CODE}} or the preset parenthetical placeholder is replaced with eight random uppercase letters. Omit it for prompts without a code.',
            )
          "
        />
      </div>
      <p v-if="message" role="alert" class="text-sm text-red-600">{{ message }}</p>
    </form>
    <template #footer
      ><button class="btn btn-secondary" :disabled="busy" @click="close">
        {{ l('取消', 'Cancel') }}</button
      ><button class="btn btn-primary" type="submit" form="quality-settings" :disabled="busy">
        {{ l('保存设置', 'Save settings') }}
      </button></template
    >
  </BaseDialog>
</template>
<script setup lang="ts">
import { computed, ref } from 'vue'
import BaseDialog from '@/components/common/BaseDialog.vue'
import { accountQuality, type QualitySettings } from '@/api/admin/accountQuality'
import { useQualityUI } from './qualityUI'
const props = defineProps<{ settings: QualitySettings }>()
const emit = defineEmits<{ close: []; saved: [QualitySettings] }>()
const { l, error } = useQualityUI()
const draft = ref<QualitySettings>(JSON.parse(JSON.stringify(props.settings)))
const message = ref(''),
  busy = ref(false)
const zones = [
  ...new Set([
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    'Asia/Hong_Kong',
    'Asia/Shanghai',
    'UTC',
    'America/New_York',
    'Europe/London',
  ]),
]
const selected = computed(() => draft.value.templates.find((t) => t.id === draft.value.active_template))
function add() {
  const id = `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  draft.value.templates.push({ id, name: l('新模板', 'New template'), prompt: '' })
  draft.value.active_template = id
}
function remove() {
  if (draft.value.templates.length <= 1) return
  draft.value.templates = draft.value.templates.filter((t) => t.id !== draft.value.active_template)
  draft.value.active_template = draft.value.templates[0].id
}
function close() {
  if (!busy.value) emit('close')
}
async function save() {
  if (busy.value) return
  if (
    draft.value.keep_count < props.settings.keep_count &&
    !window.confirm(
      l(
        '将立即删除超出新保留数量的历史记录，继续吗？',
        'Old results above the new limit will be permanently deleted. Continue?',
      ),
    )
  )
    return
  busy.value = true
  message.value = ''
  try {
    emit('saved', await accountQuality.save(draft.value))
  } catch (e) {
    message.value = error(e)
  } finally {
    busy.value = false
  }
}
</script>
