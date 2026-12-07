import { GroupLabel } from '@/components/common/GroupLabel'
import type { GroupAppearance } from '@/lib/group-appearance'
import { formatLocale, type MessageKey, type Translate } from '@/i18n'
import { SelectField as Select } from '@/components/ui/select'
import { useState } from 'react'
import { ArrowUpRight, CalendarDays, ChevronDown, ListFilter, X } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { PageState } from '@/components/common/PageState'
import { PortalDialog } from '@/components/common/PortalDialog'
import { StatCard } from '@/components/common/StatCard'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { monitorAPI, type MonitorFilter, type MonitorGroupBy, type MonitorMetrics, type MonitorRange } from '@/services/api'
import { useAvailableGroupsQuery, usePanelQuery, usePublicSettingsQuery } from '@/services/query-hooks'
import { MonitorProbeView } from './MonitorProbeView'
import { MonitorTrendChart } from './MonitorTrendChart'
import { HealthTag, latencyDetail, ms, percent, throughput, tps, TrafficCoverage, TrafficPulse, type HealthMode } from './MonitorTrafficChart'
import { count, QueryResult, RefreshButton, Table, type Column } from './shared'

const rangeOptions = { '90m': 'monitor.rangeOptions.90m', '24h': 'monitor.rangeOptions.24h', '7d': 'monitor.rangeOptions.7d', '30d': 'monitor.rangeOptions.30d' } as const
const groupOptions = { platform: 'monitor.groupOptions.platform', platform_group: 'monitor.groupOptions.platformGroup', platform_model: 'monitor.groupOptions.platformModel', platform_group_model: 'monitor.groupOptions.platformGroupModel' } as const
const healthOptions = { overall: 'monitor.healthOptions.overall', success: 'monitor.healthOptions.success', ttft: 'monitor.healthOptions.ttft', cache: 'monitor.healthOptions.cache' } as const
const tabOptions = { models: 'monitor.tabOptions.models', errors: 'monitor.tabOptions.errors', users: 'monitor.tabOptions.users' } as const
const dimensionNames = { platform: 'monitor.dimensionNames.platform', group: 'monitor.dimensionNames.group', model: 'monitor.dimensionNames.model' } as const
const errorNames: Record<string, MessageKey> = {
  content_policy: 'monitor.errorNames.contentPolicy', authentication: 'monitor.errorNames.authentication', context_limit: 'monitor.errorNames.contextLimit',
  invalid_request: 'monitor.errorNames.invalidRequest', model_unsupported: 'monitor.errorNames.modelUnsupported', group_access: 'monitor.errorNames.groupAccess',
  quota_or_balance: 'monitor.errorNames.quotaOrBalance', account_pool_unavailable: 'monitor.errorNames.accountPoolUnavailable', rate_or_capacity: 'monitor.errorNames.rateOrCapacity',
  timeout: 'monitor.errorNames.timeout', transport_or_stream: 'monitor.errorNames.transportOrStream', upstream_forbidden: 'monitor.errorNames.upstreamForbidden',
  not_found: 'monitor.errorNames.notFound', client_cancelled: 'monitor.errorNames.clientCancelled', upstream_5xx: 'monitor.errorNames.upstream_5xx', internal: 'monitor.errorNames.internal', other: 'monitor.errorNames.other',
}

type Dimension = keyof typeof dimensionNames
type Choice = { value: string; label: string; platform?: string; group?: GroupAppearance & { name: string } }
function choiceLabel(choice: Choice) {
  return choice.group ? <>{choice.platform && `${choice.platform} / `}<GroupLabel group={choice.group} variant="text">{choice.group.name}</GroupLabel></> : choice.label
}
const dimensionKeys = Object.keys(dimensionNames) as Dimension[]
const option = <T extends string>(dict: Record<T, MessageKey>, value: string | null, fallback: T): T => value && Object.hasOwn(dict, value) ? value as T : fallback
const unique = (values: string[]) => [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort()
const list = (params: URLSearchParams, key: string) => unique(params.getAll(key).flatMap((value) => value.split(',')))
const groupId = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) > 0

function writeDimension(params: URLSearchParams, key: Dimension, values: string[]) {
  params.delete(key)
  if (key === 'group') params.delete('group_id')
  for (const value of unique(values)) params.append(key, value)
}

function availableOn(choices: Choice[], selected: string[], platforms: string[]) {
  if (!platforms.length) return selected
  return selected.filter((value) => {
    const matches = choices.filter((choice) => choice.value === value)
    return matches.length === 0 || matches.some((choice) => !choice.platform || platforms.includes(choice.platform))
  })
}

