import { Activity, ArrowDownLeft, Boxes, Coins, Gauge, Timer, Waypoints } from 'lucide-react'
import { StatCard } from '@/components/common/StatCard'
import type { DashboardStats } from '@/types'
import { amount, count, dateTime } from './shared'
import { formatDashboardTokens } from './usage-chart'
import { formatAverageDuration, formatUsageUsd } from './usage-format'
import type { Translate } from './usage-data'

const windows = [ ['daily', 'dashboard.metrics.window.daily'], ['weekly', 'dashboard.metrics.window.weekly'], ['monthly', 'dashboard.metrics.window.monthly'] ] as const

type Window = typeof windows[number][0]
type Quota = { platform: string } & Partial<Record<`${Window}_limit_usd` | `${Window}_usage_usd`, number | null>> & Partial<Record<`${Window}_window_resets_at`, string | null>>
export type PlatformQuotas = { platform_quotas: Quota[] }

export function DashboardMetrics({ data, frozenBalance, text, locale }: { data: DashboardStats; frozenBalance?: number; text: Translate; locale: string }) {
  const cost = (value?: number | null) => formatUsageUsd(value, 4, locale)
  const tokenDetail = (input: number, output: number, cacheRead: number, cacheWrite: number) => <>
    {text('dashboard.metrics.in')} {formatDashboardTokens(input)} · {text('dashboard.metrics.out')} {formatDashboardTokens(output)} · {text('dashboard.metrics.cache')} {formatDashboardTokens(Number.isFinite(cacheRead) && Number.isFinite(cacheWrite) ? cacheRead + cacheWrite : undefined)}
  </>
  return <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
    <StatCard title={text('dashboard.metrics.requestsToday')} value={count(data.today_requests)} detail={text('dashboard.metrics.total', { count: count(data.total_requests) })} icon={<Activity size={16} />} />
    <StatCard title={text('dashboard.metrics.spendToday')} value={cost(data.today_actual_cost)} detail={text('dashboard.metrics.standard', { amount: cost(data.today_cost) })} icon={<Coins size={16} />} />
    <StatCard title={text('dashboard.metrics.totalSpend')} value={cost(data.total_actual_cost)} detail={text('dashboard.metrics.standard', { amount: cost(data.total_cost) })} icon={<Coins size={16} />} />
    <StatCard title={text('dashboard.metrics.tokensToday')} value={formatDashboardTokens(data.today_tokens)} detail={tokenDetail(data.today_input_tokens, data.today_output_tokens, data.today_cache_read_tokens, data.today_cache_creation_tokens)} icon={<Boxes size={16} />} />
    <StatCard title={text('dashboard.metrics.totalTokens')} value={formatDashboardTokens(data.total_tokens)} detail={tokenDetail(data.total_input_tokens, data.total_output_tokens, data.total_cache_read_tokens, data.total_cache_creation_tokens)} icon={<Boxes size={16} />} />
    <StatCard title={text('dashboard.metrics.apiKeys')} value={count(data.total_api_keys)} detail={<>{text('dashboard.metrics.active', { count: count(data.active_api_keys) })}{frozenBalance ? ` · ${text('dashboard.metrics.frozenBalance')} ${amount(frozenBalance)}` : null}</>} icon={<ArrowDownLeft size={16} />} />
    <StatCard title={text('dashboard.metrics.requestsPerMinute')} value={count(data.rpm)} detail={<>{formatDashboardTokens(data.tpm)} TPM · {text('dashboard.metrics.5MinAverage')}</>} icon={<Gauge size={16} />} />
    <StatCard title={text('dashboard.metrics.averageLatency')} value={formatAverageDuration(data.average_duration_ms, locale)} icon={<Timer size={16} />} />
  </div>
}

const platformNames = new Map([['anthropic', 'Claude'], ['openai', 'OpenAI'], ['gemini', 'Gemini'], ['antigravity', 'Antigravity'], ['grok', 'Grok'], ['kimi', 'Kimi'], ['zhipu', 'Zhipu GLM'], ['deepseek', 'DeepSeek'], ['minimax', 'MiniMax'], ['typesafe', 'TypeSafe / Jev']])
const platformOrder = ['anthropic', 'openai', 'gemini', 'antigravity', 'grok', 'typesafe']
const orderOf = (platform: string) => platformOrder.includes(platform) ? platformOrder.indexOf(platform) : platformOrder.length

