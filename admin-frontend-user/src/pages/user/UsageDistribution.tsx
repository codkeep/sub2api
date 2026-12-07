import { GroupLabel } from '@/components/common/GroupLabel'
import type { GroupAppearance } from '@/lib/group-appearance'
import { useId, useMemo, useState } from 'react'
import { ArcElement, Chart as ChartJS, Tooltip, type ChartData, type ChartOptions } from 'chart.js'
import { Doughnut } from 'react-chartjs-2'
import { formatLocale } from '@/i18n'
import { useReducedMotion } from '@/lib/use-reduced-motion'
import type { UsageRollup } from '@/services/api'
import { useAppStore } from '@/stores/app-store'
import { ChartBodyState, chartCardClass } from './UsageChartLayout'
import { dashboardDistributionColors, distributionColors, finiteNumber, formatChartCost, formatChartTokens, formatDashboardTokens, groupDistributionColors, rankDistribution, type UsageMetric } from './usage-chart'
import type { Translate } from './usage-data'
import { formatUsageUsd } from './usage-format'

ChartJS.register(ArcElement, Tooltip)

const metrics = ['total_tokens', 'actual_cost'] as const
const chartPalettes = { dashboard: dashboardDistributionColors, model: distributionColors, group: groupDistributionColors, endpoint: distributionColors }
const numericCell = 'whitespace-nowrap py-1.5 pl-1 text-right tabular-nums'
type DistributionRow = UsageRollup & { id: string | number; name: string; group?: GroupAppearance }

export function UsageDistribution({ title, column, rows, kind, loading, text }: { title: string; column: string; rows: readonly DistributionRow[]; kind: keyof typeof chartPalettes; loading?: boolean; text: Translate }) {
  const titleId = useId()
  const [metric, setMetric] = useState<UsageMetric>('total_tokens')
  const reduceMotion = useReducedMotion()
  const locale = useAppStore((state) => formatLocale(state.locale))
  const dashboard = kind === 'dashboard'
  const visible = useMemo(() => dashboard ? rows : rankDistribution(rows, metric), [rows, dashboard, metric])
  const values = useMemo(() => visible.map((row) => finiteNumber(row[dashboard ? 'total_tokens' : metric])), [visible, dashboard, metric])
  const formatTokens = (value: number) => dashboard ? formatDashboardTokens(value) : formatChartTokens(value, locale)
  const formatMoney = (value: number) => dashboard ? formatUsageUsd(value) : `$${formatChartCost(value)}`
  const data: ChartData<'doughnut', number[], string> = {
    labels: visible.map((row) => row.name),
    datasets: [{ data: values, backgroundColor: chartPalettes[kind].slice(0, visible.length), ...(dashboard ? {} : { borderWidth: 0 }) }],
  }
  const total = values.reduce((sum, value) => sum + value, 0)
  const options: ChartOptions<'doughnut'> = {
    responsive: true,
    maintainAspectRatio: false,
    ...(reduceMotion ? { animation: false } : {}),
    plugins: {
      legend: { display: false },
      tooltip: { callbacks: { label: ({ label, parsed }) => {
        if (dashboard) return `${label}: ${formatTokens(parsed)} ${text('usage.chart.tokens')}`
        const percentage = total > 0 ? ((parsed / total) * 100).toFixed(1) : '0.0'
        return `${label}: ${metric === 'actual_cost' ? formatMoney(parsed) : formatTokens(parsed)} (${percentage}%)`
      } } },
    },
  }

  return <section aria-labelledby={titleId} aria-busy={loading || undefined} className={chartCardClass}>
    <header className="mb-4 flex items-center justify-between gap-3">
      <h3 className="text-sm font-semibold" id={titleId}>{title}</h3>
      {!dashboard && <div className="inline-flex shrink-0 rounded-lg bg-secondary p-0.5" role="group" aria-label={`${title} · ${text('usage.distribution.metric')}`}>
        {metrics.map((item) => <button type="button" key={item} className="rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm motion-reduce:transition-none" aria-pressed={metric === item} onClick={() => setMetric(item)}>{item === 'total_tokens' ? text('usage.chart.tokens') : text('usage.chart.billedCost')}</button>)}
      </div>}
    </header>
    {loading || (!dashboard && !visible.length) ? <ChartBodyState loading={loading} text={text} /> : <div className="flex flex-col items-center gap-4 sm:flex-row sm:gap-6">
      <div className="relative h-48 w-48 max-w-full shrink-0">
        {visible.length ? <Doughnut data={data} options={options} aria-hidden="true" /> : <ChartBodyState text={text} />}
      </div>
      <div className="max-h-48 w-full min-w-0 flex-1 overflow-auto outline-ring focus-visible:outline" role="region" aria-label={`${title} · ${text('usage.distribution.details')}`} tabIndex={0}>
        <table className="w-full text-xs" aria-labelledby={titleId}>
          <thead><tr className="text-muted-foreground">
            <th scope="col" className="pb-2 text-left">{column}</th>
            {[text('usage.chart.requests'), text('usage.chart.tokens'), text('usage.trend.billed'), text('usage.trend.standard')].map((label) => <th scope="col" className="whitespace-nowrap pb-2 pl-1 text-right" key={label}>{label}</th>)}
          </tr></thead>
          <tbody>{visible.map((row) => <tr key={row.id} className="border-t border-border/60">
            <td className={`${kind === 'endpoint' ? 'max-w-[180px]' : 'max-w-[100px]'} truncate py-1.5 font-medium`} title={row.name}>{kind === 'group' ? <GroupLabel group={row.group} variant="text">{row.name}</GroupLabel> : row.name}</td>
            <td className={`${numericCell} text-muted-foreground`}>{finiteNumber(row.requests).toLocaleString(locale)}</td>
            <td className={`${numericCell} text-muted-foreground`}>{formatTokens(finiteNumber(row.total_tokens))}</td>
            <td className={`${numericCell} text-emerald-700 dark:text-emerald-400`}>{formatMoney(finiteNumber(row.actual_cost))}</td>
            <td className={`${numericCell} text-muted-foreground`}>{formatMoney(finiteNumber(row.cost))}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </div>}
  </section>
}
