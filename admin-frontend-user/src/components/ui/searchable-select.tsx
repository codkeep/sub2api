import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown, Search } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Input } from './input'

type Option = { value: string; label: string }

export function SearchableSelect({ label, value = '', allLabel, options, searchLabel, noResults, onValueChange, renderOption }: {
  label: string; value?: string; allLabel: string; options: readonly Option[]; searchLabel: string; noResults: string
  onValueChange: (value: string) => void; renderOption?: (value: string, label: string) => ReactNode
}) {
  const labelId = useId()
  const valueId = useId()
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [activeIndex, setActiveIndex] = useState(-1)
  const all = { value: '', label: allLabel }
  const selected = options.find((option) => option.value === value) ?? all
  const term = search.trim().toLowerCase()
  const choices = [all, ...options].filter((option) => option.label.toLowerCase().includes(term))
  const activeId = choices[activeIndex] ? `${listId}-${activeIndex}` : undefined

  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeId])

  function choose(option: Option) { onValueChange(option.value); setOpen(false) }
  function moveOrChoose(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      const option = choices[activeIndex]
      if (option) choose(option)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!choices.length) return
      const last = choices.length - 1
      const next = event.key === 'ArrowDown' ? (activeIndex >= last ? 0 : activeIndex + 1) : (activeIndex <= 0 ? last : activeIndex - 1)
      setActiveIndex(next)
    }
  }
  const display = ({ value, label }: Option) => renderOption?.(value, label) ?? label

  return <div className="grid min-w-0 gap-1.5 text-sm font-medium">
    <span id={labelId}>{label}</span>
    <Popover.Root modal open={open} onOpenChange={(next) => {
      if (next) { setSearch(''); setActiveIndex(-1) }
      setOpen(next)
    }}>
      <Popover.Trigger type="button" aria-labelledby={`${labelId} ${valueId}`} title={selected.label} className="flex h-10 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-background px-3 text-start text-sm shadow-sm transition-colors hover:bg-accent/40 focus-visible:outline focus-visible:outline-2 motion-reduce:transition-none">
        <span id={valueId} className="min-w-0 flex-1 truncate">{display(selected)}</span>
        <ChevronDown className="size-4 shrink-0 opacity-60" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={5} collisionPadding={8} aria-label={label}
          className="ui-popover-content portal-popover flex w-[var(--radix-popover-trigger-width)] max-w-[var(--radix-popover-content-available-width)] max-h-[var(--radix-popover-content-available-height)] flex-col overflow-hidden rounded-md bg-popover text-popover-foreground ring-1 ring-border/60 data-[state=closed]:pointer-events-none"
          onOpenAutoFocus={(event) => { event.preventDefault(); input.current?.focus({ preventScroll: true }) }}>
          <div className="relative shrink-0 p-2">
            <Search className="pointer-events-none absolute left-5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input ref={input} role="combobox" aria-label={searchLabel} aria-expanded={open} aria-autocomplete="list" aria-controls={listId} aria-activedescendant={activeId}
              autoComplete="off" placeholder={searchLabel} className="h-9 pl-9" value={search} onKeyDown={moveOrChoose}
              onChange={(event) => { setSearch(event.currentTarget.value); setActiveIndex(0) }} />
          </div>
          <ul id={listId} role="listbox" aria-label={label} className="max-h-56 min-h-0 overflow-auto overscroll-contain px-1 pb-1">
            {choices.map((option, index) => <li key={option.value} id={`${listId}-${index}`} role="option" aria-selected={option.value === value} data-active={index === activeIndex || undefined}
              className="flex min-h-8 cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent data-[active]:bg-accent aria-selected:font-medium"
              onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{display(option)}</span>
              {option.value === value && <Check className="size-4 shrink-0" aria-hidden="true" />}
            </li>)}
          </ul>
          {!choices.length && <p role="status" className="px-3 pb-3 text-sm text-muted-foreground">{noResults}</p>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  </div>
}
