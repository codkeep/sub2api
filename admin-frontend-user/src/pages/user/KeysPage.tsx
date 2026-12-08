import { groupOptionRenderer } from '@/components/common/GroupLabel'
import * as Tooltip from '@radix-ui/react-tooltip'
import { useEffect, useState, type ComponentProps } from 'react'
import { Ban, ChevronDown, Columns3, Copy, Ellipsis, Layers3, Pencil, Plus, Power, Search, Terminal, Trash2, X } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { Pagination } from '@/components/common/Pagination'
import { errorText } from '@/components/common/PageState'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { formatLocale } from '@/i18n'
import { api } from '@/services/api'
import { usePanelMutation, usePanelQuery } from '@/services/query-hooks'
import { apiClient } from '@/services/request'
import type { ApiKey, KeyGroup } from '@/types'
import { GroupAccess, KeyDetails, KeyMeter, KeyStatus, keyStatusName } from './KeyDetails'
import { KeyDialog, KeyPopover, keyMenuItem } from './KeyDialog'
import { KeyBulkEditor, KeyEditor } from './KeyEditors'
import { KeyGroupPicker } from './KeyGroupPicker'
import { KeySetupDialog } from './KeySetupDialog'
import { keyWindows, keyWriteDomains, updateKey } from './key-management'
import { quickstartKeyId } from './key-quickstart'
import { formatKeyDateTime, formatKeyListCost } from './key-format'
import { count, PAGE_SIZE, QueryResult, Select, Table, type Column } from './shared'

const columnDefs = [
  ['id', 'keys.column.id'], ['key', 'keys.column.key'], ['group', 'keys.column.group'], ['current_concurrency', 'keys.column.currentConcurrency'],
  ['usage', 'keys.column.usage'], ['today', 'keys.column.today'], ['quota', 'keys.column.quota'], ['rate_limit', 'keys.column.rateLimit'],
  ['expires_at', 'keys.column.expiresAt'], ['status', 'keys.column.status'], ['last_used_at', 'keys.column.lastUsedAt'],
  ['last_used_ip', 'keys.column.lastUsedIp'], ['created_at', 'keys.column.createdAt'],
] as const
type ColumnId = typeof columnDefs[number][0]
type SortField = 'name' | 'id' | 'group' | 'status' | 'current_concurrency' | 'last_used_at' | 'created_at' | 'expires_at'
type Sort = { field: SortField; direction: 'asc' | 'desc' }
type KeyRef = Pick<ApiKey, 'id' | 'name'>
type Dialog = { type: 'create' } | { type: 'setup'; key?: ApiKey; keyId?: number } | { type: 'bulk'; keys: KeyRef[] } | { type: 'edit' | 'details' | 'delete'; key: ApiKey }
type Menu = { anchor: HTMLButtonElement; id: number | 'columns' }

const defaultColumns: ColumnId[] = ['key', 'group', 'current_concurrency', 'usage', 'expires_at', 'status', 'created_at']
const columnSetting = 'sub2api-portal-key-columns-v1'
const filterTrigger = 'h-8 rounded-full border-transparent bg-secondary text-[.8125rem] shadow-none [&>span]:min-w-0 [&>span]:flex-1'
function readColumns(): ColumnId[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(columnSetting) ?? 'null')
    if (Array.isArray(saved)) return columnDefs.filter(([id]) => saved.includes(id)).map(([id]) => id)
  } catch { /* blocked or stale preferences */ }
  return defaultColumns
}

function KeyAction({ label, className, ...props }: ComponentProps<typeof Button> & { label: string }) {
  return <Tooltip.Root>
    <Tooltip.Trigger asChild>
      <Button variant="ghost" size="icon" aria-label={label} className={cn('size-8 shrink-0 text-muted-foreground aria-disabled:cursor-default aria-disabled:opacity-50', className)} {...props} />
    </Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Content sideOffset={5} collisionPadding={8} className="ui-tooltip-content portal-popover rounded-lg bg-popover px-2 py-1 text-xs text-popover-foreground ring-1 ring-border/60">{label}</Tooltip.Content></Tooltip.Portal>
  </Tooltip.Root>
}

