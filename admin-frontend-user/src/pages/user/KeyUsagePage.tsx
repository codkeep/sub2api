import { usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { KeyRound } from 'lucide-react'
import { PageHeader } from '@/components/common/PageHeader'
import { PageState } from '@/components/common/PageState'
import { StatCard } from '@/components/common/StatCard'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Button } from '@/components/ui/button'
import { DatePicker } from '@/components/ui/date-picker'
import { Input } from '@/components/ui/input'
import { buildGatewayUrl } from '@/services/request'
import { formatLocale } from '@/i18n'
import { formatUsd } from '@/lib/number-format'
import { getUserTimezone } from '@/stores/app-store'
import { amount, count, dateTime, Field, Section, Table } from './shared'
import { KeyUsageQuotaRings, type KeyUsageQuotaData } from './KeyUsageQuotaRings'

type UsageRow = { date: string; requests: number; input_tokens: number; output_tokens: number; cost: number; actual_cost?: number }
type ModelRow = Omit<UsageRow, 'date'> & { model: string }
type KeyUsage = KeyUsageQuotaData & {
  status?: string; remaining?: number; expires_at?: string; planName?: string;
  usage?: { total?: { requests?: number; total_tokens?: number; actual_cost?: number } };
  model_stats?: ModelRow[]; daily_usage?: UsageRow[];
}

export function KeyUsagePage() {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const cost = (value?: number | null) => formatUsd(value, numberLocale, 4)
  const { settings } = useSiteBrand()
  const [key, setKey] = useState('')
  const [dateFilters, setDateFilters] = useState({ start_date: '', end_date: '' })
  const [result, setResult] = useState<KeyUsage>()
  const query = useMutation({ gcTime: 0, mutationFn: async (dates: URLSearchParams) => {
    const response = await fetch(`${buildGatewayUrl('/v1/usage')}?${dates}`, { headers: { Authorization: `Bearer ${key.trim()}`, 'Accept-Language': locale }, credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30_000) })
    if (!response.ok) {
      const data: { error?: { message?: string }; message?: string } | null = await response.json().catch(() => null)
      throw new Error(data?.error?.message || data?.message || text('keyUsage.requestFailed', { status: response.status }))
    }
    return response.json() as Promise<KeyUsage>
  }, onMutate: () => { setResult(undefined) }, onSuccess: (data) => { setResult(data) } })
  // The gateway uses -1 for a subscription with no configured limit, not a USD balance.
  const allowance = result?.mode === 'unrestricted' && result.subscription && result.remaining === -1
    ? text('subscriptions.unlimitedAllowance')
    : amount(result?.balance ?? result?.remaining ?? result?.quota?.remaining)
  return <div className="portal-main space-y-6">
    <PageHeader title={text('keyUsage.title')} description={text('keyUsage.description')} />
    <Section title={text('keyUsage.filters')}><form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
      event.preventDefault()
      if (!key.trim()) return
      const dates = new URLSearchParams({ timezone: getUserTimezone() })
      for (const [name, value] of Object.entries(dateFilters)) if (value) dates.set(name, value)
      query.mutate(dates)
    }}>
      <div className="w-full max-w-md"><Field label={text('keyUsage.apiKey')}><Input required type="password" autoComplete="off" spellCheck={false} value={key} onChange={(event) => { setKey(event.target.value); setResult(undefined); query.reset() }} disabled={query.isPending} /></Field></div>
      <Field label={text('keyUsage.startDate')}><DatePicker label={text('keyUsage.startDate')} value={dateFilters.start_date} clearable onValueChange={(start_date) => setDateFilters((dates) => ({ ...dates, start_date }))} /></Field>
      <Field label={text('keyUsage.endDate')}><DatePicker label={text('keyUsage.endDate')} value={dateFilters.end_date} clearable onValueChange={(end_date) => setDateFilters((dates) => ({ ...dates, end_date }))} /></Field>
      <Button type="submit" disabled={query.isPending || !key.trim()}><KeyRound />{text('keyUsage.search')}</Button>
    </form></Section>
    {(query.isPending || query.isError) && <PageState loading={query.isPending} error={query.error} />}
    {result && <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><StatCard title={text('keyUsage.status')} value={<StatusBadge status={result.status} />} detail={result.planName ?? result.mode} /><StatCard title={text('keyUsage.balanceOrAllowance')} value={allowance} /><StatCard title={text('keyUsage.expiresAt')} value={dateTime(result.expires_at)} /><StatCard title={text('keyUsage.totalCost')} value={cost(result.usage?.total?.actual_cost)} detail={text('keyUsage.totalRequests', { count: count(result.usage?.total?.requests) })} /></div>
      <KeyUsageQuotaRings key={query.submittedAt} data={result} locale={locale} settings={settings} />
      {Array.isArray(result.rate_limits) && <Section title={text('keyUsage.rateLimits')}><Table rows={result.rate_limits} rowKey={(row) => row.window} columns={[
        { label: text('keyUsage.window'), render: (row) => row.window }, { label: text('keyUsage.used'), align: 'right', render: (row) => cost(row.used) }, { label: text('keyUsage.allowance'), align: 'right', render: (row) => amount(row.limit) }, { label: text('keyUsage.resetsAt'), render: (row) => dateTime(row.reset_at) },
      ]} /></Section>}
      {Array.isArray(result.daily_usage) && <Section title={text('keyUsage.dailyBreakdown')}><Table rows={result.daily_usage} rowKey={(row) => row.date} columns={[
        { label: text('keyUsage.date'), render: (row) => row.date }, { label: text('keyUsage.requests'), align: 'right', render: (row) => count(row.requests) }, { label: text('keyUsage.tokenBreakdown'), align: 'right', render: (row) => `${count(row.input_tokens)} / ${count(row.output_tokens)}` }, { label: text('keyUsage.cost'), align: 'right', render: (row) => cost(row.actual_cost ?? row.cost) },
      ]} /></Section>}
      {Array.isArray(result.model_stats) && <Section title={text('keyUsage.modelBreakdown')}><Table rows={result.model_stats} rowKey={(row) => row.model} columns={[
        { label: text('keyUsage.model'), render: (row) => row.model }, { label: text('keyUsage.requests'), align: 'right', render: (row) => count(row.requests) }, { label: text('keyUsage.cost'), align: 'right', render: (row) => cost(row.actual_cost ?? row.cost) },
      ]} /></Section>}
    </>}
  </div>
}
export default KeyUsagePage
