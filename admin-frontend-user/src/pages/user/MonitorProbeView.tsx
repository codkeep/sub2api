import { formatLocale, type MessageKey } from '@/i18n'
import { formatFixed, formatPercent } from '@/lib/number-format'
import { useEffect, useState, type ReactNode } from 'react'
import { useQueries } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { PortalDialog } from '@/components/common/PortalDialog'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { monitorAPI } from '@/services/api'
import { queryKeys } from '@/services/query-keys'
import { usePanelQuery, useUserQueryContext } from '@/services/query-hooks'
import { MonitorProbeCards, MonitorProbeSkeleton, type ProbeWindow } from './MonitorProbeCards'
import { count, QueryResult, Table } from './shared'
import '@/styles/monitor-probe.css'

const windows: ProbeWindow[] = ['7d', '15d', '30d']
const intervalKey = 'sub2api-user-monitor-probe-interval'
// User refresh presets are independent of the admin default for new probes.
const refreshIntervals = [30, 60, 120] as const
type RefreshInterval = 0 | (typeof refreshIntervals)[number]
const defaultRefreshInterval: RefreshInterval = 60
const probeStatuses: Record<string, [MessageKey, string]> = {
  operational: ['monitor.probe.status.operational', 'bg-emerald-500'],
  degraded: ['monitor.probe.status.degraded', 'bg-amber-500'],
  failed: ['monitor.probe.status.failed', 'bg-rose-500'],
  error: ['monitor.probe.status.error', 'bg-rose-500'],
}
const latency = (value: number | null | undefined, locale: string) => value != null && Number.isFinite(value) ? `${formatFixed(value, 0, locale)} ms` : '—'

function ProbeStatus({ status }: { status: string }) {
  const { text } = usePortalPreferences()
  const [messageKey, color] = probeStatuses[status] ?? ['monitor.probe.status.unknown', 'bg-muted-foreground/40']
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium"><span className={cn('size-1.5 rounded-full', color)} aria-hidden="true" />{text(messageKey)}</span>
}

function parseRefreshInterval(value: string | null): RefreshInterval | undefined {
  return value === '0' ? 0 : refreshIntervals.find((seconds) => String(seconds) === value)
}

function readInterval(): RefreshInterval {
  try {
    return parseRefreshInterval(localStorage.getItem(intervalKey)) ?? defaultRefreshInterval
  } catch { return defaultRefreshInterval }
}

