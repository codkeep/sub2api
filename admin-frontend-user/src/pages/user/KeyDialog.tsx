import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export { PortalDialog as KeyDialog } from '@/components/common/PortalDialog'

// The table scrolls horizontally on smaller screens. Render outside it so the
// actions remain visible and reachable even in the last row or column.
export function KeyPopover({ anchor, children, label, onClose }: { anchor: HTMLButtonElement; children: ReactNode; label: string; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  useLayoutEffect(() => { close.current = onClose }, [onClose])
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    function position() {
      if (!anchor.isConnected) { close.current(); return }
      const bounds = anchor.getBoundingClientRect()
      const width = node!.offsetWidth
      const height = node!.offsetHeight
      const desiredTop = bounds.bottom + height + 12 <= window.innerHeight ? bounds.bottom + 5 : bounds.top - height - 5
      node!.style.left = `${Math.min(window.innerWidth - width - 8, Math.max(8, bounds.right - width))}px`
      node!.style.top = `${Math.min(window.innerHeight - height - 8, Math.max(8, desiredTop))}px`
    }
    position()
    node.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled)')?.focus({ preventScroll: true })
    function outside(event: PointerEvent) { if (event.target instanceof Node && !node?.contains(event.target) && !anchor.contains(event.target)) close.current() }
    function escape(event: KeyboardEvent) { if (event.key === 'Escape') { event.preventDefault(); anchor.focus(); close.current() } }
    function scroll(event: Event) { if (!(event.target instanceof Node) || !node?.contains(event.target)) close.current() }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', scroll, true)
    }
  }, [anchor])
  return createPortal(<div ref={ref} role="group" aria-label={label} onBlur={(event) => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== anchor) onClose() }} className="portal-popover fixed z-40 max-h-[calc(100dvh-1rem)] w-[min(14rem,calc(100vw-1rem))] overflow-y-auto rounded-xl border bg-popover p-1.5 text-popover-foreground">{children}</div>, document.body)
}

export const keyMenuItem = 'flex min-h-8 w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50 [&>svg]:size-3.5 [&>svg]:shrink-0'
