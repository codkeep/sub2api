import { useState } from 'react'
import { ArrowRight, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { api } from '@/services/api'
import { usePanelQuery } from '@/services/query-hooks'
import { formatLocale, type Locale } from '@/i18n'
import { rangeForPreset, type DateRange } from './usage-dates'
import { UsageDistribution } from './UsageDistribution'
import { UsageTrend } from './UsageTrend'
import { granularityForRange, type Granularity } from './usage-chart'
import { chartGridClass, UsageChartToolbar } from './UsageChartLayout'
import { count, dateTime, QueryResult, Section, Table } from './shared'
import { formatUsageUsd } from './usage-format'
import { latestFirst, logTokens, type Translate } from './usage-data'

export function DashboardActivity({ text, locale, coreFetching, refreshCore }: { text: Translate; locale: Locale; coreFetching: boolean; refreshCore: () => void }) {
  const [range, setRange] = useState(() => rangeForPreset('last7Days'))
  const [granularity, setGranularity] = useState<Granularity>('day')
  const trendParams = { ...range.dates, granularity }
  const trend = usePanelQuery('usage', ['dashboard-trend', trendParams], (signal) => api.dashboardTrend(trendParams, signal))
  const models = usePanelQuery('usage', ['dashboard-models', range.dates], (signal) => api.dashboardModels(range.dates, signal))
  const recent = usePanelQuery('usage', ['dashboard-recent', range.dates], (signal) => api.usage({ ...range.dates, ...latestFirst, page: 1, page_size: 5 }, signal))
  const fetching = coreFetching || trend.isFetching || models.isFetching || recent.isFetching

  function refresh() {
    refreshCore()
    if (range.preset) {
      const next = rangeForPreset(range.preset)
      if (next.dates.start_date !== range.dates.start_date || next.dates.end_date !== range.dates.end_date) {
        setRange(next)
        return
      }
    }
    void trend.refetch()
    void models.refetch()
    void recent.refetch()
  }

  function chooseRange(value: DateRange) {
    setRange(value)
    setGranularity(granularityForRange(value.dates.start_date, value.dates.end_date))
  }

  return <div className="space-y-4">
    <UsageChartToolbar range={range} onRange={chooseRange} locale={locale} granularity={granularity} onGranularity={setGranularity} text={text}
      actions={<Button type="button" variant="secondary" onClick={refresh} disabled={fetching}><RefreshCw className={fetching ? 'motion-safe:animate-spin' : ''} />{text('common.refresh')}</Button>} />
    {models.isError && <QueryResult query={models}>{() => null}</QueryResult>}
    {trend.isError && <QueryResult query={trend}>{() => null}</QueryResult>}
    <div className={chartGridClass}>
      <UsageDistribution kind="dashboard" title={text('dashboard.activity.usageByModel')} column={text('dashboard.activity.model')} text={text} loading={models.isPending} rows={(models.data?.models ?? []).map((row) => ({ ...row, id: row.model, name: row.model || '—' }))} />
      <UsageTrend trend={trend.data?.trend ?? []} loading={trend.isPending} text={text} />
    </div>
    <Section title={text('dashboard.activity.recentRequests')}>
      <QueryResult query={recent}>{(page) => <Table className="portal-usage-table" rows={page.items} rowKey={(row) => row.id} empty={text('dashboard.activity.noRequestsInThisDateRange')} columns={[
        { label: text('dashboard.activity.time'), render: (row) => dateTime(row.created_at) },
        { label: text('dashboard.activity.model'), render: (row) => <span className="block max-w-[15rem] truncate" title={row.model}>{row.model}</span> },
        { label: 'Tokens', align: 'right', render: (row) => count(logTokens(row)) },
        { label: text('dashboard.activity.billedCost'), align: 'right', render: (row) => formatUsageUsd(row.actual_cost, 4, formatLocale(locale)) },
        { label: text('dashboard.activity.standardCost'), align: 'right', render: (row) => formatUsageUsd(row.total_cost, 4, formatLocale(locale)) },
      ]} />}</QueryResult>
      <Button asChild size="sm" variant="secondary"><Link to="/usage">{text('dashboard.activity.viewAllUsage')}<ArrowRight /></Link></Button>
    </Section>
  </div>
}
