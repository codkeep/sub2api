import { GroupLabel } from '@/components/common/GroupLabel'
import type { GroupAppearance } from '@/lib/group-appearance'
import { formatLocale, type MessageKey } from '@/i18n'
import { Progress } from '@/components/ui/progress'
import { useMemo, useState } from 'react'
import { Activity } from 'lucide-react'
import { PageState } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { formatFixed, formatNumber, formatPercent, formatRatioPercent } from '@/lib/number-format'
import type { MonitorCoverage, MonitorHealth, MonitorHealthState, MonitorLatency, MonitorMatrixRow, MonitorMetrics } from '@/services/api'
import { count, dateTime, Select } from './shared'

export type HealthMode = 'overall' | 'success' | 'ttft' | 'cache'
export const percent = (rate: number | null | undefined, locale: string) => formatRatioPercent(rate, locale, 2)
export const ms = (value: number | null | undefined, locale: string) => value == null || !Number.isFinite(value) ? '—' : `${formatFixed(value, 0, locale)} ms`
export const throughput = (rate: number | null | undefined, locale: string) => formatNumber(rate, locale, { maximumFractionDigits: 2 })
export const tps = (rate: number | null | undefined, locale: string) => throughput(rate == null ? rate : rate / 60, locale)
export const latencyDetail = (stat: MonitorLatency | null | undefined, locale: string) => !stat ? '—' : [stat.avg_ms == null ? null : `AVG ${ms(stat.avg_ms, locale)}`, stat.p90_ms != null ? `P90 ${ms(stat.p90_ms, locale)}` : stat.p95_ms == null ? null : `P95 ${ms(stat.p95_ms, locale)}`].filter(Boolean).join(' · ') || '—'

const tones: Record<MonitorHealthState, [MessageKey, string]> = {
  healthy: ['monitor.traffic.health.healthy', 'bg-emerald-500'], warning: ['monitor.traffic.health.warning', 'bg-amber-500'],
  critical: ['monitor.traffic.health.critical', 'bg-rose-500'], unknown: ['monitor.traffic.health.unknown', 'bg-muted-foreground/25'],
}

function signal(health?: MonitorHealth, metrics?: MonitorMetrics, mode: HealthMode = 'overall'): { state: MonitorHealthState; score?: number | null } {
  if (!health) return { state: 'unknown' }
  if (mode === 'ttft') return metrics?.ttft?.p50_ms == null ? { state: 'unknown' } : { state: health.ttft ?? 'unknown', score: health.ttft_score }
  if (mode === 'success') return { state: health.error_rate ?? 'unknown', score: health.error_rate_score }
  if (mode === 'cache') return { state: health.cache ?? 'unknown', score: health.cache_score }
  return { state: health.overall, score: health.score }
}

export function HealthTag({ health, metrics, mode }: { health?: MonitorHealth; metrics?: MonitorMetrics; mode?: HealthMode }) {
  const { text } = usePortalPreferences()
  const { state, score } = signal(health, metrics, mode)
  const [messageKey, color] = tones[state] ?? tones.unknown
  return <span className="inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-full bg-muted px-2 py-1 text-xs font-medium"><span className={cn('size-1.5 rounded-full', color)} aria-hidden="true" />{text(messageKey)}{score != null && Number.isFinite(score) && <span className="tabular-nums text-muted-foreground">{count(Math.round(score))}</span>}</span>
}

export function TrafficCoverage({ coverage }: { coverage?: MonitorCoverage }) {
  const { text, locale } = usePortalPreferences()
  if (!coverage) return null
  const bootstrap = coverage.bootstrap?.active ? coverage.bootstrap : undefined
  const level = bootstrap && Number.isFinite(bootstrap.progress_percent) ? Math.max(0, Math.min(100, Math.round(bootstrap.progress_percent))) : 0
  return <div className="space-y-3 rounded-xl border border-border/60 bg-card p-3 sm:p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2 text-sm font-medium"><Activity className="size-4 text-muted-foreground" aria-hidden="true" />{bootstrap ? text('monitor.traffic.backfillingHistory') : coverage.coverage_complete ? text('monitor.traffic.fullCoverageForThisWindow') : text('monitor.traffic.partialCoverageForThisWindow')}</div>
      {coverage.data_through && <p className="text-xs tabular-nums text-muted-foreground">{text('monitor.traffic.dataThrough')} {dateTime(coverage.data_through)}</p>}
    </div>
    {bootstrap && <div className="space-y-1.5 text-xs text-muted-foreground"><Progress value={level} max={100} aria-label={text('monitor.traffic.historyBackfillProgress')} className="h-1.5 w-full text-brand" /><p>{formatPercent(level, formatLocale(locale), 0)}{bootstrap.covered_from ? ` · ${text('monitor.traffic.coveredFrom')} ${dateTime(bootstrap.covered_from)}` : ''}{bootstrap.target_start ? ` · ${text('monitor.traffic.targetStart')} ${dateTime(bootstrap.target_start)}` : ''}</p></div>}
    <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
      {coverage.coverage_start && <div className="flex gap-1"><dt>{text('monitor.traffic.coveredFrom2')}</dt><dd className="tabular-nums">{dateTime(coverage.coverage_start)}</dd></div>}
      {coverage.computed_at && <div className="flex gap-1"><dt>{text('monitor.traffic.computedAt')}</dt><dd className="tabular-nums">{dateTime(coverage.computed_at)}</dd></div>}
      {Number.isFinite(coverage.aggregation_lag_seconds) && <div className="flex gap-1"><dt>{text('monitor.traffic.aggregationLag')}</dt><dd className="tabular-nums">{count(coverage.aggregation_lag_seconds)} s</dd></div>}
    </dl>
  </div>
}

