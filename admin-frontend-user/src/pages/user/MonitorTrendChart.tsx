import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Filler, type ChartData, type ChartOptions } from 'chart.js'
import { ChartNoAxesCombined } from 'lucide-react'
import { Line } from 'react-chartjs-2'
import { PageState } from '@/components/common/PageState'
import { Button } from '@/components/ui/button'
import { formatLocale, type MessageKey } from '@/i18n'
import { formatNumber, formatPercent } from '@/lib/number-format'
import { useReducedMotion } from '@/lib/use-reduced-motion'
import type { MonitorCoverage } from '@/services/api'
import { useAppStore } from '@/stores/app-store'
import { usePortalPreferences } from '@/components/layout/portal'
import { formatMonitorChartMs, smoothMonitorTrend, type MonitorTrendPoint } from './monitor-chart'
import { applyWheelZoom, clientXRatio, DEFAULT_ZOOM, isZoomed, sliceByZoom } from './monitor-chart-zoom'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Filler)

const chartHeight = 'h-[280px] sm:h-[300px]'
const series = [
  { id: 'error', legend: 'monitor.traffic.line.errorLegend', label: 'monitor.traffic.line.errorDataset', ink: '#ef4444', fill: 'rgba(239, 67, 67, 0.10)', axis: 'yPct', read: (p) => (p.metrics.error_rate || 0) * 100 },
  { id: 'cache', legend: 'monitor.traffic.line.cacheLegend', label: 'monitor.traffic.line.cacheDataset', ink: '#10b981', fill: 'rgba(16, 185, 129, 0.08)', axis: 'yPct', read: (p) => (p.metrics.cache_rate || 0) * 100 },
  { id: 'ttft', legend: 'monitor.traffic.line.ttftLegend', label: 'monitor.traffic.line.ttftDataset', ink: '#0ea5e9', fill: 'rgba(14, 165, 233, 0.08)', axis: 'yTtft', read: (p) => p.metrics.ttft?.p50_ms ?? null },
] as const satisfies readonly { id: string; legend: MessageKey; label: MessageKey; ink: string; fill: string; axis: string; read: (point: MonitorTrendPoint) => number | null }[]

