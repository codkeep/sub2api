import { GroupLabel } from '@/components/common/GroupLabel'
import type { GroupAppearance } from '@/lib/group-appearance'
import { Fragment, useState, type ComponentProps, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { Pagination } from '@/components/common/Pagination'
import { PortalDialog } from '@/components/common/PortalDialog'
import { StatusBadge } from '@/components/common/StatusBadge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { api, type UsageError } from '@/services/api'
import { usePanelQuery } from '@/services/query-hooks'
import type { PublicSettings, UsageLog } from '@/types'
import { count, dateTime, Field, QueryResult, Select, Table, type Column } from './shared'
import { billingModes, billingSource, errorCategories, labelFor, logTokens, requestLabel, type Sort, type Translate } from './usage-data'
import { billingMode, formatReasoningEffort, isImageUsage, usageGroupName, usageKeyName, usageOutputRate } from './usage-record'

import { formatDashboardTokens } from './usage-chart'
import { formatOutputRate, formatRequestDuration, formatUsageCharge, formatUsageMultiplier } from './usage-format'

type UsageColumn<T> = Column<T> & { id: string; label: string; sortable?: boolean; fixed?: boolean; initiallyHidden?: boolean; tableLabel?: string; foldedIntoAnotherColumn?: boolean }

function Truncated({ value, monospace = false, children }: { value?: string | null; monospace?: boolean; children?: ReactNode }) {
  return <span title={value || undefined} className={cn('portal-table-text', monospace && 'font-mono text-xs')}>{children ?? (value || '—')}</span>
}

const errorKey = (row: UsageError, text: Translate) => row.key_deleted ? `${row.key_name || '—'} (${text('usage.tables.deleted')})` : row.key_name || '—'

function RecordText({ value, className }: { value?: string | null; className?: string }) {
  return <span className={cn('usage-record-text', className)} title={value || undefined}>{value || '—'}</span>
}

function EndpointText({ value }: { value?: string | null }) {
  const path = value?.trim()
  return <code className="usage-record-text font-mono text-xs" title={path}>
    {path ? path.split(/(?=\/)/).map((segment, index) => <Fragment key={index}>{index > 0 && <wbr />}{segment}</Fragment>) : '—'}
  </code>
}

function RequestTiming({ row, inlineFirstToken, text, locale }: { row: UsageLog; inlineFirstToken: boolean; text: Translate; locale: string }) {
  const rate = usageOutputRate(row)
  return <div className="usage-record-stack usage-record-timing">
    <span className="font-medium"><span className="sr-only">{text('usage.tables.totalDuration')}: </span>{formatRequestDuration(row.duration_ms, locale)}</span>
    {inlineFirstToken && row.first_token_ms != null && <span className="usage-record-secondary">{text('usage.tables.firstToken')} {formatRequestDuration(row.first_token_ms, locale)}</span>}
    {rate != null && <span className="usage-record-secondary" title={text('usage.detail.outputRate')}><span className="sr-only">{text('usage.detail.outputRate')}: </span>{formatOutputRate(rate, locale)}</span>}
  </div>
}

export function usageColumns(text: Translate, locale: string, onDetail: (row: UsageLog) => void, settings?: PublicSettings, hidden: string[] | null = null): UsageColumn<UsageLog>[] {
  const charge = (value: number, row: UsageLog) => formatUsageCharge(value, row.group, settings, text('subscriptions.unit.points'), 6, locale)
  // These optional columns have a compact representation when no dedicated column is shown.
  const inline = (id: string) => hidden == null || hidden.includes(id)
  // Keep the two source fields independently configurable without spending two columns.
  const stackSource = !hidden?.includes('endpoint') && !hidden?.includes('ip')
  const dateFormat = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' })
  const timeFormat = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  const cache = (row: UsageLog) => `${formatDashboardTokens(row.cache_read_tokens)} / ${formatDashboardTokens(row.cache_creation_tokens)}`
  return [
    { id: 'api_key', label: text('usage.tables.apiKey'), render: (row) => <RecordText value={usageKeyName(row)} /> },
    { id: 'model', label: text('usage.tables.model'), mobileTitle: true, sortable: true, render: (row) => {
      const effort = formatReasoningEffort(row.reasoning_effort)
      return <div className="usage-record-stack">
        <RecordText value={row.model} className="font-semibold" />
        {row.response_model && row.response_model !== row.model && <RecordText className="usage-record-secondary" value={`${text('usage.tables.response')}${row.response_model}`} />}
        {inline('reasoning_effort') && effort !== '—' && <span className="usage-record-secondary"><span className="sr-only">{text('usage.tables.reasoningEffort')}: </span>{effort}</span>}
      </div>
    } },
    { id: 'group', label: text('usage.tables.group'), render: (row) => <GroupLabel variant="text" className="usage-record-text p-0 font-medium" group={row.group}>{usageGroupName(row)}</GroupLabel> },
    { id: 'endpoint', label: text('usage.tables.endpoint'), tableLabel: stackSource ? `${text('usage.tables.endpoint')} / IP` : undefined,
      showOnMobile: (row) => Boolean(row.inbound_endpoint || (stackSource && row.ip_address)), render: (row) => <div className="usage-record-stack">
        {(row.inbound_endpoint || !stackSource || !row.ip_address) && <EndpointText value={row.inbound_endpoint} />}
        {stackSource && row.ip_address && <RecordText className="usage-record-secondary" value={`IP · ${row.ip_address}`} />}
      </div> },
    { id: 'ip', label: 'IP', foldedIntoAnotherColumn: stackSource, showOnMobile: (row) => Boolean(row.ip_address), render: (row) => <RecordText className="font-mono text-xs" value={row.ip_address} /> },
    { id: 'request_type', label: text('usage.tables.requestType'), noWrap: true, render: (row) => <div className="usage-record-stack">
      <span>{requestLabel(row, text)}</span>
      {row.native_compaction_v2 && <span className="usage-record-secondary">{text('usage.tables.nativeCompactionV2')}</span>}
    </div> },
    { id: 'billing_mode', label: text('usage.tables.billingMode'), noWrap: true, render: (row) => <div className="usage-record-stack">
      <span>{labelFor(billingModes, billingMode(row), text)}</span>
      {inline('billing_type') && <span className="usage-record-secondary">{billingSource(row, text)}</span>}
    </div> },
    { id: 'tokens', label: text('usage.tables.usage'), align: 'right', render: (row) => <div className="usage-record-stack">
      {isImageUsage(row) ? <>
        <span className="font-semibold">{text((row.image_count ?? 0) === 1 ? 'usage.tables.imageQuantityOne' : 'usage.tables.imageQuantity', { count: count(row.image_count) })}</span>
        {row.image_size?.trim() && <RecordText className="usage-record-secondary" value={row.image_size.trim().toLowerCase() === 'mixed' ? text('usage.tables.imageSizeMixed') : row.image_size.trim()} />}
      </> : <>
        <span className="font-semibold" title={text('usage.overview.totalTokens')}>{count(logTokens(row))}</span>
        <span className="usage-record-secondary usage-record-token-pair"><span>{text('usage.tables.in')} {count(row.input_tokens)}</span><span>{text('usage.tables.out')} {count(row.output_tokens)}</span></span>
        {inline('cache') && (row.cache_read_tokens > 0 || row.cache_creation_tokens > 0) && <span className="usage-record-secondary" title={`${text('usage.tables.cacheReadWrite')}: ${count(row.cache_read_tokens)} / ${count(row.cache_creation_tokens)}`}>{text('usage.overview.cacheTotal')} {cache(row)}</span>}
      </>}
    </div> },
    { id: 'actual_cost', label: text('usage.tables.billedCost'), align: 'right', render: (row) => <div className="usage-record-stack">
      <span className="usage-record-charge">{charge(row.actual_cost, row)}</span>
      {Number.isFinite(row.rate_multiplier) && row.rate_multiplier !== 1 && <span className="usage-record-secondary">{formatUsageMultiplier(row.rate_multiplier, locale)}</span>}
      {row.long_context_billing_applied && <span className="usage-record-secondary usage-record-marker">{text('usage.tables.longContextPricing')}</span>}
    </div> },
    { id: 'duration_ms', label: text('usage.tables.latency'), render: (row) => <RequestTiming row={row} inlineFirstToken={inline('first_token_ms')} text={text} locale={locale} /> },
    { id: 'created_at', label: text('usage.tables.time'), fixed: true, noWrap: true, sortable: true, render: (row) => {
      const time = new Date(row.created_at)
      return Number.isFinite(time.valueOf()) ? <time dateTime={row.created_at} className="usage-record-stack tabular-nums"><span>{dateFormat.format(time)}</span><span className="usage-record-secondary">{timeFormat.format(time)}</span></time> : '—'
    } },
    { id: 'reasoning_effort', label: text('usage.tables.reasoningEffort'), initiallyHidden: true, render: (row) => formatReasoningEffort(row.reasoning_effort) },
    { id: 'billing_type', label: text('usage.tables.billedTo'), initiallyHidden: true, render: (row) => billingSource(row, text) },
    { id: 'cache', label: text('usage.tables.cacheReadWrite'), align: 'right', initiallyHidden: true, render: (row) => cache(row) },
    { id: 'total_cost', label: text('usage.tables.standardCost'), align: 'right', initiallyHidden: true, render: (row) => charge(row.total_cost, row) },
    { id: 'first_token_ms', label: text('usage.tables.firstToken'), align: 'right', initiallyHidden: true, render: (row) => formatRequestDuration(row.first_token_ms, locale) },
    { id: 'user_agent', label: 'User Agent', initiallyHidden: true, render: (row) => <RecordText value={row.user_agent} className="text-muted-foreground" /> },
    { id: 'actions', label: text('usage.tables.actions'), fixed: true, render: (row) => <Button type="button" size="sm" variant="ghost" className="usage-record-action" aria-haspopup="dialog" onClick={() => onDetail(row)}>{text('usage.tables.details')}<ChevronRight aria-hidden="true" /></Button> },
  ]
}

export function errorColumns(text: Translate, onDetail: (id: number) => void, groups: ReadonlyMap<string, GroupAppearance | undefined>): UsageColumn<UsageError>[] {
  return [
    { id: 'key', label: text('usage.tables.apiKey'), render: (row) => <Truncated value={errorKey(row, text)} /> },
    { id: 'model', label: text('usage.tables.model'), mobileTitle: true, sortable: true, render: (row) => <Truncated value={row.model} /> },
    { id: 'endpoint', label: text('usage.tables.endpoint'), render: (row) => <Truncated value={row.inbound_endpoint} monospace /> },
    { id: 'ip', label: 'IP', noWrap: true, render: (row) => row.client_ip || '—' },
    { id: 'group', label: text('usage.tables.group'), render: (row) => <Truncated value={row.group_name}>{row.group_name && <GroupLabel variant="text" group={groups.get(row.group_name)}>{row.group_name}</GroupLabel>}</Truncated> },
    { id: 'request_type', label: text('usage.tables.requestType'), render: (row) => requestLabel(row, text) },
    { id: 'platform', label: text('usage.tables.platform'), render: (row) => row.platform || '—' },
    { id: 'category', label: text('usage.tables.category'), render: (row) => labelFor(errorCategories, row.category, text) },
    { id: 'status_code', label: text('usage.tables.status'), sortable: true, render: (row) => <StatusBadge status={row.status_code} /> },
    { id: 'message', label: text('usage.tables.message'), render: (row) => <Truncated value={row.message} /> },
    { id: 'created_at', label: text('usage.tables.time'), fixed: true, noWrap: true, sortable: true, render: (row) => <time dateTime={row.created_at}>{dateTime(row.created_at)}</time> },
    { id: 'user_agent', label: 'User Agent', initiallyHidden: true, render: (row) => <Truncated value={row.user_agent} /> },
    { id: 'actions', label: text('usage.tables.actions'), fixed: true, render: (row) => <Button size="sm" variant="ghost" onClick={() => onDetail(row.id)}>{text('usage.tables.details')}</Button> },
  ]
}

export function useHiddenUsageColumns(table: 'logs' | 'errors') {
  const storageKey = `portal-usage-${table}-columns`
  const [hidden, setHidden] = useState<string[] | null>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
      return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string') ? value : null
    } catch { return null }
  })
  return { hidden, save: (value: string[] | null) => {
    setHidden(value)
    try { if (value) localStorage.setItem(storageKey, JSON.stringify(value)); else localStorage.removeItem(storageKey) } catch { /* optional preference */ }
  } }
}

