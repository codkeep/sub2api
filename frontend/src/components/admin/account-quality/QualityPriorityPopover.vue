<template>
  <Teleport v-if="layer?.outlet.value && layer.active.value" :to="layer.outlet.value">
    <div
      :id="id"
      ref="panel"
      role="dialog"
      :aria-labelledby="`${id}-title`"
      tabindex="-1"
      class="fixed z-20 w-80 max-w-[calc(100vw-1.5rem)] outline-none"
      :style="{ top: `${position.top}px`, left: `${position.left}px`, visibility: ready ? 'visible' : 'hidden' }"
      @keydown="onKeydown"
    >
      <span aria-hidden="true" class="absolute z-10 h-2.5 w-2.5 rotate-45 border-gray-200 bg-white dark:border-dark-600 dark:bg-dark-800" :class="position.above ? '-bottom-1 border-b border-r' : '-top-1 border-l border-t'" :style="{ left: `${position.arrow}px` }" />
      <div class="max-h-[calc(100dvh-2rem)] space-y-3 overflow-y-auto rounded-xl border border-gray-200 bg-white p-3.5 shadow-xl dark:border-dark-600 dark:bg-dark-800" :aria-busy="pending || loading">
        <div>
          <h3 :id="`${id}-title`" class="text-sm font-semibold text-gray-900 dark:text-white">{{ restore ? l('确认立即恢复', 'Restore priority?') : l('确认临时降级', 'Temporarily demote?') }}</h3>
          <p class="mt-1 break-words text-xs text-gray-600 dark:text-dark-200">{{ accountName }}</p>
        </div>
        <p v-if="restore" class="text-xs leading-relaxed text-gray-600 dark:text-dark-300">{{ l('确认后立即恢复账号的基础优先级。', 'The account returns to its base priority immediately.') }}</p>
        <p v-else-if="loading" role="status" class="text-xs text-gray-500 dark:text-dark-300">{{ l('正在读取降级设置…', 'Loading demotion settings…') }}</p>
        <template v-else-if="minutes !== undefined">
          <dl class="space-y-1.5 rounded-lg bg-gray-50 px-2.5 py-2 text-xs dark:bg-dark-900/60">
            <div class="flex flex-wrap items-baseline justify-between gap-x-2"><dt>{{ l('预计生效', 'Estimated start') }}</dt><dd>{{ date(new Date(now).toISOString()) }}</dd></div>
            <div class="flex flex-wrap items-baseline justify-between gap-x-2"><dt>{{ l('默认时长', 'Default duration') }}</dt><dd>{{ demotionDuration(minutes) }}</dd></div>
            <div class="flex flex-wrap items-baseline justify-between gap-x-2"><dt>{{ l('预计恢复', 'Estimated recovery') }}</dt><dd>{{ date(new Date(now + minutes * 60000).toISOString()) }}</dd></div>
          </dl>
          <p class="text-xs leading-relaxed text-gray-500 dark:text-dark-300">{{ l('从实际生效时间起算，不会缩短已有降级。', 'Measured from activation; existing demotions are never shortened.') }}</p>
        </template>
        <p v-if="message" role="alert" class="break-words text-xs text-red-600 dark:text-red-400">{{ message }}</p>
        <div class="flex justify-end gap-2">
          <button type="button" class="btn btn-secondary btn-sm" :aria-disabled="pending" @click="emit('dismiss', true)">{{ l('取消', 'Cancel') }}</button>
          <button type="button" class="btn btn-primary btn-sm aria-disabled:cursor-wait aria-disabled:opacity-60" :aria-disabled="pending" :disabled="!restore && minutes === undefined" @click="emit('confirm')">{{ pending ? l('处理中…', 'Applying…') : l('确认', 'Confirm') }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { dialogPopoversKey } from '@/components/common/dialogPopovers'
import { useQualityUI } from './qualityUI'

const props = defineProps<{ id: string; anchor: HTMLElement; accountName: string; restore: boolean; now: number; minutes?: number; loading: boolean; pending: boolean; message: string }>()
const emit = defineEmits<{ dismiss: [restoreFocus: boolean]; confirm: [] }>()
const { l, date } = useQualityUI()
const layer = inject(dialogPopoversKey, null)
const panel = ref<HTMLElement | null>(null)
const position = ref({ top: 12, left: 12, arrow: 16, above: false })
const ready = ref(false)
let frame = 0
let needsFocus = true
function demotionDuration(m: number) {
  const days = Math.floor(m / 1440), hours = Math.floor(m % 1440 / 60), minutes = m % 60
  return [days && l(`${days} 天`, `${days} d`), hours && l(`${hours} 小时`, `${hours} h`), minutes && l(`${minutes} 分钟`, `${minutes} min`)].filter(Boolean).join(' ')
}
function place() {
  frame = 0
  const target = panel.value, anchor = props.anchor
  if (!target) return
  const rect = anchor.getBoundingClientRect()
  const width = document.documentElement.clientWidth, height = document.documentElement.clientHeight
  if (!anchor.isConnected || !rect.width || !rect.height || [anchor.closest('.quality-account-scroll'), anchor.closest('.modal-body')].some(container => {
    if (!container) return false
    const bounds = container.getBoundingClientRect()
    return rect.bottom <= bounds.top || rect.top >= bounds.bottom || rect.right <= bounds.left || rect.left >= bounds.right
  })) { emit('dismiss', false); return }
  const w = target.offsetWidth, h = target.offsetHeight, gap = 8, edge = 12
  const above = rect.bottom + gap + h > height - edge && rect.top > height - rect.bottom
  const left = Math.max(edge, Math.min(rect.right - w, width - edge - w))
  const top = Math.max(edge, Math.min(above ? rect.top - gap - h : rect.bottom + gap, height - edge - h))
  position.value = { left, top, above, arrow: Math.max(12, Math.min(w - 22, rect.left + rect.width / 2 - left - 5)) }
  ready.value = true
}
function requestPlacement() { if (!frame) frame = requestAnimationFrame(place) }
function outside(event: Event) {
  if (!(event.target instanceof Node) || panel.value?.contains(event.target) || props.anchor.contains(event.target)) return
  emit('dismiss', false)
}
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); emit('dismiss', true) }
  if (event.key !== 'Tab') return
  // The popover is portaled beyond the parent dialog's own Tab loop.
  event.preventDefault()
  const buttons = Array.from(panel.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next = current < 0 ? (event.shiftKey ? buttons.at(-1) : buttons[0]) : buttons[current + (event.shiftKey ? -1 : 1)]
  if (next) next.focus()
  else if (props.pending) (event.shiftKey ? buttons.at(-1) : buttons[0])?.focus()
  else emit('dismiss', true)
}
watch([panel, () => props.minutes, () => props.message, () => props.loading], requestPlacement, { flush: 'post' })
watch(ready, value => {
  if (value && needsFocus) { needsFocus = false; panel.value?.focus({ preventScroll: true }) }
}, { flush: 'post' })
watch(() => layer?.active.value, active => { if (!active) emit('dismiss', false) })
onMounted(() => {
  document.addEventListener('pointerdown', outside, true)
  document.addEventListener('focusin', outside, true)
  window.addEventListener('resize', requestPlacement)
  window.addEventListener('scroll', requestPlacement, true)
  requestPlacement()
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside, true)
  document.removeEventListener('focusin', outside, true)
  window.removeEventListener('resize', requestPlacement)
  window.removeEventListener('scroll', requestPlacement, true)
  cancelAnimationFrame(frame)
})
</script>

<style scoped>
dt { @apply text-gray-500 dark:text-dark-300; }
dd { @apply font-medium tabular-nums text-gray-900 dark:text-gray-100; }
</style>