export function MonitorTrendChart({ trend, coverage, loading }: { trend: MonitorTrendPoint[]; coverage?: MonitorCoverage; loading?: boolean }) {
  const { text } = usePortalPreferences()
  const titleId = useId()
  const descriptionId = useId()
  const instructionsId = useId()
  const dark = useAppStore((state) => state.theme === 'dark')
  const locale = useAppStore((state) => formatLocale(state.locale))
  const reduceMotion = useReducedMotion()
  const chart = useRef<HTMLDivElement>(null)
  const [zoomState, setZoomState] = useState(() => ({ source: trend, zoom: DEFAULT_ZOOM }))
  const zoom = zoomState.source === trend ? zoomState.zoom : DEFAULT_ZOOM
  const ordered = useMemo(() => trend.filter((point) => Number.isFinite(Date.parse(point.bucket_start))).sort((a, b) => Date.parse(a.bucket_start) - Date.parse(b.bucket_start)), [trend])
  const hasPlot = !loading && ordered.length > 0
  const canZoom = ordered.length > 1

  useEffect(() => {
    const element = chart.current
    if (!element || !hasPlot || !canZoom) return
    function onWheel(event: WheelEvent) {
      // Don't suppress the browser's zoom gesture. Plain wheel zooms; shift/horizontal wheel pans.
      if (event.ctrlKey || event.metaKey) return
      event.preventDefault()
      const ratio = clientXRatio(event.clientX, element)
      setZoomState((prev) => ({ source: trend, zoom: applyWheelZoom(prev.source === trend ? prev.zoom : DEFAULT_ZOOM, event, ratio) }))
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [trend, hasPlot, canZoom])

  const data = useMemo<ChartData<'line', (number | null)[], string>>(() => {
    const points = sliceByZoom(ordered, zoom)
    const formatDate = new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    return {
      labels: points.map((p) => formatDate.format(new Date(p.bucket_start))),
      datasets: series.map(({ id, label, ink, fill, axis, read }) => ({
        id, label: text(label), data: smoothMonitorTrend(points.map(read)), borderColor: ink, backgroundColor: fill, yAxisID: axis,
        tension: 0.4, cubicInterpolationMode: 'monotone', fill: id === 'error' ? 'origin' : false,
        pointRadius: 0, pointHoverRadius: 4, pointHitRadius: 10, borderWidth: 2, ...(id === 'ttft' ? { spanGaps: true } : {}),
      })),
    }
  }, [ordered, zoom, locale, text])

  const color = dark ? '#9ca3af' : '#6b7280'
  const grid = dark ? '#374151' : '#f3f4f6'
  const ttftInk = series[2].ink
  const options: ChartOptions<'line'> = {
    responsive: true,
    maintainAspectRatio: false,
    ...(reduceMotion ? { animation: false } : {}),
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: dark ? '#1f2937' : '#ffffff', titleColor: dark ? '#f3f4f6' : '#111827', bodyColor: dark ? '#d1d5db' : '#4b5563',
        borderColor: grid, borderWidth: 1, padding: 10, displayColors: true,
        callbacks: { label: ({ dataset, parsed: { y } }) => {
          if (y == null) return `${dataset.label}: —`
          if (dataset.yAxisID === 'yTtft') return `${dataset.label}: ${formatMonitorChartMs(y, locale)}`
          const digits = y < 1 ? 2 : 1
          return `${dataset.label}: ${formatPercent(y, locale, digits)}`
        } },
      },
    },
    scales: {
      x: { ticks: { color, maxRotation: 0, autoSkip: true, maxTicksLimit: 8, autoSkipPadding: 10, font: { size: 10 } }, grid: { display: false } },
      yPct: { type: 'linear', position: 'left', min: 0, suggestedMax: 100, ticks: { color, font: { size: 10 }, callback: (v) => formatPercent(Number(v), locale) }, grid: { color: grid }, border: { dash: [4, 4] }, title: { display: true, text: text('monitor.traffic.line.percentAxis'), color, font: { size: 11 } } },
      yTtft: { type: 'linear', position: 'right', min: 0, ticks: { color: ttftInk, font: { size: 10 }, callback: (v) => formatMonitorChartMs(Number(v), locale) }, grid: { display: false }, title: { display: true, text: text('monitor.traffic.line.ttftP50'), color: ttftInk, font: { size: 11 } } },
    },
  }
  const minutes = (coverage?.bucket_seconds || 60) / 60
  const bucketSize = (value: number) => formatNumber(value, locale)
  const bucket = minutes < 60 ? text('monitor.traffic.line.bucketMinutes', { count: bucketSize(minutes) }) : minutes < 1440 ? text('monitor.traffic.line.bucketHours', { count: bucketSize(minutes / 60) }) : text('monitor.traffic.line.bucketDays', { count: bucketSize(minutes / 1440) })
  const reset = () => setZoomState({ source: trend, zoom: DEFAULT_ZOOM })

  return <section className="portal-panel-surface flex min-h-[360px] min-w-0 flex-col overflow-hidden rounded-3xl p-6" aria-labelledby={titleId} aria-busy={loading || undefined}>
    <header className="mb-4 flex shrink-0 flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><h3 id={titleId} className="flex items-center gap-2 text-sm font-bold"><ChartNoAxesCombined className="size-4 text-sky-500" aria-hidden="true" />{text('monitor.traffic.line.title')}</h3><p id={descriptionId} className="mt-0.5 text-xs text-muted-foreground">{text('monitor.traffic.line.description')}</p></div>
      <div className="flex w-full min-w-0 flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground sm:w-auto">
        {series.map(({ id, legend, ink }) => <span className="inline-flex items-center gap-1" key={id}><span className="size-2 shrink-0 rounded-full" style={{ background: ink }} aria-hidden="true" />{text(legend)}</span>)}
        <span className="shrink-0 rounded-full bg-muted px-2 py-1 font-medium">{bucket}</span>
        <Button type="button" variant="outline" size="sm" className="h-auto shrink-0 rounded-lg px-2 py-1 text-[11px]" disabled={!isZoomed(zoom)} onClick={reset}>{text('monitor.traffic.line.resetZoom')}</Button>
      </div>
    </header>
    <div className="min-h-0 flex-1">
      {loading ? <div role="status" className={`${chartHeight} flex items-center justify-center text-sm text-muted-foreground motion-safe:animate-pulse`}>{text('common.loadingLabel')}</div>
        : hasPlot ? <div ref={chart} className={`${chartHeight} relative min-w-0 outline-ring focus-visible:outline`} tabIndex={canZoom ? 0 : undefined} role="group" aria-labelledby={titleId} aria-describedby={canZoom ? `${descriptionId} ${instructionsId}` : descriptionId} onKeyDown={(event) => {
          if (!canZoom || event.altKey || event.ctrlKey || event.metaKey) return
          if (event.key === 'Home') { event.preventDefault(); reset(); return }
          const deltaY = event.key === '+' || event.key === '=' ? -100 : event.key === '-' ? 100 : 0
          const deltaX = event.key === 'ArrowLeft' ? -100 : event.key === 'ArrowRight' ? 100 : 0
          if (!deltaX && !deltaY) return
          event.preventDefault()
          setZoomState({ source: trend, zoom: applyWheelZoom(zoom, { deltaX, deltaY, shiftKey: false }, 0.5) })
        }}><span id={instructionsId} className="sr-only">{text('monitor.traffic.line.keyboardZoom')}</span><Line data={data} options={options} datasetIdKey="id" role="img" aria-labelledby={titleId} /></div>
          : <div className={`${chartHeight} flex items-center justify-center`}><PageState title={text('monitor.traffic.noTrendDataForThisWindow')} description={text('monitor.traffic.tryAnotherGroupingOrClearYour')} /></div>}
    </div>
  </section>
}