function hiddenIds<T>(columns: UsageColumn<T>[], hidden: string[] | null) {
  return hidden ?? columns.filter((column) => column.initiallyHidden).map((column) => column.id)
}

export function UsageColumnPicker<T>({ columns, preferences, text }: { columns: UsageColumn<T>[]; preferences: ReturnType<typeof useHiddenUsageColumns>; text: Translate }) {
  const hidden = hiddenIds(columns, preferences.hidden)
  return <><div className="grid gap-3 sm:grid-cols-2">{columns.filter((column) => !column.fixed).map(({ id, label }) => <label className="flex items-center gap-2 text-sm" key={id}><input type="checkbox" className="portal-key-check" checked={!hidden.includes(id)} onChange={(event) => preferences.save(event.currentTarget.checked ? hidden.filter((value) => value !== id) : [...hidden, id])} />{label}</label>)}</div><Button variant="ghost" className="mt-4" onClick={() => preferences.save(null)}>{text('usage.tables.resetColumns')}</Button></>
}

export function UsageTable<T extends { id: number }>({ rows, columns, hidden, sort, onSort, empty, records = false }: { rows: T[]; columns: UsageColumn<T>[]; hidden: string[] | null; sort: Sort; onSort: (value: Sort) => void; empty: string; records?: boolean }) {
  const suppressed = hiddenIds(columns, hidden)
  const visible = columns.filter((column) => !column.foldedIntoAnotherColumn && (column.fixed || !suppressed.includes(column.id)))
  return <Table pinEdges={records ? 'end' : true} className="portal-usage-table" rows={rows} rowKey={(row) => row.id} empty={empty} columns={visible.map(({ tableLabel, ...column }): Column<T> => {
    const label = tableLabel ?? column.label
    const active = sort.sort_by === column.id
    return column.sortable ? {
      ...column, label, sort: active ? (sort.sort_order === 'asc' ? 'ascending' : 'descending') : undefined,
      onSort: () => onSort({ sort_by: column.id, sort_order: active ? (sort.sort_order === 'asc' ? 'desc' : 'asc') : column.id === 'model' ? 'asc' : 'desc' }),
    } : { ...column, label }
  })} />
}

