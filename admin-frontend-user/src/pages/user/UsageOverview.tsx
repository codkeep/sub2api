import type { GroupAppearance } from '@/lib/group-appearance'
import * as Tooltip from '@radix-ui/react-tooltip'
import { Box, Clock3, DollarSign, FileText, Info, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { formatLocale, type Locale } from '@/i18n'
import { cn } from '@/lib/utils'
import type { DashboardSnapshot, UsageAggregate } from '@/services/api'
import { UsageDistribution } from './UsageDistribution'
import { UsageTrend } from './UsageTrend'
import { chartGridClass } from './UsageChartLayout'
import { formatChartTokens } from './usage-chart'
import { formatAverageDuration, formatUsageUsd } from './usage-format'
import type { Translate } from './usage-data'

function UsageMetric({ label, value, exact, detail, icon: Icon, tint, valueClass }: { label: string; value: string; exact?: string; detail?: ReactNode; icon: LucideIcon; tint: string; valueClass?: string }) {
  return <div className="portal-panel-surface relative grid min-w-0 content-center rounded-xl p-3 ps-12 sm:p-4 sm:ps-16">
    <dt className="text-xs font-medium text-muted-foreground">
      <span className={cn('absolute start-3 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-lg sm:start-4 sm:size-9', tint)} aria-hidden="true"><Icon className="size-4 sm:size-5" strokeWidth={1.75} /></span>
      {label}
    </dt>
    <dd className={cn('mt-0.5 text-lg font-semibold leading-tight tracking-tight tabular-nums [overflow-wrap:anywhere] sm:text-xl', valueClass)} title={exact}>{value}</dd>
    {detail != null && <dd className="mt-0.5 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">{detail}</dd>}
  </div>
}

function CacheTokenDetails({ read, creation, text }: { read: string; creation: string; text: Translate }) {
  const label = text('usage.overview.cacheBreakdown')
  return <Tooltip.Provider delayDuration={180}>
    <Tooltip.Root>
      <Tooltip.Trigger type="button" className="inline-flex size-4 cursor-help items-center justify-center rounded-full align-middle text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2" aria-label={label}>
        <Info className="size-3.5" aria-hidden="true" />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content sideOffset={7} collisionPadding={8} className="ui-tooltip-content portal-popover min-w-48 max-w-[calc(100vw-1rem)] rounded-lg bg-popover px-3 py-2.5 text-xs text-popover-foreground ring-1 ring-border/60">
          <p className="mb-1.5 font-medium">{label}</p>
          <div className="flex items-center justify-between gap-4"><span className="text-muted-foreground">{text('usage.overview.cacheCreation')}</span><span className="tabular-nums">{creation}</span></div>
          <div className="mt-1 flex items-center justify-between gap-4"><span className="text-muted-foreground">{text('usage.overview.cacheRead')}</span><span className="tabular-nums">{read}</span></div>
          <Tooltip.Arrow className="fill-popover" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  </Tooltip.Provider>
}

export function UsageSummary({ stats, locale, text }: { stats: UsageAggregate; locale: Locale; text: Translate }) {
  const localeId = formatLocale(locale)
  const exact = (value: number) => value.toLocaleString(localeId)
  const tokens = (value: number) => formatChartTokens(value, localeId)
  const total = stats.total_tokens ?? 0
  const cacheCreation = stats.total_cache_creation_tokens ?? 0
  const cacheRead = stats.total_cache_read_tokens ?? 0
  const cacheTotal = stats.total_cache_tokens ?? cacheCreation + cacheRead
  return <dl className="portal-usage-stat-grid grid min-w-0 grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
    <UsageMetric label={text('usage.overview.totalRequests')} value={exact(stats.total_requests ?? 0)} detail={text('usage.overview.inSelectedRange')} icon={FileText} tint="bg-blue-500/10 text-blue-700 dark:text-blue-300" />
    <UsageMetric label={text('usage.overview.totalTokens')} value={tokens(total)} exact={exact(total)} icon={Box} tint="bg-amber-500/10 text-amber-700 dark:text-amber-300" detail={<span className="flex flex-wrap items-center gap-x-1 gap-y-0.5 tabular-nums">
      <span title={exact(stats.total_input_tokens ?? 0)}>{text('usage.overview.input')}: {tokens(stats.total_input_tokens ?? 0)}</span><span aria-hidden="true">/</span>
      <span title={exact(stats.total_output_tokens ?? 0)}>{text('usage.overview.output')}: {tokens(stats.total_output_tokens ?? 0)}</span><span aria-hidden="true">/</span>
      <span className="inline-flex max-w-full items-center gap-0.5 [&>button]:shrink-0"><span title={exact(cacheTotal)}>{text('usage.overview.cacheTotal')}: {tokens(cacheTotal)}</span><CacheTokenDetails read={tokens(cacheRead)} creation={tokens(cacheCreation)} text={text} /></span>
    </span>} />
    <UsageMetric label={text('usage.overview.totalCost')} value={formatUsageUsd(stats.total_actual_cost ?? 0, 4, localeId)} detail={<>{text('usage.overview.standardCost')} <s className="tabular-nums">{formatUsageUsd(stats.total_cost ?? 0, 4, localeId)}</s></>} icon={DollarSign} tint="bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" valueClass="text-emerald-700 dark:text-emerald-300" />
    <UsageMetric label={text('usage.overview.averageLatency')} value={formatAverageDuration(stats.average_duration_ms ?? 0, localeId)} icon={Clock3} tint="bg-violet-500/10 text-violet-700 dark:text-violet-300" />
  </dl>
}

const emptyRows = [] as const

export function UsageBreakdown({ snapshot, stats, loading, text, groups }: { snapshot?: DashboardSnapshot; stats?: UsageAggregate; loading?: boolean; text: Translate; groups: ReadonlyMap<number, GroupAppearance> }) {
  return <div className="space-y-4">
    <div className={chartGridClass}>
      <UsageDistribution kind="model" title={text('usage.overview.usageByModel')} column={text('usage.overview.model')} text={text} loading={loading} rows={snapshot?.models?.map((row) => ({ ...row, id: row.model, name: row.model || '—' })) ?? emptyRows} />
      <UsageDistribution kind="group" title={text('usage.overview.usageByGroup')} column={text('usage.overview.group')} text={text} loading={loading} rows={snapshot?.groups?.map((row) => ({ ...row, id: row.group_id, group: groups.get(row.group_id), name: row.group_name || text('usage.overview.ungrouped') })) ?? emptyRows} />
    </div>
    <div className={chartGridClass}>
      <UsageDistribution kind="endpoint" title={text('usage.overview.usageByIncomingEndpoint')} column={text('usage.overview.endpoint')} text={text} rows={stats?.endpoints?.map((row) => ({ ...row, id: row.endpoint, name: row.endpoint || '—' })) ?? emptyRows} />
      <UsageTrend trend={snapshot?.trend ?? emptyRows} loading={loading} text={text} />
    </div>
  </div>
}
