import { memo } from 'react'
import { Globe, Zap } from 'lucide-react'
import { PageState } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { formatLocale, type Translate } from '@/i18n'
import { formatFixed, formatNumber } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import type { MonitorTimelinePoint, MonitorView } from '@/types'
import { MonitorProbeProvider } from './MonitorProbeProvider'
import { MonitorProbeQuota } from './MonitorProbeQuota'

export type ProbeWindow = '7d' | '15d' | '30d'

const gridClass = 'grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4'
const cardClass = 'monitor-probe-card min-w-0 min-h-[280px] rounded-2xl p-4 sm:p-5'
const historyLength = 60
const mutedStatus = 'bg-muted text-muted-foreground'
const statusBadges = {
  operational: 'bg-teal-100 text-teal-800 dark:bg-teal-400/10 dark:text-teal-300',
  degraded: 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
  failed: 'bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-300',
  error: mutedStatus,
  unknown: mutedStatus,
} as const

function statusKey(status: string) {
  return Object.hasOwn(statusBadges, status) ? status as keyof typeof statusBadges : 'unknown'
}

function availabilityColor(value: number) {
  const percent = Math.min(100, Math.max(0, value))
  return percent < 50
    ? `color-mix(in oklab, var(--probe-failure-ink), var(--probe-warning-ink) ${percent * 2}%)`
    : `color-mix(in oklab, var(--probe-warning-ink), var(--probe-availability-green) ${(percent - 50) * 2}%)`
}

function relativeTime(checkedAt: string, now: number, text: Translate, locale: string) {
  const checked = Date.parse(checkedAt)
  if (!Number.isFinite(checked)) return '-'
  const seconds = Math.max(0, Math.floor((now - checked) / 1000))
  if (seconds < 60) return text('monitor.probe.relative.seconds', { count: seconds })
  if (seconds < 3600) return text('monitor.probe.relative.minutes', { count: Math.floor(seconds / 60) })
  if (seconds < 86400) return text('monitor.probe.relative.hours', { count: Math.floor(seconds / 3600) })
  return text('monitor.probe.relative.days', { count: formatNumber(Math.floor(seconds / 86400), locale) })
}

function ProbeMetric({ icon: Icon, label, value, locale }: { icon: typeof Zap; label: string; value?: number | null; locale: string }) {
  const latency = formatFixed(value, 0, locale)
  return <span className="block min-w-0 rounded-xl bg-[var(--probe-metric)] p-3">
    <span className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
      <Icon className="size-3 shrink-0 text-[var(--probe-metric-ink)]" aria-hidden="true" /><span>{label}</span>
    </span>
    <span className="mt-1.5 block font-mono text-lg font-bold tabular-nums">
      {latency}{latency !== '—' && <span className="ml-0.5 text-xs font-normal text-muted-foreground">ms</span>}
    </span>
  </span>
}

const HistoryDots = memo(function HistoryDots({ points, updatedAt }: { points: MonitorTimelinePoint[] | undefined; updatedAt: number }) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const count = Math.min(points?.length ?? 0, historyLength)
  return <span className="monitor-probe-history" aria-hidden="true">
    {Array.from({ length: historyLength }, (_, index) => {
      // The API returns newest first. Pad older slots and end at the bottom right.
      const point = index >= historyLength - count ? points?.[historyLength - 1 - index] : undefined
      const state = statusKey(point?.status ?? '')
      const latency = formatFixed(point?.latency_ms, 0, numberLocale)
      return <span key={index} className="monitor-probe-history-point" data-probe-status={state} data-empty={point ? undefined : ''}
        title={point ? `${relativeTime(point.checked_at, updatedAt, text, numberLocale)} · ${text(`monitor.probe.status.${state}`)} · ${latency === '—' ? latency : `${latency}ms`}` : undefined} />
    })}
  </span>
})