function ProbeClock({ interval, pollFrom, tickMs, children }: {
  interval: number
  pollFrom: number
  tickMs: number
  children: (now: number, countdown: number) => ReactNode
}) {
  const [now, setNow] = useState(Date.now)

  useEffect(() => {
    if (!tickMs) return
    const tick = () => { if (!document.hidden) setNow(Date.now()) }
    const timer = window.setInterval(tick, tickMs)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [tickMs])

  const countdown = Math.max(0, Math.ceil(interval - Math.max(0, now - pollFrom) / 1000))
  return children(now, countdown)
}

function ProbeAutoRefresh({ interval, countdown, onIntervalChange }: {
  interval: RefreshInterval
  countdown: number
  onIntervalChange: (seconds: RefreshInterval) => void
}) {
  const { text } = usePortalPreferences()
  return <DropdownMenu modal={false}>
    <DropdownMenuTrigger asChild>
      <Button variant="outline" size="sm" className="gap-1.5 rounded-lg px-2.5 text-xs text-muted-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground [&_svg]:size-3.5">
        <RefreshCw aria-hidden="true" className={interval ? 'motion-safe:animate-spin' : undefined} />
        {interval ? <span className="inline-grid tabular-nums">
          <span aria-hidden="true" className="invisible col-start-1 row-start-1">{text('monitor.probe.autoRefreshCountdown', { count: count(interval) })}</span>
          <span className="col-start-1 row-start-1">{text('monitor.probe.autoRefreshCountdown', { count: count(countdown) })}</span>
        </span> : text('monitor.probe.autoRefresh')}
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="min-w-44">
      <DropdownMenuRadioGroup value={String(interval)} onValueChange={(value) => {
        const selected = parseRefreshInterval(value)
        if (selected !== undefined) onIntervalChange(selected)
      }}>
        <DropdownMenuRadioItem value="0">{text('monitor.probe.autoRefreshOff')}</DropdownMenuRadioItem>
        <DropdownMenuSeparator />
        {refreshIntervals.map((value) => <DropdownMenuRadioItem key={value} value={String(value)}>{text('monitor.probe.everyS', { value: count(value) })}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
}

export function MonitorProbeView({ showQuota }: { showQuota: boolean }) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const context = useUserQueryContext()
  const [period, setPeriod] = useState<ProbeWindow>('7d')
  const [interval, setInterval] = useState(readInterval)
  const [pollingSince, setPollingSince] = useState(Date.now)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const policy = { staleTime: 15_000, refetchOnWindowFocus: interval > 0, refetchInterval: interval ? interval * 1000 : false as const }
  const overview = usePanelQuery('monitor', ['v1'], monitorAPI.list, policy)
  const rows = overview.data?.items ?? []
  const detailIds = period !== '7d' ? rows.map((row) => row.id) : selectedId == null ? [] : [selectedId]
  const details = useQueries({ queries: detailIds.map((id) => ({
    ...policy,
    enabled: context.userId != null,
    queryKey: queryKeys.private(context, 'monitor', 'v1', id),
    queryFn: ({ signal }: { signal: AbortSignal }) => monitorAPI.detail(id, signal),
    refetchIntervalInBackground: false,
  })) })
  const selected = rows.find((row) => row.id === selectedId)
  const selectedDetail = selected ? details[detailIds.indexOf(selected.id)] : undefined
  const values = new Map<number, number | null | undefined>(period === '7d' ? [] : rows.map((row, index) => [
    row.id, details[index]?.data?.models?.find((model) => model.model === row.primary_model)?.[`availability_${period}`],
  ]))
  const pollFrom = Math.max(pollingSince, overview.dataUpdatedAt, overview.errorUpdatedAt)
  const hasResetTime = showQuota && rows.some((row) => row.latest_quota?.success && row.latest_quota.tiers?.some((tier) => tier.reset_at))
  const tickMs = interval > 0 ? 1000 : hasResetTime ? 60_000 : 0
  const isFetching = overview.isFetching || details.some((query) => query.isFetching)
  const refresh = () => Promise.all([overview.refetch(), ...details.map((query) => query.refetch())])

  function changeInterval(seconds: RefreshInterval) {
    setInterval(seconds)
    setPollingSince(Date.now())
    try { localStorage.setItem(intervalKey, String(seconds)) } catch { /* preference is optional */ }
  }

  return <div className="monitor-probe space-y-5">
    <ProbeClock interval={interval} pollFrom={pollFrom} tickMs={tickMs}>{(now, countdown) => <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="text-sm font-semibold">{text('monitor.probe.channelAvailability')}</h2>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <div className="flex gap-0.5 rounded-full bg-muted p-1" role="group" aria-label={text('monitor.probe.availabilityWindow')}>
            {windows.map((value) => <Button key={value} variant="ghost" size="sm" aria-pressed={value === period} onClick={() => setPeriod(value)} className="h-7 rounded-full px-3 text-xs aria-pressed:bg-background">{text('monitor.probe.windowDays', { days: value.slice(0, -1) })}</Button>)}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" size="icon" className="size-8 rounded-lg text-muted-foreground" aria-label={text('common.refresh')} title={text('common.refresh')} disabled={isFetching} onClick={() => void refresh()}>
              <RefreshCw aria-hidden="true" className={isFetching ? 'motion-safe:animate-spin' : undefined} />
            </Button>
            <ProbeAutoRefresh interval={interval} countdown={countdown} onIntervalChange={changeInterval} />
          </div>
        </div>
      </div>
      {overview.isPending ? <MonitorProbeSkeleton /> : <QueryResult query={overview}>{() => (
        <MonitorProbeCards rows={rows} period={period} values={values} showQuota={showQuota} updatedAt={overview.dataUpdatedAt}
          now={now} countdown={countdown} onOpen={setSelectedId} />
      )}</QueryResult>}
    </>}</ProbeClock>
    {selected && selectedDetail && <PortalDialog title={selected.name} description={[selected.provider, selected.group_name].filter(Boolean).join(' / ')} onClose={() => setSelectedId(null)}>
      <QueryResult query={selectedDetail}>{(data) => <Table rows={data.models ?? []} rowKey={(row) => row.model} columns={[
        { label: text('monitor.probe.model'), render: (row) => <span className="font-mono text-xs">{row.model}</span> },
        { label: text('monitor.probe.status'), render: (row) => <ProbeStatus status={row.latest_status} /> },
        ...windows.map((value) => ({ label: text('monitor.probe.windowDays', { days: value.slice(0, -1) }), align: 'right' as const, render: (row: (typeof data.models)[number]) => formatPercent(row[`availability_${value}`], numberLocale, 2) })),
        { label: text('monitor.probe.latestLatency'), render: (row) => latency(row.latest_latency_ms, numberLocale) },
        { label: text('monitor.probe.7dAvgLatency'), render: (row) => latency(row.avg_latency_7d_ms, numberLocale) },
      ]} />}</QueryResult>
    </PortalDialog>}
  </div>
}
