import { useId, type ReactNode } from 'react'
import { LoaderCircle } from 'lucide-react'
import type { Locale } from '@/i18n'
import { UsageDatePicker } from './UsageDatePicker'
import type { DateRange } from './usage-dates'
import { Select } from './shared'
import type { Granularity } from './usage-chart'
import type { Translate } from './usage-data'

export const chartCardClass = 'portal-panel-surface min-w-0 rounded-xl p-4'
export const chartGridClass = 'grid min-w-0 grid-cols-1 gap-6 lg:grid-cols-2'

export function ChartBodyState({ loading, text }: { loading?: boolean; text: Translate }) {
  return <div className="flex h-48 items-center justify-center text-center text-sm text-muted-foreground" role="status">
    {loading ? <><LoaderCircle className="size-5 motion-safe:animate-spin" aria-hidden="true" /><span className="sr-only">{text('common.loadingLabel')}</span></> : text('common.noData')}
  </div>
}

export function UsageChartToolbar({ range, onRange, locale, granularity, onGranularity, actions, text }: { range: DateRange; onRange: (range: DateRange) => void; locale: Locale; granularity: Granularity; onGranularity: (value: Granularity) => void; actions?: ReactNode; text: Translate }) {
  const dateId = useId()
  const intervalId = useId()
  return <div className={`${chartCardClass} flex flex-wrap items-center gap-4`}>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="text-sm font-medium text-muted-foreground" id={dateId}>{text('usage.date.dateRange')}:</span>
      <UsageDatePicker value={range} onApply={onRange} text={text} locale={locale} labelId={dateId} />
    </div>
    {actions}
    <div className="ml-auto flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-sm font-medium text-muted-foreground" id={intervalId}>{text('usage.trend.timeInterval')}:</span>
      <Select aria-labelledby={intervalId} className="h-9 w-28" value={granularity} onValueChange={(next) => onGranularity(next === 'hour' ? 'hour' : 'day')}>
        <option value="day">{text('usage.trend.byDay')}</option><option value="hour">{text('usage.trend.byHour')}</option>
      </Select>
    </div>
  </div>
}