export function UsagePagination({ page, pages, pageSize, size, sizes, total, busy, setPage, setSize, text }: { page: number; pages: number; pageSize: number; size: number; sizes: number[]; total: number; busy: boolean; setPage: (page: number) => void; setSize: (size: number) => void; text: Translate }) {
  return <Pagination page={page} pages={pages} total={total} pageSize={pageSize} busy={busy} onChange={setPage} sizeOptions={{ value: size, options: sizes, onChange: setSize }} label={text('usage.tables.usagePagination')} />
}

function Facts({ rows }: { rows: Array<[string, ReactNode]> }) {
  return <dl className="grid gap-x-5 gap-y-3 sm:grid-cols-2">{rows.map(([label, value]) => <div className="min-w-0" key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words text-sm">{value == null || value === '' ? '—' : value}</dd></div>)}</dl>
}

export function UsageErrorDialog({ id, onClose, text, groups }: { id: number; onClose: () => void; text: Translate; groups: ReadonlyMap<string, GroupAppearance | undefined> }) {
  const detail = usePanelQuery('usage', ['error-detail', id], (signal) => api.usageError(id, signal), { gcTime: 0 })
  return <PortalDialog title={text('usage.tables.errorDetails')} onClose={onClose}><QueryResult query={detail}>{(row) => <div className="space-y-4">
    <Facts rows={[
      [text('usage.tables.time'), dateTime(row.created_at)], [text('usage.tables.model'), row.model],
      [text('usage.tables.apiKey'), errorKey(row, text)], [text('usage.tables.group'), row.group_name && <GroupLabel variant="text" group={groups.get(row.group_name)}>{row.group_name}</GroupLabel>],
      [text('usage.tables.endpoint'), row.inbound_endpoint], ['IP', row.client_ip],
      [text('usage.tables.requestType'), requestLabel(row, text)], [text('usage.tables.platform'), row.platform],
      [text('usage.tables.category'), labelFor(errorCategories, row.category, text)], [text('usage.tables.status'), <StatusBadge status={row.status_code} />],
      ['User Agent', row.user_agent], [text('usage.tables.message'), row.message],
    ]} />
    {row.error_body && <div><p className="mb-1 text-xs font-medium text-muted-foreground">{text('usage.tables.redactedErrorResponse')}</p><pre tabIndex={0} className="max-h-[35dvh] overflow-auto whitespace-pre-wrap break-all rounded-lg border bg-muted/50 p-3 text-xs">{row.error_body}</pre></div>}
  </div>}</QueryResult></PortalDialog>
}

export function UsageOptionsSelect({ label, value, items, disabled, onChange, text, renderOption }: { label: string; value?: number; items?: Array<{ id: number; name: string }>; disabled?: boolean; onChange: (value: number | undefined) => void; text: Translate; renderOption?: ComponentProps<typeof Select>['renderOption'] }) {
  return <Field label={label}><Select value={value ?? ''} disabled={disabled} renderOption={renderOption} onValueChange={(next) => onChange(next ? Number(next) : undefined)}><option value="">{text('common.all')}</option>{value != null && !items?.some((item) => item.id === value) && <option value={value}>#{value}</option>}{items?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
}
