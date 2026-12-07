import { useId } from 'react'
import { Chart as ChartJS, CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend, Filler, type ChartData, type ChartDataset, type ChartOptions } from 'chart.js'
import { Line } from 'react-chartjs-2'
import { formatLocale, type MessageKey } from '@/i18n'
import { useReducedMotion } from '@/lib/use-reduced-motion'
import { useAppStore } from '@/stores/app-store'
import { ChartBodyState, chartCardClass } from './UsageChartLayout'
import { cacheHitPercent, finiteNumber, formatChartCost, formatChartTokens, type TrendPoint } from './usage-chart'
import type { Translate } from './usage-data'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Tooltip, Legend, Filler)

const tokenSeries = [
  ['input_tokens', '#3b82f6', 'usage.trend.input'],
  ['output_tokens', '#10b981', 'usage.trend.output'],
  ['cache_creation_tokens', '#f59e0b', 'usage.trend.cacheCreation'],
  ['cache_read_tokens', '#06b6d4', 'usage.trend.cacheRead'],
] as const satisfies readonly (readonly [keyof TrendPoint, string, MessageKey])[]
const cacheHitColor = '#8b5cf6'

export function UsageTrend({ trend, loading, text }: { trend: readonly TrendPoint[]; loading?: boolean; text: Translate }) {
  const titleId = useId()
  const theme = useAppStore((state) => state.theme)
  const locale = useAppStore((state) => formatLocale(state.locale))
  const reduceMotion = useReducedMotion()
  const color = theme === 'dark' ? '#e5e7eb' : '#374151'
  const grid = theme === 'dark' ? '#374151' : '#e5e7eb'
  const data: ChartData<'line', number[], string> & { datasets: Array<ChartDataset<'line', number[]> & { id: string }> } = {
    labels: trend.map((point) => point.date),
    datasets: [
      ...tokenSeries.map(([key, ink, label]) => ({ id: key, label: text(label), data: trend.map((point) => finiteNumber(point[key])), borderColor: ink, backgroundColor: `${ink}20`, fill: true, tension: 0.3 })),
      { id: 'cache_hit_rate', label: text('usage.trend.cacheHitRate'), data: trend.map(cacheHitPercent), borderColor: cacheHitColor, backgroundColor: `${cacheHitColor}20`, borderDash: [5, 5], fill: false, tension: 0.3, yAxisID: 'yPercent' },
    ],
  }
  const ticks = { color, font: { size: 10 } }
  const options: ChartOptions<'line'> = {
    responsive: true,
    maintainAspectRatio: false,
    ...(reduceMotion ? { animation: false } : {}),
    interaction: { intersect: false, mode: 'index' },
    plugins: {
      legend: { position: 'top', labels: { color, usePointStyle: true, pointStyle: 'circle', padding: 15, font: { size: 11 } } },
      tooltip: {
        callbacks: {
          label: ({ dataset, parsed }) => `${dataset.label}: ${dataset.yAxisID === 'yPercent' ? `${(parsed.y ?? 0).toFixed(1)}%` : formatChartTokens(parsed.y ?? 0, locale)}`,
          footer: ([first]) => {
            const point = first ? trend[first.dataIndex] : undefined
            return point ? `${text('usage.trend.billed')}: $${formatChartCost(finiteNumber(point.actual_cost))} | ${text('usage.trend.standard')}: $${formatChartCost(finiteNumber(point.cost))}` : ''
          },
        },
      },
    },
    scales: {
      x: { grid: { color: grid }, ticks },
      y: { grid: { color: grid }, ticks: { ...ticks, callback: (value) => formatChartTokens(Number(value), locale) } },
      yPercent: { position: 'right', min: 0, max: 100, grid: { drawOnChartArea: false }, ticks: { color: cacheHitColor, font: { size: 10 }, callback: (value) => `${value}%` } },
    },
  }

  return <section aria-labelledby={titleId} aria-busy={loading || undefined} className={chartCardClass}>
    <h3 className="mb-4 text-sm font-semibold" id={titleId}>{text('usage.trend.tokenUsageTrend')}</h3>
    {loading || !trend.length ? <ChartBodyState loading={loading} text={text} /> : <div className="relative h-48 min-w-0"><Line role="img" aria-labelledby={titleId} data={data} options={options} datasetIdKey="id" /></div>}
  </section>
}
