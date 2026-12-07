import * as Popover from '@radix-ui/react-popover'
import { CalendarDays } from 'lucide-react'
import { useState } from 'react'
import { enUS, zhCN } from 'react-day-picker/locale'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import { SelectField } from '@/components/ui/select'
import { formatLocale } from '@/i18n'
import { cn } from '@/lib/utils'

type PickerValue = {
  label: string
  value: string
  onValueChange: (value: string) => void
  disabled?: boolean
}

function parseLocalDay(value?: string) {
  if (!value) return undefined
  const date = new Date(`${value}T00:00:00`)
  return Number.isFinite(date.getTime()) ? date : undefined
}

function localDayValue(date: Date) {
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-')
}

export function DatePicker({ label, value, onValueChange, min, max, disabled, clearable = false, className }: PickerValue & { min?: string; max?: string; clearable?: boolean; className?: string }) {
  const { locale, text } = usePortalPreferences()
  const [open, setOpen] = useState(false)
  const selected = parseLocalDay(value)
  const minimum = parseLocalDay(min)
  const maximum = parseLocalDay(max)
  const today = new Date()
  const currentYear = today.getFullYear()
  const selectedYear = selected?.getFullYear() ?? currentYear
  const dateLocale = formatLocale(locale)
  const display = selected?.toLocaleDateString(dateLocale, { year: 'numeric', month: '2-digit', day: '2-digit' })
  const prompt = text('datePicker.selectDate')

  function choose(day?: Date) {
    onValueChange(day ? localDayValue(day) : '')
    setOpen(false)
  }

  return <Popover.Root open={open} onOpenChange={setOpen}>
    <Popover.Trigger asChild>
      <Button variant="outline" disabled={disabled} aria-label={`${label}: ${display ?? prompt}`} className={cn('h-10 w-full min-w-0 justify-between gap-1.5 rounded-md px-3 font-normal tabular-nums shadow-sm', !display && 'text-muted-foreground', className)}>
        <span className="truncate">{display ?? prompt}</span>
        <CalendarDays className="text-muted-foreground" aria-hidden="true" />
      </Button>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content align="start" sideOffset={6} collisionPadding={8} aria-label={label} className="ui-popover-content portal-popover max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-xl bg-popover text-popover-foreground ring-1 ring-border/60 data-[state=closed]:pointer-events-none">
        <Calendar mode="single" required
          autoFocus
          locale={locale === 'zh' ? zhCN : enUS}
          captionLayout="dropdown"
          fixedWeeks
          today={today}
          selected={selected}
          defaultMonth={selected ?? today}
          startMonth={minimum ?? new Date(Math.min(currentYear - 100, selectedYear), 0)}
          endMonth={maximum ?? new Date(Math.max(currentYear + 100, selectedYear), 11)}
          disabled={[...(minimum ? [{ before: minimum }] : []), ...(maximum ? [{ after: maximum }] : [])]}
          onSelect={(day) => { if (day) choose(day) }}
          labels={{
            labelNext: () => text('datePicker.nextMonth'),
            labelPrevious: () => text('datePicker.previousMonth'),
            labelMonthDropdown: () => text('datePicker.month'),
            labelYearDropdown: () => text('datePicker.year'),
            labelDayButton: (day) => day.toLocaleDateString(dateLocale, { dateStyle: 'full' }),
          }}
        />
        {clearable && selected && <div className="flex justify-end border-t border-border/60 px-3 py-2">
          <Button variant="ghost" size="sm" onClick={() => choose()}>{text('datePicker.clearDate')}</Button>
        </div>}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>
}

const timeOptions = (length: number) => Array.from({ length }, (_, index) => {
  const value = String(index).padStart(2, '0')
  return <option key={value} value={value}>{value}</option>
})
const hours = timeOptions(24)
const minutes = timeOptions(60)

export function DateTimePicker({ label, value, onValueChange, disabled }: PickerValue) {
  const { text } = usePortalPreferences()
  const [day, time = '00:00'] = value.split('T')
  const [hour, minute] = time.split(':')
  return <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label={label}>
    <DatePicker label={label} value={day} disabled={disabled} className="w-auto min-w-[9rem] flex-1" onValueChange={(next) => onValueChange(next ? `${next}T${hour}:${minute}` : '')} />
    <div className="flex shrink-0 items-center gap-1.5">
      <SelectField aria-label={text('datePicker.hour')} className="w-16 px-2 tabular-nums" disabled={disabled || !day} value={hour} onValueChange={(next) => onValueChange(`${day}T${next}:${minute}`)}>{hours}</SelectField>
      <span className="text-muted-foreground" aria-hidden="true">:</span>
      <SelectField aria-label={text('datePicker.minute')} className="w-16 px-2 tabular-nums" disabled={disabled || !day} value={minute} onValueChange={(next) => onValueChange(`${day}T${hour}:${next}`)}>{minutes}</SelectField>
    </div>
  </div>
}
