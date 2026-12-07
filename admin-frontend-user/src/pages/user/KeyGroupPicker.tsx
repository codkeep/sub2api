import * as Popover from '@radix-ui/react-popover'
import { Check, Search } from 'lucide-react'
import { useRef, useState, type ReactElement } from 'react'
import { errorText } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { KeyGroup } from '@/types'
import { GroupAccess } from './KeyDetails'

type KeyGroupPickerProps = {
  trigger: ReactElement
  open: boolean
  disabled: boolean
  currentId?: number | null
  groups: KeyGroup[]
  rates?: Record<number, number> | null
  serverOffset?: string | null
  loading: boolean
  error: unknown
  onRetry: () => void
  onOpenChange: (open: boolean) => void
  onSelect: (id: number) => void
}

export function KeyGroupPicker({ trigger, open, disabled, currentId, groups, rates, serverOffset, loading, error, onRetry, onOpenChange, onSelect }: KeyGroupPickerProps) {
  const { text } = usePortalPreferences()
  const [search, setSearch] = useState('')
  const [side, setSide] = useState<'top' | 'bottom'>('bottom')
  const anchor = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const term = search.trim().toLowerCase()
  const options = term ? groups.filter(({ name, description }) => name.toLowerCase().includes(term) || description?.toLowerCase().includes(term)) : groups
  const searchLabel = text('keys.searchAccessGroups')

  return <Popover.Root open={open} onOpenChange={(next) => {
    if (next && disabled) return
    if (next) {
      setSearch('')
      // Use the same edge while filtering, even if a shorter list would fit below.
      const bounds = anchor.current?.getBoundingClientRect()
      if (bounds) {
        const spaceBelow = window.innerHeight - bounds.bottom
        setSide(spaceBelow < 400 && bounds.top > spaceBelow ? 'top' : 'bottom')
      }
    }
    onOpenChange(next)
  }}>
    <Popover.Trigger ref={anchor} asChild>{trigger}</Popover.Trigger>
    <Popover.Portal>
      <Popover.Content align="start" side={side} sideOffset={6} collisionPadding={8} hideWhenDetached
        className="ui-popover-content portal-popover flex max-h-[var(--radix-popover-content-available-height)] w-[min(24rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl bg-popover text-popover-foreground ring-1 ring-border/60 data-[state=closed]:pointer-events-none"
        aria-label={text('keys.changeAccessGroup')}
        onOpenAutoFocus={(event) => { event.preventDefault(); input.current?.focus({ preventScroll: true }) }}>
        <div className="shrink-0 border-b border-border/60 p-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input ref={input} aria-label={searchLabel} placeholder={searchLabel} className="h-9 rounded-lg pl-9 text-sm" autoComplete="off" value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
        </div>
        <div className="min-h-0 max-h-80 overflow-y-auto overscroll-contain p-1.5">
          {error != null && groups.length === 0 ? <div className="flex items-center justify-between gap-2 p-2 text-xs text-destructive">
            <p role="alert">{errorText(error)}</p><Button variant="outline" size="sm" onClick={onRetry}>{text('common.retry')}</Button>
          </div> : loading ? <p role="status" className="p-3 text-center text-sm text-muted-foreground">{text('common.loading')}</p>
            : options.length === 0 ? <p role="status" className="p-3 text-center text-sm text-muted-foreground">{text(groups.length ? 'keys.noMatchingAccessGroups' : 'keys.noAvailableAccessGroups')}</p>
            : <ul role="list" className="space-y-0.5">
              {options.map((group) => <li key={group.id}>
                <button type="button" aria-current={group.id === currentId || undefined}
                  className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left text-sm text-foreground transition-colors hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-[current=true]:bg-[hsl(var(--brand)/.10)] motion-reduce:transition-none"
                  onClick={() => {
                    if (disabled) return
                    onOpenChange(false)
                    if (group.id !== currentId) onSelect(group.id)
                  }}>
                  <span className="min-w-0 flex-1">
                    <GroupAccess group={group} rate={rates?.[group.id]} serverOffset={serverOffset} expanded labelled />
                    {group.description && <span className="mt-1 line-clamp-3 whitespace-pre-line break-words text-xs leading-relaxed text-muted-foreground">{group.description}</span>}
                  </span>
                  {group.id === currentId && <Check className="mt-0.5 size-4 shrink-0 text-[hsl(var(--brand))]" aria-hidden="true" />}
                </button>
              </li>)}
            </ul>}
        </div>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