function pointSummary(point: MonitorMatrixRow['buckets'][number] | undefined, showThroughput: boolean, locale: string) {
  return point ? {
    success: percent(1 - point.metrics.error_rate, locale), error: percent(point.metrics.error_rate, locale), cache: percent(point.metrics.cache_rate, locale),
    ttft: ms(point.metrics.ttft?.p50_ms, locale), duration: ms(point.metrics.duration?.p50_ms, locale),
    tps: showThroughput ? tps(point.metrics.tpm, locale) : undefined, rpm: showThroughput ? throughput(point.metrics.rpm, locale) : undefined,
  } : undefined
}

const matrixRowKey = (row: MonitorMatrixRow) => JSON.stringify([row.platform, row.group_id ?? null, row.model ?? null])
const matrixGroup = (row: MonitorMatrixRow) => row.group_name || (row.group_id ? `#${row.group_id}` : '')
const matrixLabel = (row: MonitorMatrixRow) => [row.platform, matrixGroup(row), row.model].filter(Boolean).join(' / ')
function matrixDisplay(row: MonitorMatrixRow, groups: ReadonlyMap<number, GroupAppearance>) {
  const name = matrixGroup(row)
  return name ? <>{row.platform && `${row.platform} / `}<GroupLabel group={row.group_id ? groups.get(row.group_id) : undefined} variant="text">{name}</GroupLabel>{row.model && ` / ${row.model}`}</> : matrixLabel(row)
}
const pulsePageSize = 8

