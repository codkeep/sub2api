import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { groupTone, type GroupAppearance } from '@/lib/group-appearance'

export function GroupLabel({ group, children, variant = 'badge', className, truncate = false }: {
  group?: GroupAppearance | null
  children: ReactNode
  variant?: 'badge' | 'text'
  className?: string
  truncate?: boolean
}) {
  const tone = groupTone(group)
  return <span data-group-tone={tone} data-group-subscription={group?.subscription_type === 'subscription' || undefined} className={cn('portal-group-label min-w-0 max-w-full px-2 py-1', variant === 'badge' && 'portal-group-badge', truncate ? 'inline-block align-middle truncate' : '[overflow-wrap:anywhere]', className)} title={truncate && typeof children === 'string' ? children : undefined}>{children}</span>
}

export function groupOptionRenderer(groups: readonly (GroupAppearance & { id: number | string })[]) {
  const byValue = new Map(groups.map((group) => [String(group.id), group]))
  return (value: string, label: ReactNode) => {
    const group = byValue.get(value)
    return group ? <GroupLabel group={group} variant="text">{label}</GroupLabel> : label
  }
}
