import * as TabsPrimitive from '@radix-ui/react-tabs'
import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { cn } from '@/lib/utils'

const Tabs = TabsPrimitive.Root

type TabRailProps = { className?: string; density?: 'compact'; actions?: ReactNode }
type TabLabelProps = { children: ReactNode; icon?: ReactNode; count?: string | number }
const geometrySelector = ':scope > .ui-tab, :scope > .ui-tab > .ui-tab-label'
const activeLabelSelector = ':scope > .ui-tab:is([aria-selected="true"], [aria-current="page"]) > .ui-tab-label'

// Radix owns panel selection and roving focus; NavLink owns route state.
// Both use this rail so indicator geometry and motion stay identical.
function TabRail({ className, density, actions, children }: TabRailProps & { children: ReactNode }) {
  const trackRef = useRef<HTMLDivElement>(null)
  const indicatorRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const track = trackRef.current
    const indicator = indicatorRef.current
    const list = track?.firstElementChild
    const viewport = track?.parentElement
    if (!track || !indicator || !list || !viewport) return

    let previous: HTMLElement | null = null
    let previousViewportWidth = 0
    const sync = () => {
      const active = list.querySelector<HTMLElement>(activeLabelSelector)
      const rail = track.getBoundingClientRect()
      const label = active?.getBoundingClientRect()
      if (!active || !label?.width || !rail.width || !rail.height) {
        indicator.removeAttribute('data-visible')
        previous = null
        return
      }

      // Undo ancestor scaling (e.g. a dialog's entrance animation) to
      // align to the label in the track's own coordinate system.
      const layout = getComputedStyle(track)
      const scaleX = rail.width / parseFloat(layout.width)
      const scaleY = rail.height / parseFloat(layout.height)
      indicator.style.translate = `${(label.left - rail.left) / scaleX}px ${(label.bottom - rail.top) / scaleY}px`
      indicator.style.width = `${label.width / scaleX}px`
      indicator.setAttribute('data-visible', '')

      const viewportWidth = viewport.clientWidth
      if ((previous !== active || previousViewportWidth !== viewportWidth) && viewport.scrollWidth > viewportWidth) {
        const trigger = active.parentElement!.getBoundingClientRect()
        const frame = viewport.getBoundingClientRect()
        const delta = trigger.left < frame.left ? trigger.left - frame.left : Math.max(0, trigger.right - frame.right)
        if (delta) viewport.scrollBy({ left: delta / scaleX })
      }
      previous = active
      previousViewportWidth = viewportWidth
    }

    const resize = new ResizeObserver(sync)
    const observeGeometry = () => {
      resize.disconnect()
      resize.observe(viewport)
      resize.observe(track)
      for (const element of list.querySelectorAll(geometrySelector)) resize.observe(element)
    }
    const changes = new MutationObserver((records) => {
      if (records.some(({ type }) => type === 'childList')) observeGeometry()
      sync()
    })
    observeGeometry()
    changes.observe(list, { subtree: true, childList: true, attributeFilter: ['aria-selected', 'aria-current'] })
    sync()
    return () => { resize.disconnect(); changes.disconnect() }
  }, [])

  return <div className={cn('ui-tabs-bar', className)} data-density={density}>
    <div className="ui-tabs-viewport">
      <div className="ui-tabs-track" ref={trackRef}>
        {children}
        <span className="ui-tabs-indicator" ref={indicatorRef} aria-hidden="true" />
      </div>
    </div>
    {/* Actions belong to the bar, not Radix's roving-focus tab list. */}
    {actions && <div className="ui-tabs-actions">{actions}</div>}
  </div>
}

function TabLabel({ children, icon, count }: TabLabelProps) {
  return <>
    {icon && <span className="ui-tab-icon" aria-hidden="true">{icon}</span>}
    <span className="ui-tab-label">{children}</span>
    {count != null && <span className="ui-tab-count">{count}</span>}
  </>
}

function TabsList({ className, density, actions, ...props }: Omit<ComponentProps<typeof TabsPrimitive.List>, 'asChild'> & TabRailProps) {
  return <TabRail className={className} density={density} actions={actions}><TabsPrimitive.List className="ui-tabs-list" {...props} /></TabRail>
}

function TabsTrigger({ className, children, icon, count, ...props }: Omit<ComponentProps<typeof TabsPrimitive.Trigger>, 'asChild' | 'children'> & TabLabelProps) {
  return <TabsPrimitive.Trigger className={cn('ui-tab', className)} {...props}><TabLabel icon={icon} count={count}>{children}</TabLabel></TabsPrimitive.Trigger>
}

function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn('ui-tabs-panel', className)} {...props} />
}

function TabsNavigation({ className, density, actions, ...props }: ComponentProps<'nav'> & TabRailProps) {
  return <TabRail className={className} density={density} actions={actions}><nav className="ui-tabs-list" {...props} /></TabRail>
}

function TabsLink({ className, children, icon, count, ...props }: Omit<ComponentProps<typeof NavLink>, 'children' | 'className' | 'aria-current'> & TabLabelProps & { className?: string }) {
  return <NavLink className={cn('ui-tab', className)} {...props}><TabLabel icon={icon} count={count}>{children}</TabLabel></NavLink>
}

function TabsRouteContent({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('ui-tabs-panel', className)} data-state="active" {...props} />
}

export { Tabs, TabsList, TabsTrigger, TabsContent, TabsNavigation, TabsLink, TabsRouteContent }