export function TrafficPulse({ rows, coverage, mode, showThroughput, groups }: { rows: MonitorMatrixRow[]; coverage: MonitorCoverage; mode: HealthMode; showThroughput: boolean; groups: ReadonlyMap<number, GroupAppearance> }) {
  const { text, locale } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const [page, setPage] = useState(1)
  const [selection, setSelection] = useState<{ key: string; time: string }>()
  const pages = Math.max(1, Math.ceil(rows.length / pulsePageSize))
  const current = Math.min(page, pages)
  const dates = useMemo(() => [...new Set(rows.flatMap((row) => (row.buckets ?? []).map(({ bucket_start }) => bucket_start)))].sort(), [rows])
  const visible = rows.slice((current - 1) * pulsePageSize, current * pulsePageSize)
  const visibleByKey = new Map(visible.map((row) => [matrixRowKey(row), row]))
  const chosen = visible.find((row) => selection?.key === matrixRowKey(row)) ?? visible[0]
  const finalPoint = chosen?.buckets?.at(-1)
  const bucket = chosen?.buckets?.find((point) => selection?.time === point.bucket_start) ?? (selection?.key === (chosen ? matrixRowKey(chosen) : undefined) && dates.includes(selection?.time ?? '') ? undefined : finalPoint)
  const selectedDate = bucket?.bucket_start ?? (selection?.key === (chosen ? matrixRowKey(chosen) : undefined) && dates.includes(selection?.time ?? '') ? selection?.time : finalPoint?.bucket_start)
  const summary = pointSummary(bucket, showThroughput, numberLocale)
  const first = dates[0]; const last = dates.at(-1)
  if (!rows.length) return <PageState title={text('monitor.traffic.noHealthDataForThisView')} description={text('monitor.traffic.tryAnotherGroupingOrClearYour')} />
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">{Object.values(tones).map(([messageKey, color]) => <span key={messageKey} className="inline-flex items-center gap-1.5"><i aria-hidden="true" className={cn('size-1.5 rounded-full', color)} />{text(messageKey)}</span>)}{coverage.bucket_seconds > 0 && <span className="ml-auto">{text('monitor.traffic.perInterval')} {count(coverage.bucket_seconds / 60)} min</span>}</div>
    {dates.length ? <div className="max-w-full overflow-x-auto rounded-lg border border-border/60" role="region" tabIndex={0} aria-label={text('monitor.traffic.healthTimelineMatrix')}>
      <div className="w-max min-w-full divide-y">
        <div className="flex items-center gap-3 bg-muted/50 px-3 py-2 text-xs text-muted-foreground"><span className="w-40 shrink-0">{text('monitor.traffic.dimension')}</span><span className="flex flex-1 justify-between gap-3 tabular-nums"><span>{dateTime(first)}</span><span>{dateTime(last)}</span></span></div>
        {visible.map((row) => {
          const key = matrixRowKey(row)
          const buckets = new Map((row.buckets ?? []).map((point) => [point.bucket_start, point]))
          return <div className="flex items-center gap-3 px-3 py-2.5" key={key}><div className="w-40 shrink-0"><p className="truncate text-xs font-medium" title={matrixLabel(row)}>{matrixDisplay(row, groups)}</p><div className="mt-1"><HealthTag health={row.health} metrics={row.metrics} mode={mode} /></div></div>
            <div className="flex flex-1 items-center gap-0.5" aria-hidden="true">{dates.map((time) => {
              const point = buckets.get(time)
              const { state } = signal(point?.health, point?.metrics, mode)
              const [messageKey, color] = tones[state] ?? tones.unknown
              const selected = row === chosen && time === selectedDate
              return <button key={time} type="button" tabIndex={-1} title={`${dateTime(time)} · ${point ? text(messageKey) : text('monitor.traffic.noData')}`} onMouseDown={(event) => event.preventDefault()} onClick={() => setSelection({ key, time })} className={cn('h-6 min-w-[5px] flex-1 rounded-[2px] hover:opacity-100', color, selected ? 'ring-1 ring-foreground ring-offset-1 ring-offset-card' : 'opacity-75')} />
            })}</div>
          </div>
        })}
      </div>
    </div> : <p className="text-sm text-muted-foreground">{text('monitor.traffic.noIntervalsAreAvailableYet')}</p>}
    {chosen && dates.length > 0 && <div className="grid gap-3 rounded-lg bg-muted/45 p-3">
      <div className="grid gap-2 sm:grid-cols-2"><label className="grid min-w-0 gap-1 text-xs text-muted-foreground">{text('monitor.traffic.inspectDimension')}<Select className="h-8 text-xs" value={matrixRowKey(chosen)} renderOption={(value, label) => {
        const row = visibleByKey.get(value)
        return row ? matrixDisplay(row, groups) : label
      }} onValueChange={(next) => { const key = next; setSelection({ key, time: selectedDate ?? (last || '') }) }}>{visible.map((row) => <option key={matrixRowKey(row)} value={matrixRowKey(row)}>{matrixLabel(row)}</option>)}</Select></label><label className="grid min-w-0 gap-1 text-xs text-muted-foreground">{text('monitor.traffic.timeInterval')}<Select className="h-8 text-xs" value={selectedDate ?? ''} onValueChange={(next) => setSelection({ key: matrixRowKey(chosen), time: next })}><option value="" disabled>{text('monitor.traffic.selectAnInterval')}</option>{dates.map((time) => <option key={time} value={time}>{dateTime(time)}</option>)}</Select></label></div>
      <div aria-live="polite" className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs tabular-nums text-muted-foreground">{summary && bucket ? <><HealthTag health={bucket.health} metrics={bucket.metrics} mode={mode} /><span>{text('monitor.traffic.success')} {summary.success}</span><span>{text('monitor.traffic.errors')} {summary.error}</span><span title={latencyDetail(bucket.metrics.ttft, numberLocale)}>{text('monitor.traffic.ttft')} P50 {summary.ttft}</span><span title={latencyDetail(bucket.metrics.duration, numberLocale)}>{text('monitor.traffic.duration')} P50 {summary.duration}</span><span>{text('monitor.traffic.cacheRate')} {summary.cache}</span>{showThroughput && <><span>TPS {summary.tps}</span><span>RPM {summary.rpm}</span></>}</> : text('monitor.traffic.noDataForThisInterval')}</div>
    </div>}
    {pages > 1 && <div className="flex items-center justify-end gap-2 text-xs tabular-nums text-muted-foreground"><span>{count(current)} / {count(pages)}</span><Button variant="outline" size="sm" disabled={current === 1} onClick={() => setPage(current - 1)}>{text('common.previous')}</Button><Button variant="outline" size="sm" disabled={current === pages} onClick={() => setPage(current + 1)}>{text('common.next')}</Button></div>}
  </div>
}