export function KeysPage() {
  const { text, locale } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const { settings } = useSiteBrand()
  const serverOffset = settings?.server_utc_offset
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const [params, setParams] = useSearchParams()
  const [dialog, setDialog] = useState<Dialog | null>(() => {
    if (params.get('create') === '1') return { type: 'create' }
    if (params.get('setup') === '1') return { type: 'setup', keyId: quickstartKeyId(params.get('key_id')) }
    return null
  })
  const [showTip, setShowTip] = useState(true)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(PAGE_SIZE)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [group, setGroup] = useState('')
  const [sort, setSort] = useState<Sort>({ field: 'created_at', direction: 'desc' })
  const [columns, setColumns] = useState(readColumns)
  const [selected, setSelected] = useState<number[]>([])
  const [menu, setMenu] = useState<Menu | null>(null)
  const [groupPickerId, setGroupPickerId] = useState<number | null>(null)
  const keys = usePanelQuery('keys', ['list', page, size, search, status, group, sort.field, sort.direction], (signal) => api.keys({ page, page_size: size, search: search || undefined, status: status || undefined, group_id: group || undefined, sort_by: sort.field, sort_order: sort.direction }, signal), { keepPreviousPage: true })
  const groups = usePanelQuery('groups', ['available'], api.availableGroups<KeyGroup[]>, { staleTime: 60_000 })
  const rows = keys.data?.items ?? []
  const groupRows = groups.data ?? []
  const wantsRates = columns.includes('group') || groupPickerId != null || dialog?.type === 'details'
  const rates = usePanelQuery('groups', ['rates'], api.groupRates, { enabled: wantsRates, staleTime: 60_000 })
  const ids = rows.map((key) => key.id).sort((left, right) => left - right)
  const detailId = dialog?.type === 'details' ? dialog.key.id : undefined
  const usageIds = detailId != null && !ids.includes(detailId) ? [detailId] : ids
  const needsCost = columns.includes('usage') || columns.includes('today') || detailId != null
  const usage = usePanelQuery('keys', ['costs', usageIds.join(',')], (signal) => api.keyUsageTotals(usageIds, signal), { enabled: needsCost && usageIds.length > 0 && (!keys.isPlaceholderData || detailId != null), staleTime: 30_000 })
  const write = usePanelMutation(({ id, ...patch }: { id: number; group_id?: number; status?: 'active' | 'inactive' }) => updateKey(id, patch), keyWriteDomains)
  const remove = usePanelMutation((id: number) => apiClient.delete(`/keys/${id}`), keyWriteDomains)
  const rowSelection = rows.filter((key) => selected.includes(key.id)).map(({ id, name }) => ({ id, name }))
  const allSelected = rowSelection.length > 0 && rowSelection.length === rows.length
  const opened = typeof menu?.id === 'number' ? rows.find((row) => row.id === menu.id) : undefined
  const changing = keys.isPlaceholderData || write.isPending || remove.isPending
  const keyGroup = (row: ApiKey) => row.group ?? groupRows.find((item) => item.id === row.group_id)
  const keyRate = (row: ApiKey) => row.group_id != null ? rates.data?.[row.group_id] : undefined

  function clearParams() {
    if (params.has('setup') || params.has('create')) setParams((previous) => {
      const next = new URLSearchParams(previous)
      next.delete('setup'); next.delete('create'); next.delete('key_id')
      if (next.get('from') === 'quickstart') next.delete('from')
      return next
    }, { replace: true })
  }
  function closeDialog() { setDialog(null); clearParams() }
  function openDialog(next: Dialog) { menu?.anchor.focus(); setMenu(null); setGroupPickerId(null); remove.reset(); setDialog(next) }
  function changePage(next: number) { setPage(next); setSelected([]); setMenu(null); setGroupPickerId(null) }
  function saveColumns(next: ColumnId[]) {
    setColumns(next)
    try { localStorage.setItem(columnSetting, JSON.stringify(next)) } catch { /* optional preference */ }
  }
  function toggleMenu(anchor: HTMLButtonElement, id: Menu['id']) { setGroupPickerId(null); setMenu(menu?.id === id ? null : { anchor, id }) }
  async function copyKey(row: ApiKey) {
    try { await navigator.clipboard.writeText(row.key); toast.success(text('keys.keyCopied')) }
    catch { toast.error(text('keys.clipboardUnavailableYouCanRevealThe')) }
  }
  function sortable(field: SortField, title: string): Pick<Column<ApiKey>, 'label' | 'sort' | 'onSort'> {
    const active = sort.field === field
    const dir = active && sort.direction === 'asc' ? 'desc' : 'asc'
    return { label: title, sort: active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined, onSort: () => { setSort({ field, direction: dir }); changePage(1) } }
  }
  function cost(value?: number, today = false) {
    const formatted = formatKeyListCost(value, numberLocale)
    const missing = formatted === '—'
    const pending = missing && usage.isFetching
    return <span className="portal-key-cost-value" data-tone={missing || value === 0 ? 'quiet' : today ? 'today' : undefined}
      title={missing && !pending ? text('keys.details.costStatisticsAreTemporarilyUnavailable') : undefined}>
      {pending ? <><span aria-hidden="true" className="inline-block h-2.5 w-9 rounded bg-secondary motion-safe:animate-pulse" /><span className="sr-only">{text('keys.loadingCost')}</span></> : formatted}
    </span>
  }
  function updateRow(key: ApiKey, patch: { group_id: number } | { status: 'active' | 'inactive' }) {
    if (changing) return
    write.mutate({ id: key.id, ...patch }, {
      onSuccess: () => toast.success(text('group_id' in patch ? 'keys.accessGroupUpdated' : patch.status === 'active' ? 'keys.keyEnabled' : 'keys.keyDisabled')),
      onError: (error) => toast.error(errorText(error)),
    })
  }
  function access(key: ApiKey, iconOnly = false) {
    const currentGroup = keyGroup(key)
    const label = text('keys.changeAccessGroupFor', { name: key.name, group: currentGroup?.name ?? text('keys.details.noGroup') })
    return <KeyGroupPicker open={groupPickerId === key.id} disabled={changing} currentId={key.group_id}
      groups={groupRows} rates={rates.data} serverOffset={serverOffset} loading={groups.isPending} error={groups.error} onRetry={() => void groups.refetch()}
      onOpenChange={(open) => {
        if (open) setMenu(null)
        setGroupPickerId((current) => open ? key.id : current === key.id ? null : current)
      }} onSelect={(id) => updateRow(key, { group_id: id })}
      trigger={iconOnly
        ? <Button size="icon" variant="ghost" className="size-8 shrink-0 text-muted-foreground aria-disabled:opacity-50" aria-label={label} aria-disabled={changing} title={text('keys.changeAccessGroup')}><Layers3 aria-hidden="true" /></Button>
        : <button type="button" aria-label={label} aria-disabled={changing} className="portal-key-group-button group/key-access inline-flex min-w-0 max-w-full items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 py-1 text-left text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring aria-disabled:opacity-50 motion-reduce:transition-none">
          <GroupAccess group={currentGroup} rate={keyRate(key)} serverOffset={serverOffset} singleLine />
          <ChevronDown className="size-3 shrink-0 transition-transform group-data-[state=open]/key-access:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
        </button>} />
  }
  const inlineToday = !columns.includes('today')
  const inlineQuota = !columns.includes('quota')
  const todayLabel = text('keys.today')
  const totalLabel = text('keys.usageTotal')
  const optional: Record<ColumnId, Column<ApiKey>> = {
    id: { ...sortable('id', 'ID'), render: (key) => <span className="tabular-nums text-muted-foreground">{key.id}</span> },
    key: { label: text('keys.secretKey'), noWrap: true, render: (key) => <div className="flex items-center gap-1.5"><code className="whitespace-nowrap text-xs">{key.key.length > 12 ? `${key.key.slice(0, 6)}…${key.key.slice(-4)}` : '••••••'}</code><Button size="icon" className="size-7 shrink-0" variant="ghost" aria-label={text('keys.copySecretFor', { name: key.name })} onClick={() => void copyKey(key)}><Copy /></Button></div> },
    group: { ...sortable('group', text('keys.access')), noWrap: true, render: (key) => access(key) },
    usage: {
      label: text('keys.usage'),
      desktopLabel: <div className="portal-key-usage-costs">{inlineToday && <span>{todayLabel}</span>}<span>{totalLabel}</span></div>,
      render: (key) => {
        const totals = usage.data?.stats[key.id]
        return <div>
          <div className="portal-key-usage-costs">
            {inlineToday && <div className="portal-key-usage-metric"><span className="text-xs text-muted-foreground md:sr-only">{todayLabel}</span>{cost(totals?.today_actual_cost, true)}</div>}
            <div className="portal-key-usage-metric"><span className="text-xs text-muted-foreground md:sr-only">{totalLabel}</span>{cost(totals?.total_actual_cost)}</div>
          </div>
          {inlineQuota && key.quota > 0 && <div className="mt-1.5"><KeyMeter label={text('keys.quota2')} used={key.quota_used} limit={key.quota} compact /></div>}
        </div>
      },
    },
    today: { label: todayLabel, align: 'right', render: (key) => cost(usage.data?.stats[key.id]?.today_actual_cost, true) },
    quota: { label: text('keys.quota'), render: (key) => <KeyMeter label={text('keys.quota2')} used={key.quota_used} limit={key.quota} compact /> },
    rate_limit: { label: text('keys.rateLimits'), render: (key) => {
      const windows = keyWindows(key).filter((window) => (window.limit ?? 0) > 0)
      return windows.length ? <div className="space-y-2">{windows.map((window) => <KeyMeter key={window.name} {...window} label={window.name} now={now} compact />)}</div> : text('keys.unlimited')
    } },
    status: { ...sortable('status', text('keys.status')), render: (key) => <KeyStatus status={key.status} /> },
    current_concurrency: { ...sortable('current_concurrency', text('keys.concurrency')), render: (key) => {
      const current = key.current_concurrency ?? 0
      return <Badge variant="secondary" className={cn('min-w-8 justify-center rounded-full border-0 px-2 py-0.5 font-semibold leading-5 tabular-nums', current > 0
        ? 'bg-[hsl(var(--status-positive)/.12)] text-[hsl(var(--status-positive))]'
        : 'bg-muted-foreground/10 text-muted-foreground')}>{count(current)}</Badge>
    } },
    last_used_at: { ...sortable('last_used_at', text('keys.lastUsed')), noWrap: true, render: (key) => <time className="text-xs text-muted-foreground" dateTime={key.last_used_at ?? undefined}>{formatKeyDateTime(key.last_used_at, locale)}</time> },
    last_used_ip: { label: text('keys.lastIp'), render: (key) => <code className="portal-table-text text-xs text-muted-foreground">{key.last_used_ip || '—'}</code> },
    created_at: { ...sortable('created_at', text('keys.created')), noWrap: true, render: (key) => <time className="text-xs text-muted-foreground" dateTime={key.created_at}>{formatKeyDateTime(key.created_at, locale)}</time> },
    expires_at: { ...sortable('expires_at', text('keys.expires')), noWrap: true, render: (key) => <time className="text-xs text-muted-foreground" dateTime={key.expires_at ?? undefined}>{key.expires_at ? formatKeyDateTime(key.expires_at, locale) : text('keys.details.neverExpires')}</time> },
  }
  const headKey = text('keys.selectAllKeysOnThisPage')
  const tableColumns: Column<ApiKey>[] = [
    { id: 'select', label: <input type="checkbox" className="portal-key-check" ref={(input) => { if (input) input.indeterminate = rowSelection.length > 0 && !allSelected }} aria-label={headKey} checked={allSelected} disabled={changing || !rows.length} onChange={(event) => setSelected(event.target.checked ? ids : [])} />, render: (key) => <input type="checkbox" className="portal-key-check" checked={selected.includes(key.id)} aria-label={text('keys.select', { name: key.name })} disabled={changing} onChange={(event) => setSelected(event.target.checked ? [...selected, key.id] : selected.filter((id) => id !== key.id))} /> },
    { id: 'name', mobileTitle: true, ...sortable('name', text('keys.name')), render: (key) => <button type="button" className="portal-table-text rounded-sm text-left font-semibold hover:underline focus-visible:outline focus-visible:outline-2" title={key.name} onClick={() => openDialog({ type: 'details', key })}>{key.name}</button> },
    ...columnDefs.filter(([id]) => columns.includes(id)).map(([id]) => ({ ...optional[id], id })),
    { id: 'actions', label: text('keys.actions'), noWrap: true, render: (key) => {
      const active = key.status === 'active'
      return <div className="inline-flex items-center gap-0.5">
        <Button size="sm" variant="secondary" className="shrink-0 gap-1.5 px-2.5 text-xs" disabled={changing} onClick={() => openDialog({ type: 'setup', key })}><Terminal aria-hidden="true" />{text('keys.setup.useKey')}</Button>
        <KeyAction label={text(active ? 'keys.deactivate' : 'keys.activate')} aria-disabled={changing} className={cn(!active && 'text-[hsl(var(--status-positive))]')} onClick={() => updateRow(key, { status: active ? 'inactive' : 'active' })}>{active ? <Ban aria-hidden="true" /> : <Power aria-hidden="true" />}</KeyAction>
        <KeyAction label={text('keys.editKey')} disabled={changing} onClick={() => openDialog({ type: 'edit', key })}><Pencil aria-hidden="true" /></KeyAction>
        {!columns.includes('group') && access(key, true)}
        <KeyAction label={text('keys.actionsFor', { name: key.name })} aria-expanded={menu?.id === key.id} onClick={(event) => toggleMenu(event.currentTarget, key.id)} disabled={changing}><Ellipsis aria-hidden="true" /></KeyAction>
      </div>
    } },
  ]

  return <WorkspacePage title={text('keys.apiKeys')} className="space-y-4">
    {showTip && <div className="portal-callout flex flex-wrap items-center gap-3 rounded-xl px-4 py-3"><Terminal className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><div className="min-w-[11rem] flex-1"><p className="text-sm font-semibold">{text('keys.useTheApiWithYourCoding')}</p><p className="mt-0.5 text-xs text-muted-foreground">{text('keys.findYourBaseUrlCodeExamples')}</p></div><Button size="sm" variant="secondary" onClick={() => openDialog({ type: 'setup' })}>{text('keys.connectionSetup')}</Button><Button size="icon" variant="ghost" className="size-7" aria-label={text('keys.dismissQuickstart')} onClick={() => setShowTip(false)}><X /></Button></div>}
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex min-w-0 max-w-full flex-wrap gap-2">
        <Select aria-label={text('keys.status')} className={cn(filterTrigger, 'w-[7.75rem] max-w-full')} value={status} onValueChange={(next) => { setStatus(next); changePage(1) }}><option value="">{text('keys.statusAll')}</option>{(['active', 'inactive', 'quota_exhausted', 'expired'] as const).map((value) => <option key={value} value={value}>{keyStatusName(value, text)}</option>)}</Select>
        <Select aria-label={text('keys.accessGroup')} className={cn(filterTrigger, 'w-80 max-w-full')} value={group} renderOption={groupOptionRenderer(groupRows)} onValueChange={(next) => { setGroup(next); changePage(1) }}><option value="">{text('keys.accessAll')}</option><option value="0">{text('keys.noGroup')}</option>{groupRows.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>
      </div>
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">
        <form className="relative" onSubmit={(event) => { event.preventDefault(); setSearch(String(new FormData(event.currentTarget).get('search') ?? '').trim()); changePage(1) }}><Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" aria-hidden="true" /><Input className="h-9 w-40 rounded-full border-transparent bg-secondary pl-9 sm:w-48" name="search" type="search" aria-label={text('keys.searchKeys')} placeholder={text('keys.searchKeys')} maxLength={100} onChange={(event) => { if (!event.target.value && search) { setSearch(''); changePage(1) } }} /></form>
        <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" aria-expanded={menu?.id === 'columns'} onClick={(event) => toggleMenu(event.currentTarget, 'columns')}><Columns3 />{text('keys.columns')}</Button>
        <Button onClick={() => openDialog({ type: 'create' })}><Plus />{text('keys.createKey')}</Button>
      </div>
    </div>
    {rowSelection.length > 0 && <div className="flex flex-wrap items-center gap-2" aria-live="polite"><span className="text-xs text-muted-foreground">{text('keys.selected', { count: count(rowSelection.length) })}</span><Button variant="secondary" size="sm" disabled={changing} onClick={() => openDialog({ type: 'bulk', keys: rowSelection })}><Pencil />{text('keys.bulkEdit')}</Button><Button variant="ghost" size="sm" onClick={() => setSelected([])}>{text('keys.clear')}</Button></div>}
    {needsCost && usage.error && <p role="status" className="text-xs text-muted-foreground">{text('keys.costStatisticsAreUnavailableKeyManagement')}</p>}
    <QueryResult query={keys}>{(data) => <>
      <Tooltip.Provider delayDuration={250}>
        <Table pinEdges label={text('keys.apiKeys')} rows={data.items} rowKey={(key) => key.id} isRowSelected={(key) => selected.includes(key.id)} columns={tableColumns} className="portal-key-table" empty={text('keys.noApiKeysMatchYourFilters')} />
      </Tooltip.Provider>
      <Pagination page={data.page} pages={data.pages} total={data.total} pageSize={data.page_size ?? size} busy={keys.isFetching} onChange={changePage} sizeOptions={data.total > PAGE_SIZE || size !== PAGE_SIZE ? { value: size, options: [PAGE_SIZE, 50, 100], onChange: (value) => { setSize(value); changePage(1) } } : undefined} />
    </>}</QueryResult>
    {menu?.id === 'columns' && <KeyPopover anchor={menu.anchor} label={text('keys.columns')} onClose={() => setMenu(null)}>{columnDefs.map(([id, messageKey]) => <label key={id} className={keyMenuItem}><input className="portal-key-check" type="checkbox" checked={columns.includes(id)} onChange={(event) => saveColumns(event.target.checked ? [...columns, id] : columns.filter((column) => column !== id))} />{text(messageKey)}</label>)}<button type="button" className={keyMenuItem} onClick={() => { saveColumns(defaultColumns); menu.anchor.focus(); setMenu(null) }}>{text('keys.resetColumns')}</button></KeyPopover>}
    {menu && opened && <KeyPopover anchor={menu.anchor} label={text('keys.keyActions')} onClose={() => setMenu(null)}>
      <button type="button" className={keyMenuItem} onClick={() => { menu.anchor.focus(); setMenu(null); void copyKey(opened) }}><Copy />{text('keys.copyKey')}</button>
      <button type="button" className={`${keyMenuItem} text-destructive`} onClick={() => openDialog({ type: 'delete', key: opened })} disabled={changing}><Trash2 />{text('keys.deleteKey')}</button>
    </KeyPopover>}
    {dialog?.type === 'setup' && <KeySetupDialog initialKey={dialog.key} keyId={dialog.keyId} onCreate={() => openDialog({ type: 'create' })} onClose={closeDialog} />}
    {(dialog?.type === 'create' || dialog?.type === 'edit') && <KeyEditor key={dialog.type === 'edit' ? dialog.key.id : 'new'} current={dialog.type === 'edit' ? dialog.key : undefined} groups={groupRows} onSaved={(key, created) => {
      if (created) { clearParams(); changePage(1); setDialog({ type: 'setup', key }) }
      else closeDialog()
    }} onClose={closeDialog} />}
    {dialog?.type === 'details' && <KeyDetails row={dialog.key} group={keyGroup(dialog.key)} rate={keyRate(dialog.key)} usage={usage.data?.stats[dialog.key.id]} usageBusy={usage.isFetching} usageError={Boolean(usage.error)} now={now} serverOffset={serverOffset} onSetup={() => openDialog({ type: 'setup', key: dialog.key })} onClose={closeDialog} />}
    {dialog?.type === 'bulk' && <KeyBulkEditor rows={dialog.keys} groups={groupRows} onUpdated={(updated) => setSelected((previous) => previous.filter((id) => !updated.includes(id)))} onClose={closeDialog} />}
    {dialog?.type === 'delete' && <KeyDialog title={text('keys.deleteThisApiKey')} description={text('keys.requestsUsingWillStopWorkingThis', { name: dialog.key.name })} busy={remove.isPending} onClose={closeDialog}>
      {remove.error && <p role="alert" className="mb-4 text-sm text-destructive">{errorText(remove.error)}</p>}
      <div className="flex justify-end gap-2"><Button variant="outline" onClick={closeDialog} disabled={remove.isPending}>{text('common.cancel')}</Button><Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(dialog.key.id, { onSuccess: () => { toast.success(text('keys.keyDeleted')); closeDialog(); if (rows.length === 1 && page > 1) changePage(page - 1); else setSelected((previous) => previous.filter((id) => id !== dialog.key.id)) } })}>{text('keys.deleteKey')}</Button></div>
    </KeyDialog>}
  </WorkspacePage>
}

export default KeysPage
