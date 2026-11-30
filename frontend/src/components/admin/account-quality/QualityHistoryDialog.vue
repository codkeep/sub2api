<template>
  <BaseDialog
    :show="true"
    :title="`${account.name} · ${l('监测历史', 'Probe history')}`"
    width="extra-wide"
    @close="$emit('close')"
  >
    <p v-if="message" role="alert" class="mb-3 text-sm text-red-600">
      {{ message }} <button class="underline" @click="refresh(true)">{{ l('重试', 'Retry') }}</button>
    </p>
    <p v-if="!records.length" class="p-4 text-gray-500">
      {{ loading ? l('正在读取…', 'Loading…') : l('还没有监测记录。', 'No probe history yet.') }}
    </p>
    <div v-else class="grid gap-4 md:grid-cols-[minmax(12rem,15rem)_minmax(0,1fr)]">
      <nav
        class="max-h-60 space-y-1 overflow-y-auto md:max-h-[65vh]"
        :aria-label="l('历史记录', 'Probe history')"
      >
        <button
          v-for="r in records"
          :key="r.id"
          class="block w-full rounded-lg border p-2 text-left text-sm dark:border-dark-700"
          :class="chosen === r.id && 'border-primary-500 bg-primary-50 dark:bg-dark-700'"
          @click="choose(r.id)"
        >
          <strong>{{ r.template }}</strong
          ><span class="block">{{ status(r.status) }}</span
          ><small>{{ date(r.queued_at) }}</small>
        </button>
      </nav>
      <section v-if="detail" class="min-w-0 space-y-3">
        <div class="text-sm">
          <strong>{{ detail.model }}</strong> ·
          {{ detail.source === 'manual' ? l('手动', 'Manual') : l('定时', 'Scheduled') }} ·
          {{ status(detail.status) }}
          <div class="text-gray-500">{{ date(detail.started_at) }} → {{ date(detail.finished_at) }}</div>
        </div>
        <div v-if="detail.code" class="rounded-lg bg-gray-100 p-3 text-sm dark:bg-dark-700">
          {{ l('本次预期校验码', 'Expected verification code') }}
          <strong class="font-mono tracking-widest">{{ detail.code }}</strong>
          <div>
            {{
              l(
                '请对照图像右下角可见文字。请求完成不代表画面质量合格。',
                'Compare with the visible text in the lower-right corner. Completion is not a quality verdict.',
              )
            }}
          </div>
        </div>
        <p
          v-if="detail.note"
          class="whitespace-pre-wrap break-words text-sm text-amber-700 dark:text-amber-300"
        >
          {{ detail.note }}
        </p>
        <QualityPreview v-if="detail.output" :output="detail.output" />
        <details :key="`p-${detail.id}`">
          <summary>
            {{
              detail.status === 'queued'
                ? l('待发送模板', 'Queued template')
                : l('本次提示词', 'Probe prompt')
            }}
          </summary>
          <pre class="quality-text">{{ detail.prompt }}</pre>
        </details>
        <details v-if="detail.output" :key="detail.id" :open="!/<svg[\s>]/i.test(detail.output)">
          <summary>{{ l('模型原始输出', 'Original model output') }}</summary>
          <pre class="quality-text">{{ detail.output }}</pre>
        </details>
      </section>
    </div>
  </BaseDialog>
</template>
<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import BaseDialog from '@/components/common/BaseDialog.vue'
import {
  accountQuality as api,
  type QualityAccount,
  type QualityResult,
} from '@/api/admin/accountQuality'
import QualityPreview from './QualityPreview.vue'
import { useQualityUI } from './qualityUI'
const props = defineProps<{ account: QualityAccount }>()
defineEmits<{ close: [] }>()
const { l, status, date, error } = useQualityUI()
const records = ref<QualityResult[]>([]),
  detail = ref<QualityResult | null>(null),
  chosen = ref(0),
  message = ref(''),
  loading = ref(false)
let version = 0,
  alive = true,
  timer: ReturnType<typeof setInterval>
async function choose(id: number) {
  const token = ++version
  chosen.value = id
  detail.value = null
  message.value = ''
  try {
    const r = await api.result(props.account.id, id)
    if (alive && token === version) detail.value = r
  } catch (e) {
    if (alive && token === version) message.value = error(e)
  }
}
async function refresh(force = false) {
  if (loading.value) return
  loading.value = true
  try {
    const list = await api.history(props.account.id)
    if (!alive) return
    message.value = ''
    records.value = list
    const item = list.find((r) => r.id === chosen.value) ?? list[0]
    if (item && (force || detail.value?.status !== item.status || chosen.value !== item.id))
      await choose(item.id)
    else if (!item) {
      chosen.value = 0
      detail.value = null
    }
  } catch (e) {
    if (alive) message.value = error(e)
  } finally {
    loading.value = false
  }
}
onMounted(() => {
  void refresh()
  timer = setInterval(() => {
    if (!document.hidden) void refresh()
  }, 12000)
})
onBeforeUnmount(() => {
  alive = false
  version++
  clearInterval(timer)
})
</script>
<style scoped>
.quality-text {
  @apply mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-gray-100 p-3 text-xs dark:bg-dark-700;
}
summary {
  @apply cursor-pointer text-sm font-medium;
}
</style>