function QuotaWindows({ quota, text, locale }: { quota: Quota; text: Translate; locale: string }) {
  return <div className="mt-3 space-y-2 border-t pt-2">{windows.map(([window, messageKey]) => {
    const limit = quota[`${window}_limit_usd`]
    if (limit == null) return null
    const used = quota[`${window}_usage_usd`] ?? 0
    const reset = quota[`${window}_window_resets_at`]
    const percent = limit > 0 ? Math.min(100, Math.max(0, used / limit * 100)) : 100
    const display = limit === 0 ? text('dashboard.metrics.disabled') : `${formatUsageUsd(used, 2, locale)} / ${formatUsageUsd(limit, 2, locale)}`
    const bar = limit === 0 || percent >= 95 ? 'bg-destructive' : percent >= 75 ? 'bg-amber-500' : 'bg-brand'
    return <div key={window} className="space-y-1"><div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs"><span className="text-muted-foreground">{text(messageKey)}</span><span className={limit === 0 ? 'text-destructive' : 'tabular-nums'}>{display}</span></div>
      <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-muted"><div className={`h-full rounded-full ${bar}`} style={{ width: `${percent}%` }} /></div>
      {limit > 0 && reset && <p className="text-[.675rem] text-muted-foreground">{text('dashboard.metrics.resets')} · {dateTime(reset)}</p>}
    </div>
  })}</div>
}

const hasLimit = (quota?: Quota) => quota != null && windows.some(([window]) => quota[`${window}_limit_usd`] != null)

export function DashboardPlatforms({ stats, quotas, text, locale }: { stats?: DashboardStats; quotas: Quota[]; text: Translate; locale: string }) {
  const activity = new Map((stats?.by_platform ?? []).map((row) => [row.platform, row] as const))
  const caps = new Map(quotas.map((row) => [row.platform, row] as const))
  const platforms = [...new Set([...activity.keys(), ...quotas.filter(hasLimit).map((row) => row.platform)])]
  platforms.sort((a, b) => orderOf(a) - orderOf(b) || a.localeCompare(b))
  const attributed = [...activity.values()]
  const residual = {
    total: Math.max(0, (stats?.total_actual_cost ?? 0) - attributed.reduce((sum, row) => sum + row.total_actual_cost, 0)),
    today: Math.max(0, (stats?.today_actual_cost ?? 0) - attributed.reduce((sum, row) => sum + row.today_actual_cost, 0)),
  }
  const showResidual = residual.today > 0.0001 || residual.total > 0.0001
  if (!platforms.length && !showResidual) return null
  const rows = platforms.map((platform) => {
    const row = activity.get(platform)
    return { key: platform, name: platformNames.get(platform) ?? platform, quota: caps.get(platform), today: row?.today_actual_cost ?? 0, total: row?.total_actual_cost ?? 0, requests: row?.total_requests ?? 0, tokens: row?.total_tokens ?? 0 }
  })
  if (showResidual) rows.push({ key: '__other__', name: text('dashboard.metrics.other'), quota: undefined, ...residual, requests: 0, tokens: 0 })
  return <section className="space-y-3" aria-label={text('dashboard.metrics.platformUsageAndLimits')}>
    <header className="flex flex-wrap items-center gap-2"><Waypoints className="size-4 text-muted-foreground" aria-hidden="true" /><h3 className="font-semibold">{text('dashboard.metrics.platformUsageAndLimits')}</h3><span className="ml-auto text-xs text-muted-foreground">{text('dashboard.metrics.platforms', { count: count(platforms.length) })}</span></header>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{rows.map(({ key, name, today, total, requests, tokens, quota }) => <div key={key} className="min-w-0 rounded-xl border bg-card p-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2"><h4 className="break-words font-semibold">{name}</h4><span className="font-semibold tabular-nums" title={text('dashboard.metrics.totalBilledCost')}>{stats ? formatUsageUsd(total, 4, locale) : '—'}</span></div>
      <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-2 gap-y-1 text-xs tabular-nums"><dt className="text-muted-foreground">{text('dashboard.metrics.spendToday')}</dt><dd className="text-right">{stats ? formatUsageUsd(today, 4, locale) : '—'}</dd><dt className="text-muted-foreground">{text('dashboard.metrics.requests')}</dt><dd className="text-right">{key === '__other__' || !stats ? '—' : count(requests)}</dd><dt className="text-muted-foreground">Tokens</dt><dd className="text-right">{key === '__other__' || !stats || tokens <= 0 ? '—' : formatDashboardTokens(tokens)}</dd></dl>
      {quota && hasLimit(quota) && <QuotaWindows quota={quota} text={text} locale={locale} />}
    </div>)}</div>
  </section>
}