function MonitorProbeCard({ row, period, value, countdown, now, updatedAt, showQuota, onOpen }: {
  row: MonitorView
  period: ProbeWindow
  value?: number | null
  countdown: number
  now: number
  updatedAt: number
  showQuota: boolean
  onOpen: (id: number) => void
}) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const state = statusKey(row.primary_status)
  const extraCount = row.extra_models?.length ?? 0
  const displayValue = value != null && Number.isFinite(value) ? value : null
  const valueColor = displayValue == null ? undefined : availabilityColor(displayValue)
  return <button type="button" aria-haspopup="dialog" onClick={() => onOpen(row.id)} className={cn(
    cardClass,
    'flex w-full flex-col text-left',
  )}>
    <span className="flex items-start gap-2 sm:gap-3">
      <MonitorProbeProvider provider={row.provider} name={row.name} group={row.group_name} model={row.primary_model} />
      <Badge variant="secondary" className={cn('monitor-probe-status shrink-0 rounded-full border-0 px-2 py-1 font-semibold leading-4 sm:px-2.5', statusBadges[state])} data-probe-status={state}>{text(`monitor.probe.status.${state}`)}</Badge>
    </span>
    <span className="mt-5 grid grid-cols-2 gap-2">
      <ProbeMetric icon={Zap} label={text('monitor.probe.dialogLatency')} value={row.primary_latency_ms} locale={numberLocale} />
      <ProbeMetric icon={Globe} label={text('monitor.probe.endpointPing')} value={row.primary_ping_latency_ms} locale={numberLocale} />
    </span>
    {showQuota && row.latest_quota && <MonitorProbeQuota snapshot={row.latest_quota} now={now} />}
    <span className="mt-6 flex items-end justify-between gap-2">
      <span className="text-[11px] uppercase tracking-widest text-muted-foreground">{text('monitor.probe.periodAvailability', { window: text('monitor.probe.windowDays', { days: period.slice(0, -1) }) })}</span>
      <span className="flex shrink-0 items-baseline gap-0.5 text-muted-foreground" style={{ color: valueColor }}>
        <span className="text-3xl font-bold tabular-nums leading-none tracking-tight">{formatFixed(displayValue, 2, numberLocale)}</span>{displayValue != null && <span className="text-base font-semibold leading-none">%</span>}
      </span>
    </span>
    {extraCount > 0 && <span className="mt-1 text-right text-[11px] text-muted-foreground">{text('monitor.probe.additionalModels', { count: formatNumber(extraCount, numberLocale) })}</span>}
    <span className="mt-auto block pt-5">
      <span className="mb-1.5 flex justify-between gap-2 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
        <span>{text('monitor.probe.history', { count: historyLength })}</span>
        <span className="tabular-nums">{text('monitor.probe.nextUpdate', { count: countdown })}</span>
      </span>
      <span className="block text-[9px] uppercase leading-none tracking-widest text-muted-foreground">
        <span className="mb-0.5 block">{text('monitor.probe.historyPast')}</span>
        <HistoryDots points={row.timeline} updatedAt={updatedAt} />
        <span className="mt-0.5 block text-right">{text('monitor.probe.historyNow')}</span>
      </span>
    </span>
  </button>
}

export function MonitorProbeSkeleton() {
  const { text } = usePortalPreferences()
  return <div className={gridClass} role="status" aria-busy="true" aria-label={text('common.loadingLabel')}>
    {Array.from({ length: 6 }, (_, index) => <div className={cardClass} key={index} aria-hidden="true">
      <div className="flex items-start gap-3">
        <Skeleton className="size-9 shrink-0 rounded-xl bg-muted" />
        <div className="flex-1 space-y-2"><Skeleton className="h-4 w-2/3 bg-muted" /><Skeleton className="h-3 w-1/2 bg-muted" /></div>
        <Skeleton className="h-6 w-16 rounded-full bg-muted" />
      </div>
      <div className="mt-5 grid grid-cols-2 gap-2"><Skeleton className="h-16 rounded-xl bg-[var(--probe-metric)]" /><Skeleton className="h-16 rounded-xl bg-[var(--probe-metric)]" /></div>
      <Skeleton className="mt-6 h-5 w-full bg-muted" />
    </div>)}
  </div>
}

export function MonitorProbeCards({ rows, period, values, showQuota, updatedAt, now, countdown, onOpen }: {
  rows: MonitorView[]
  period: ProbeWindow
  values: ReadonlyMap<number, number | null | undefined>
  showQuota: boolean
  updatedAt: number
  now: number
  countdown: number
  onOpen: (id: number) => void
}) {
  const { text } = usePortalPreferences()
  if (!rows.length) return <PageState empty={text('monitor.probe.noChannelProbesAreAvailable')} description={text('monitor.probe.emptyDescription')} />

  return <div className={gridClass}>
    {rows.map((row) => <MonitorProbeCard key={row.id} row={row} period={period} value={period === '7d' ? row.availability_7d : values.get(row.id)}
      countdown={countdown} now={now} updatedAt={updatedAt} showQuota={showQuota} onOpen={onOpen} />)}
  </div>
}
