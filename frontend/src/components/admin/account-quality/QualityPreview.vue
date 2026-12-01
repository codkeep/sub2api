<template>
  <figure :class="compact ? 'flex h-full w-full items-center justify-center' : 'flex min-h-32 items-center justify-center bg-gray-50/70 p-2.5 dark:bg-dark-900/40'">
    <p v-if="compact && (!source || broken)" class="flex h-full items-center justify-center px-2 text-center text-xs text-gray-500 dark:text-dark-300">
      {{ l('无法渲染 SVG', 'SVG could not render') }}
    </p>
    <p v-else-if="!source || broken" class="text-center text-xs text-amber-700 dark:text-amber-300">
      {{
        l(
          '无法渲染此 SVG，请查看下方原始输出。',
          'Cannot render this SVG. See the original output below.',
        )
      }}
    </p>
    <canvas
      v-show="!!source && !broken"
      ref="canvas"
      :class="compact ? 'block h-auto max-h-full w-auto max-w-full bg-white' : 'block h-auto max-h-[48vh] max-w-full rounded-md bg-white object-contain ring-1 ring-gray-200 dark:ring-dark-700'"
      role="img"
      :aria-label="l('模型实际生成的图像', 'Image actually returned by the model')"
    />
  </figure>
</template>
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useQualityUI } from './qualityUI'
const props = defineProps<{ output: string; compact?: boolean }>()
const { l } = useQualityUI()
const source = computed(() => {
  // Only isolate the first complete SVG. Nested SVG viewports, comments and CDATA can contain closing tags.
  const tags =
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?svg(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi
  let depth = 0,
    start = -1,
    root = ''
  for (const m of props.output.matchAll(tags)) {
    const tag = m[0]
    if (tag.startsWith('<!')) continue
    if (tag.startsWith('</')) {
      if (!depth) continue
      depth--
    } else {
      if (!depth) {
        start = m.index!
        root = tag
      }
      if (!tag.endsWith('/>')) depth++
    }
    if (depth === 0 && start >= 0) {
      const svg = props.output.slice(start, m.index! + tag.length)
      return /\sxmlns\s*=/.test(root)
        ? svg
        : svg.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"')
    }
  }
  return ''
})
const canvas = ref<HTMLCanvasElement | null>(null),
  broken = ref(false)
watch(
  source,
  async (svg, _, cleanup) => {
    let active = true
    const image = new Image()
    cleanup(() => {
      active = false
      image.onload = image.onerror = null
    })
    broken.value = false
    await nextTick()
    if (!active || !svg || !canvas.value) return
    canvas.value.width = canvas.value.height = 1
    // Decode only as a standalone image; never mount untrusted markup, link to an SVG document, or use an iframe.
    image.onerror = () => {
      if (active) broken.value = true
    }
    image.onload = () => {
      if (!active || !canvas.value) return
      const w = image.naturalWidth || 800,
        h = image.naturalHeight || 600,
        scale = props.compact ? Math.min(360 / w, 270 / h) : Math.min(1200 / w, 900 / h)
      const c = canvas.value
      c.width = Math.max(1, Math.round(w * scale))
      c.height = Math.max(1, Math.round(h * scale))
      try {
        const ctx = c.getContext('2d')
        if (!ctx) throw new Error()
        ctx.drawImage(image, 0, 0, c.width, c.height)
      } catch {
        broken.value = true
      }
    }
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
  },
  { immediate: true, flush: 'post' },
)
</script>
