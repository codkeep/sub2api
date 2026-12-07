import * as Popover from '@radix-ui/react-popover'
import { ArrowRight, CalendarDays, ChevronDown } from 'lucide-react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DatePicker } from '@/components/ui/date-picker'
import { formatLocale, type Locale, type Translate } from '@/i18n'
import { detectDatePreset, latestUsageDate, rangeForPreset, usageDatePresets, type DateRange, type UsageDates } from './usage-dates'

function rangeLabel(range: DateRange, locale: Locale, text: Translate) {
  const preset = usageDatePresets.find(([id]) => id === range.preset)
  if (preset) return text(preset[1])
  const format = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString(formatLocale(locale), { month: 'short', day: 'numeric' })
  const { start_date, end_date } = range.dates
  return start_date === end_date ? format(start_date) : `${format(start_date)} – ${format(end_date)}`
}

export function UsageDatePicker({ value, onApply, locale, text, labelId, compact = false }: { value: DateRange; onApply: (range: DateRange) => void; locale: Locale; text: Translate; labelId?: string; compact?: boolean }) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const valueId = useId()
  const label = rangeLabel(value, locale, text)
  const dateLimit = latestUsageDate()
  const { start_date, end_date } = draft.dates
  const valid = Boolean(start_date && end_date && start_date <= end_date && end_date <= dateLimit)

  function changeOpen(next: boolean) {
    if (next) setDraft(value)
    setOpen(next)
  }

  function editDates(dates: UsageDates) {
    setDraft({ dates, preset: detectDatePreset(dates) })
  }

  return <Popover.Root open={open} onOpenChange={changeOpen}>
    <Popover.Trigger asChild>
      <Button type="button" variant="secondary" size={compact ? 'sm' : 'default'} className="group min-w-0" aria-labelledby={labelId ? `${labelId} ${valueId}` : undefined} aria-label={labelId ? undefined : `${text('usage.date.dateRange')}: ${label}`}>
        <CalendarDays className="text-muted-foreground" aria-hidden="true" />
        <span className="truncate" id={valueId}>{label}</span>
        <ChevronDown className="text-muted-foreground transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
      </Button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content align="start" sideOffset={7} collisionPadding={8} aria-label={text('usage.date.dateRange')} className="ui-popover-content portal-popover max-h-[var(--radix-popover-content-available-height)] w-[min(25rem,calc(100vw-1rem))] overflow-auto rounded-xl bg-popover p-3 text-popover-foreground ring-1 ring-border/60 data-[state=closed]:pointer-events-none">
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); if (valid) { onApply(draft); setOpen(false) } }}>
          <div className="flex flex-wrap gap-1.5">
            {usageDatePresets.map(([id, key]) => <Button key={id} size="sm" variant={draft.preset === id ? 'default' : 'secondary'} className="h-7 px-2.5 text-xs" aria-pressed={draft.preset === id} onClick={() => setDraft(rangeForPreset(id))}>{text(key)}</Button>)}
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2 border-t border-border/60 pt-3">
            <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">
              {text('usage.date.startDate')}
              <DatePicker label={text('usage.date.startDate')} max={end_date && end_date < dateLimit ? end_date : dateLimit} value={start_date} className="h-9 px-1.5 text-xs shadow-none sm:px-2 [&_svg]:size-3.5" onValueChange={(next) => editDates({ ...draft.dates, start_date: next })} />
            </label>
            <ArrowRight className="mb-2.5 size-4 text-muted-foreground" aria-hidden="true" />
            <label className="grid min-w-0 gap-1.5 text-xs font-medium text-muted-foreground">
              {text('usage.date.endDate')}
              <DatePicker label={text('usage.date.endDate')} min={start_date || undefined} max={dateLimit} value={end_date} className="h-9 px-1.5 text-xs shadow-none sm:px-2 [&_svg]:size-3.5" onValueChange={(next) => editDates({ ...draft.dates, end_date: next })} />
            </label>
          </div>
          <div className="flex justify-end"><Button type="submit" size="sm" disabled={!valid}>{text('usage.date.apply')}</Button></div>
        </form>
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}