function DimensionDialog({ dimension, choices, selected, onApply, onClose }: { dimension: Dimension; choices: Choice[]; selected: string[]; onApply: (values: string[]) => void; onClose: () => void }) {
  const { text } = usePortalPreferences()
  const [draft, setDraft] = useState(selected)
  const [search, setSearch] = useState('')
  const label = text(dimensionNames[dimension])
  const all = new Map<string, Choice>()
  for (const choice of choices) if (!all.has(choice.value)) all.set(choice.value, choice)
  for (const value of draft) if (!all.has(value)) all.set(value, { value, label: value })
  const term = search.trim().toLowerCase()
  const results = [...all.values()].filter(({ value, label }) => !term || value.toLowerCase().includes(term) || label.toLowerCase().includes(term))
  return <PortalDialog title={text('monitor.filterBy', { label })} description={text('monitor.selectMultipleValuesOrLeaveEmpty')} onClose={onClose}>
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); onApply(draft) }}>
      <Input type="search" aria-label={text('monitor.searchOptions')} placeholder={text('monitor.searchOptions2')} value={search} onChange={(event) => setSearch(event.target.value)} />
      <fieldset className="max-h-64 space-y-1 overflow-auto rounded-lg border p-2"><legend className="sr-only">{label}</legend>
        {results.length ? results.map((choice) => <label key={choice.value} className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"><input type="checkbox" className="portal-key-check mt-0.5" checked={draft.includes(choice.value)} onChange={(event) => { const checked = event.currentTarget.checked; setDraft((last) => checked ? [...new Set([...last, choice.value])] : last.filter((entry) => entry !== choice.value)) }} /><span className="min-w-0 break-words">{choiceLabel(choice)}</span></label>) : <p className="p-2 text-sm text-muted-foreground">{text('monitor.noMatchingOptions')}</p>}
      </fieldset>
      <div className="flex justify-between gap-2"><Button type="button" variant="ghost" onClick={() => setDraft([])} disabled={!draft.length}>{text('monitor.clear')}</Button><Button type="submit">{text('monitor.applyFilters')}{draft.length ? ` (${count(draft.length)})` : ''}</Button></div>
    </form>
  </PortalDialog>
}

function metricColumns<T extends { metrics: MonitorMetrics }>(text: Translate, locale: string, showThroughput: boolean, hasData: (row: T) => boolean = () => true): Column<T>[] {
  return [
    { label: text('monitor.successRate'), align: 'right', render: (row) => hasData(row) ? percent(1 - row.metrics.error_rate, locale) : '—' },
    { label: text('monitor.ttftP50'), align: 'right', render: (row) => <span title={latencyDetail(row.metrics.ttft, locale)}>{ms(row.metrics.ttft?.p50_ms, locale)}</span> },
    { label: text('monitor.cacheRate'), align: 'right', render: (row) => hasData(row) ? percent(row.metrics.cache_rate, locale) : '—' },
    ...(showThroughput ? [
      { label: 'TPS', align: 'right' as const, render: (row: T) => hasData(row) ? tps(row.metrics.tpm, locale) : '—' },
      { label: 'RPM', align: 'right' as const, render: (row: T) => hasData(row) ? throughput(row.metrics.rpm, locale) : '—' },
    ] : []),
  ]
}

function TrafficMonitor({ showThroughput, showRanking }: { showThroughput: boolean; showRanking: boolean }) {
  const { text, locale } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const [params, setParams] = useSearchParams()
  const [picker, setPicker] = useState<Dimension>()
  const range: MonitorRange = option(rangeOptions, params.get('range'), '90m')
  const groupBy: MonitorGroupBy = option(groupOptions, params.get('group_by'), 'platform_group')
  const mode: HealthMode = option(healthOptions, params.get('health_mode'), 'overall')
  const view = params.get('trend_view') === 'line' ? 'line' : 'pulse'
  const requested = option<keyof typeof tabOptions>(tabOptions, params.get('tab'), 'models')
  const tab = requested === 'users' && !showRanking ? 'models' : requested
  const selections = { platform: list(params, 'platform'), group: unique([...list(params, 'group'), ...list(params, 'group_id')]).filter(groupId).map((id) => String(Number(id))), model: list(params, 'model') }
  const filter: MonitorFilter = { range, platform: selections.platform, group_id: selections.group.map(Number), model: selections.model }
  const filterKey = JSON.stringify(filter)
  const dimensions = usePanelQuery('monitor', ['v2', 'dimensions', range], (signal) => monitorAPI.dimensions({ range }, signal), { staleTime: 60_000 })
  const snapshot = usePanelQuery('monitor', ['v2', 'snapshot', filterKey], (signal) => monitorAPI.snapshot(filter, signal), { refetchInterval: (data) => data?.coverage.bootstrap?.active ? 10_000 : Math.max(60, data?.config.refresh_interval_seconds || 300) * 1000 })
  const interval = snapshot.data?.coverage.bootstrap?.active ? 10_000 : Math.max(60, snapshot.data?.config.refresh_interval_seconds || 300) * 1000
  const matrix = usePanelQuery('monitor', ['v2', 'matrix', filterKey, groupBy], (signal) => monitorAPI.matrix(filter, groupBy, signal), { enabled: view === 'pulse', refetchInterval: interval })
  const models = usePanelQuery('monitor', ['v2', 'models', filterKey], (signal) => monitorAPI.models(filter, signal), { enabled: tab === 'models', refetchInterval: interval })
  const errors = usePanelQuery('monitor', ['v2', 'errors', filterKey], (signal) => monitorAPI.errors(filter, signal), { enabled: tab === 'errors', refetchInterval: interval })
  const users = usePanelQuery('monitor', ['v2', 'users', filterKey], (signal) => monitorAPI.users(filter, signal), { enabled: showRanking && tab === 'users', refetchInterval: interval })
  const active = [dimensions, snapshot, ...(view === 'pulse' ? [matrix] : []), tab === 'models' ? models : tab === 'errors' ? errors : users]
  const refreshing = { isFetching: active.some((query) => query.isFetching), refetch: () => Promise.all(active.map((query) => query.refetch())) }
  const availableGroups = useAvailableGroupsQuery(picker === 'group' || selections.group.length > 0 || (view === 'pulse' && groupBy.includes('group')))
  const groupMetadata = new Map<number, GroupAppearance>((dimensions.data?.groups ?? []).map((group) => [group.id, group]))
  for (const group of availableGroups.data ?? []) {
    if (group.platform) groupMetadata.set(group.id, group)
  }
  const catalog: Record<Dimension, Choice[]> = {
    platform: (dimensions.data?.platforms ?? []).map((row) => ({ value: row.value, label: row.label || row.value })),
    group: (dimensions.data?.groups ?? []).map((row) => {
      const name = row.name || `#${row.id}`
      return { value: String(row.id), label: [row.platform, name].filter(Boolean).join(' / '), platform: row.platform, group: { ...groupMetadata.get(row.id), name } }
    }),
    model: (dimensions.data?.models ?? []).map((row) => ({ value: row.value, label: [row.platform && !row.label?.includes(row.platform) ? row.platform : '', row.label || row.value].filter(Boolean).join(' / '), platform: row.platform })),
  }
  const conditional = (key: Dimension) => catalog[key].filter((row) => key === 'platform' || !selections.platform.length || !row.platform || selections.platform.includes(row.platform))
  const change = (key: string, value: string) => setParams((last) => { const next = new URLSearchParams(last); next.set(key, value); return next }, { replace: true })
  function changeDimensions(values: Partial<Record<Dimension, string[]>>) {
    const platforms = values.platform ?? selections.platform
    const groups = availableOn(catalog.group, values.group ?? selections.group, platforms)
    const selectedModels = availableOn(catalog.model, values.model ?? selections.model, platforms)
    const next = new URLSearchParams(params)
    writeDimension(next, 'platform', platforms)
    writeDimension(next, 'group', groups)
    writeDimension(next, 'model', selectedModels)
    setParams(next, { replace: true })
  }
  const buttonLabel = (key: Dimension) => {
    const selection = selections[key]
    if (selection.length !== 1) return selection.length ? count(selection.length) : text('common.all')
    const choice = conditional(key).find((entry) => entry.value === selection[0])
    return choice ? choiceLabel(choice) : selection[0]
  }
  const used = dimensionKeys.some((key) => selections[key].length)
  const emptyDetails = text('monitor.noDataForThisWindow')
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center gap-2">
      <label className="inline-flex items-center gap-1 rounded-full bg-secondary pl-3 text-xs"><CalendarDays className="size-3.5 text-muted-foreground" aria-hidden="true" /><span className="sr-only">{text('monitor.timeWindow')}</span><Select className="portal-pill-select" value={range} onValueChange={(next) => change('range', next)}>{(Object.keys(rangeOptions) as MonitorRange[]).map((value) => <option key={value} value={value}>{text(rangeOptions[value])}</option>)}</Select></label>
      {dimensionKeys.map((key) => <Button key={key} size="sm" variant="secondary" className="max-w-full rounded-full" onClick={() => setPicker(key)}><ListFilter aria-hidden="true" /><span className="text-muted-foreground">{text(dimensionNames[key])}</span><span className="max-w-[10rem] truncate">{buttonLabel(key)}</span><ChevronDown aria-hidden="true" /></Button>)}
      {used && <Button size="sm" variant="ghost" className="rounded-full" onClick={() => changeDimensions({ platform: [], group: [], model: [] })}><X aria-hidden="true" />{text('monitor.clearFilters')}</Button>}
      <div className="ml-auto"><RefreshButton query={refreshing} /></div>
    </div>
    <QueryResult query={snapshot}>{(data) => <>
      <TrafficCoverage coverage={data.coverage} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label={text('monitor.trafficHealthOverview')}>
        <StatCard title={text('monitor.successRate')} value={percent(1 - data.metrics.error_rate, numberLocale)} detail={`${text('monitor.errorRate')} ${percent(data.metrics.error_rate, numberLocale)}`} />
        <StatCard title={text('monitor.ttftP502')} value={ms(data.metrics.ttft?.p50_ms, numberLocale)} detail={latencyDetail(data.metrics.ttft, numberLocale)} />
        <StatCard title={text('monitor.cacheRate')} value={percent(data.metrics.cache_rate, numberLocale)} />
        <StatCard title={text('monitor.overallHealth')} value={<HealthTag health={data.health} metrics={data.metrics} />} />
        {showThroughput && <><StatCard title={text('monitor.tokensPerSecond')} value={tps(data.metrics.tpm, numberLocale)} /><StatCard title={text('monitor.requestsPerMinute')} value={throughput(data.metrics.rpm, numberLocale)} /></>}
      </div>
    </>}</QueryResult>
    <Tabs asChild value={view} onValueChange={(next) => change('trend_view', next)} activationMode="manual"><section className="min-w-0 space-y-4">
      <header className="space-y-1"><h2 className="text-sm font-semibold">{text('monitor.activityTrends')}</h2>
        <TabsList density="compact" aria-label={text('monitor.trendDisplay')}>
          <TabsTrigger value="pulse">{text('monitor.healthMatrix')}</TabsTrigger>
          <TabsTrigger value="line">{text('monitor.lineTrend')}</TabsTrigger>
        </TabsList>
      </header>
      <TabsContent value="pulse">
        <div className="min-w-0 space-y-4 rounded-xl border border-border/60 bg-card p-4 sm:p-5"><div className="flex flex-wrap gap-2"><label className="text-xs text-muted-foreground"><span className="sr-only">{text('monitor.matrixGrouping')}</span><Select className="portal-pill-select" value={groupBy} onValueChange={(next) => change('group_by', next)}>{(Object.keys(groupOptions) as MonitorGroupBy[]).map((value) => <option key={value} value={value}>{text(groupOptions[value])}</option>)}</Select></label><label className="text-xs text-muted-foreground"><span className="sr-only">{text('monitor.healthMetric')}</span><Select className="portal-pill-select" value={mode} onValueChange={(next) => change('health_mode', next)}>{(Object.keys(healthOptions) as HealthMode[]).map((value) => <option key={value} value={value}>{text(healthOptions[value])}</option>)}</Select></label></div>
          <QueryResult query={matrix}>{(data) => <TrafficPulse key={`${filterKey}/${groupBy}`} rows={(data.items ?? []).filter((row) => !groupBy.includes('group') || Boolean(row.group_id))} coverage={data.coverage} mode={mode} showThroughput={showThroughput} groups={groupMetadata} />}</QueryResult></div>
      </TabsContent>
      <TabsContent value="line" className="space-y-4">
        {snapshot.isError && <QueryResult query={snapshot}>{() => null}</QueryResult>}
        <MonitorTrendChart key={filterKey} trend={snapshot.data?.trend ?? []} coverage={snapshot.data?.coverage} loading={snapshot.isPending} />
      </TabsContent>
    </section></Tabs>
    <Tabs asChild value={tab} onValueChange={(next) => change('tab', next)} activationMode="manual"><section className="min-w-0 space-y-3">
      <TabsList aria-label={text('monitor.metricBreakdown')}>
        <TabsTrigger value="models">{text(tabOptions.models)}</TabsTrigger>
        <TabsTrigger value="errors">{text(tabOptions.errors)}</TabsTrigger>
        {showRanking && <TabsTrigger value="users">{text(tabOptions.users)}</TabsTrigger>}
      </TabsList>
      <TabsContent value="models"><QueryResult query={models}>{(data) => <Table rows={data.items ?? []} rowKey={(row) => JSON.stringify([row.platform, row.model])} empty={emptyDetails} columns={[
        { label: text('monitor.modelPlatform'), render: (row) => <div><Button size="sm" variant="ghost" className="h-auto justify-start px-0 text-left font-mono text-xs" onClick={() => changeDimensions({ platform: row.platform ? [row.platform] : [], model: [row.model] })}>{row.model}<ArrowUpRight aria-hidden="true" /></Button><p className="text-xs text-muted-foreground">{row.platform}</p></div> },
        { label: text('monitor.health'), render: (row) => <HealthTag health={row.health} metrics={row.metrics} /> },
        ...metricColumns<(typeof data.items)[number]>(text, numberLocale, showThroughput),
      ]} />}</QueryResult></TabsContent>
      <TabsContent value="errors"><QueryResult query={errors}>{(data) => !data.items?.length ? <PageState empty={emptyDetails} /> : <div className="overflow-hidden rounded-lg border bg-card"><ul className="divide-y">{data.items.map((item) => <li key={item.category} className="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-x-3 gap-y-2 px-4 py-3 text-sm sm:grid-cols-[minmax(8rem,1fr)_minmax(6rem,1fr)_4.5rem]"><div className="flex flex-wrap items-center gap-x-2 gap-y-1"><span>{Object.hasOwn(errorNames, item.category) ? text(errorNames[item.category]) : item.category}</span>{item.ignored && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground" title={text('monitor.excludedFromErrorRateAndHealth')}>{text('monitor.notScored')}</span>}</div><span className="order-3 col-span-2 h-1.5 overflow-hidden rounded-full bg-muted sm:order-none sm:col-span-1" aria-hidden="true"><span className={item.ignored ? 'block h-full rounded-full bg-muted-foreground/45' : 'block h-full rounded-full bg-rose-500/75'} style={{ width: `${Number.isFinite(item.rate) ? Math.max(0, Math.min(1, item.rate)) * 100 : 0}%` }} /></span><span className="text-right tabular-nums text-muted-foreground">{percent(item.rate, numberLocale)}</span></li>)}</ul></div>}</QueryResult></TabsContent>
      {showRanking && <TabsContent value="users"><QueryResult query={users}>{(data) => <Table rows={data.items ?? []} rowKey={(row) => row.is_self ? 'self' : row.rank} empty={emptyDetails} columns={[
        { label: text('monitor.rank'), render: (row) => row.rank > 0 ? `#${count(row.rank)}` : '—' },
        { label: text('monitor.user'), render: (row) => row.is_self ? <Link to="/usage" className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2">{text('monitor.myUsage')}<ArrowUpRight className="size-3" aria-hidden="true" /></Link> : <span className="text-muted-foreground">{row.display_label}</span> },
        ...metricColumns<(typeof data.items)[number]>(text, numberLocale, showThroughput, (row) => row.rank > 0),
      ]} />}</QueryResult></TabsContent>}
    </section></Tabs>
    {picker && <DimensionDialog key={picker} dimension={picker} choices={conditional(picker)} selected={selections[picker]} onClose={() => setPicker(undefined)} onApply={(values) => { changeDimensions({ [picker]: values }); setPicker(undefined) }} />}
  </div>
}

export function MonitorPage() {
  const { text } = usePortalPreferences()
  const settings = usePublicSettingsQuery()
  return <WorkspacePage title={text('monitor.channelStatus')}>
    <QueryResult query={settings}>{(value) => !value.channel_monitor_enabled ? <PageState empty={text('monitor.channelMonitoringIsNotEnabledFor')} />
      : value.channel_monitor_mode !== 'v2' ? <MonitorProbeView showQuota={value.channel_monitor_show_quota === true} />
        : <TrafficMonitor showThroughput={value.channel_monitor_hide_throughput !== true} showRanking={value.channel_monitor_hide_user_ranking !== true} />}</QueryResult>
  </WorkspacePage>
}
export default MonitorPage
