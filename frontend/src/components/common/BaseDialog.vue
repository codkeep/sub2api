<template>
  <Teleport to="body">
    <Transition name="modal" @before-leave="deactivateOverlay">
      <div
        v-if="show"
        class="modal-overlay"
        :style="zIndexStyle"
        :aria-labelledby="dialogId"
        :inert="managePopovers && !isTopDialog"
        role="dialog"
        aria-modal="true"
        @click.self="handleClose"
      >
        <!-- Modal panel -->
        <div ref="dialogRef" :class="['modal-content', widthClasses]" :tabindex="managePopovers ? -1 : undefined" @click.stop>
          <!-- Header -->
          <div class="modal-header">
            <h3 :id="dialogId" class="modal-title">
              {{ title }}
            </h3>
            <button
              v-if="showCloseButton"
              @click="emit('close')"
              class="-mr-2 rounded-xl p-2 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500/30 focus-visible:ring-offset-2 dark:text-dark-500 dark:hover:bg-dark-700 dark:hover:text-dark-300 dark:focus-visible:ring-offset-dark-900"
              aria-label="Close modal"
            >
              <Icon name="x" size="md" />
            </button>
          </div>

          <!-- Body -->
          <div ref="modalBodyRef" class="modal-body">
            <slot></slot>
          </div>

          <!-- Footer -->
          <div v-if="$slots.footer" class="modal-footer">
            <slot name="footer"></slot>
          </div>
        </div>
        <div v-if="managePopovers" ref="popoverOutlet" />
      </div>
    </Transition>
  </Teleport>
</template>

<script lang="ts">
import { shallowReactive } from 'vue'

let dialogIdCounter = 0
const openDialogs = shallowReactive(new Set<string>())
const topDialog = () => Array.from(openDialogs).pop()
</script>

<script setup lang="ts">
import { computed, watch, onMounted, onBeforeUnmount, ref, nextTick, provide } from 'vue'
import Icon from '@/components/icons/Icon.vue'
import { dialogPopoversKey } from './dialogPopovers'

// 生成唯一ID以避免多个对话框时ID冲突
const dialogId = `modal-title-${++dialogIdCounter}`

// 焦点管理
const dialogRef = ref<HTMLElement | null>(null)
const modalBodyRef = ref<HTMLElement | null>(null)
const popoverOutlet = ref<HTMLElement | null>(null)
let previousActiveElement: HTMLElement | null = null

type DialogWidth = 'narrow' | 'normal' | 'wide' | 'extra-wide' | 'full'

interface Props {
  show: boolean
  title: string
  width?: DialogWidth
  closeOnEscape?: boolean
  closeOnClickOutside?: boolean
  showCloseButton?: boolean
  zIndex?: number
  managePopovers?: boolean
}

interface Emits {
  (e: 'close'): void
}

const props = withDefaults(defineProps<Props>(), {
  width: 'normal',
  closeOnEscape: true,
  closeOnClickOutside: false,
  showCloseButton: true,
  zIndex: 50
})

const emit = defineEmits<Emits>()
const isTopDialog = computed(() => props.show && topDialog() === dialogId)
// Managed selects portal outside the scrolling body, but stay inside this dialog layer.
provide(dialogPopoversKey, props.managePopovers ? { outlet: popoverOutlet, active: isTopDialog } : null)

// Custom z-index style (overrides the default z-50 from CSS)
const zIndexStyle = computed(() => {
  return props.zIndex !== 50 ? { zIndex: props.zIndex } : undefined
})

const widthClasses = computed(() => {
  // Width guidance: narrow=confirm/short prompts, normal=standard forms,
  // wide=multi-section forms or rich content, extra-wide=analytics/tables,
  // full=full-screen or very dense layouts.
  const widths: Record<DialogWidth, string> = {
    narrow: 'max-w-md',
    normal: 'max-w-lg',
    wide: 'w-full sm:max-w-2xl md:max-w-3xl lg:max-w-4xl',
    'extra-wide': 'w-full sm:max-w-3xl md:max-w-4xl lg:max-w-5xl xl:max-w-6xl',
    full: 'w-full sm:max-w-4xl md:max-w-5xl lg:max-w-6xl xl:max-w-7xl'
  }
  return widths[props.width]
})

const handleClose = () => {
  if (props.closeOnClickOutside) {
    emit('close')
  }
}

const focusableSelector = 'button, [href], input, select, textarea, [tabindex]'

function focusableElements() {
  return Array.from(dialogRef.value?.querySelectorAll<HTMLElement>(focusableSelector) ?? []).filter(
    element => element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length > 0,
  )
}

const handleKeydown = (event: KeyboardEvent) => {
  if (!isTopDialog.value || event.defaultPrevented || event.isComposing) return
  if (event.key === 'Escape' && props.closeOnEscape) {
    event.preventDefault()
    emit('close')
  } else if (event.key === 'Tab' && props.managePopovers) {
    const elements = focusableElements()
    const active = document.activeElement
    const first = elements[0]
    const last = elements[elements.length - 1]
    const outside = !dialogRef.value?.contains(active) && !popoverOutlet.value?.contains(active)
    if (!first || outside || active === dialogRef.value || (event.shiftKey ? active === first : active === last)) {
      event.preventDefault()
      const target = (event.shiftKey ? last : first) ?? dialogRef.value
      target?.focus()
    }
  }
}

function updateScrollLock() {
  document.body.classList.toggle('modal-open', openDialogs.size > 0)
}

function releaseDialog() {
  const restore = previousActiveElement
  previousActiveElement = null
  const wasTop = topDialog() === dialogId
  if (!openDialogs.delete(dialogId)) return
  updateScrollLock()
  const nextTop = topDialog()
  if (wasTop && restore) void nextTick(() => {
    if (restore.isConnected && !restore.closest('[inert]') && topDialog() === nextTop) restore.focus({ preventScroll: true })
  })
}

function deactivateOverlay(element: Element) {
  if (props.managePopovers && element instanceof HTMLElement) element.inert = true
}

watch(
  () => props.show,
  async (isOpen) => {
    if (!isOpen) {
      releaseDialog()
      return
    }
    previousActiveElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
    openDialogs.add(dialogId)
    updateScrollLock()
    await nextTick()
    if (!isTopDialog.value) return
    if (modalBodyRef.value) modalBodyRef.value.scrollTop = 0
    const initial = dialogRef.value?.querySelector<HTMLElement>('[data-dialog-autofocus]') ?? focusableElements()[0]
    const target = initial ?? (props.managePopovers ? dialogRef.value : null)
    target?.focus({ preventScroll: true })
  },
  { immediate: true }
)

onMounted(() => {
  document.addEventListener('keydown', handleKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleKeydown)
  releaseDialog()
})
</script>
