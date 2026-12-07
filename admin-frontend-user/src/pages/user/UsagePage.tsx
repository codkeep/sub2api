import { groupOptionRenderer } from '@/components/common/GroupLabel'
import { groupsByUniqueName } from '@/lib/group-appearance'
import { formatLocale, type MessageKey } from '@/i18n'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Columns3, Download, RefreshCw, SlidersHorizontal, X } from 'lucide-react'
import { toast } from 'sonner'
import { errorMessage, usePortalPreferences } from '@/components/layout/portal'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { PortalDialog } from '@/components/common/PortalDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { api, type UsageErrorFilters, type UsageFilters } from '@/services/api'
import { useAvailableGroupsQuery, usePanelQuery, usePublicSettingsQuery } from '@/services/query-hooks'
import { useAuthStore } from '@/stores/auth-store'
import type { KeyGroup, UsageLog } from '@/types'
import { count, Field, PAGE_SIZE, QueryResult, Select } from './shared'
import { UsageDatePicker } from './UsageDatePicker'
import { rangeForPreset, type DateRange } from './usage-dates'
import { UsageBreakdown, UsageSummary } from './UsageOverview'
import { granularityForRange, type Granularity } from './usage-chart'
import { UsageChartToolbar } from './UsageChartLayout'
import { UsageLogDetail } from './UsageLogDetail'
import { UsageColumnPicker, UsageErrorDialog, UsageOptionsSelect, UsagePagination, UsageTable, errorColumns, usageColumns, useHiddenUsageColumns } from './UsageTables'
import { billingModes, errorCategories, exportUsage, latestFirst, requestKinds, usageKeyOptions, type Sort, type Translate } from './usage-data'
import '@/styles/usage.css'

type Tab = 'overview' | 'logs' | 'errors'
type Modal = 'filters' | 'columns' | null
type LogFilters = Pick<UsageFilters, 'api_key_id' | 'model' | 'group_id' | 'request_type' | 'native_compaction_v2' | 'billing_type' | 'billing_mode'>
type ErrorFilters = Pick<UsageErrorFilters, 'api_key_id' | 'model' | 'category' | 'status_code'>
const pageSizes = [10, 20, 50, 100]
const validPageSize = (size: number | undefined): size is number => typeof size === 'number' && Number.isInteger(size) && size > 0 && size <= 100

const pillClass = 'h-8 rounded-full px-3 text-xs'

function FilterSelect({ label, value, options, onChange, text }: { label: string; value?: string | number | null; options: readonly (readonly [string, MessageKey])[]; onChange: (value: string) => void; text: Translate }) {
  return <Field label={label}><Select value={value ?? ''} onValueChange={(next) => onChange(next)}><option value="">{text('common.all')}</option>{options.map(([id, messageKey]) => <option key={id} value={id}>{text(messageKey)}</option>)}</Select></Field>
}

function DialogActions({ onReset, text }: { onReset: () => void; text: Translate }) {
  return <div className="flex flex-wrap justify-end gap-2 border-t pt-4"><Button type="button" variant="ghost" onClick={onReset}>{text('usage.reset')}</Button><Button type="submit">{text('usage.apply')}</Button></div>
}


type Options = { id: number; name: string }[]
type FilterProps = { keys?: Options; keyOptionsState: ReactNode; models: string[]; text: Translate; onClose: () => void }

function ModelInput({ value, models, text, onChange }: { value?: string; models: string[]; text: Translate; onChange: (value: string) => void }) {
  const id = useId()
  return <Field label={text('usage.model')}><Input list={models.length ? id : undefined} value={value || ''} onChange={(event) => onChange(event.currentTarget.value)} placeholder={text('usage.allModelsOrEnterAModel')} />{models.length > 0 && <datalist id={id}>{models.map((model) => <option key={model} value={model} />)}</datalist>}</Field>
}

function LogFilterDialog({ value, keys, keyOptionsState, groups, groupOptionsState, models, subscriptions, text, onApply, onClose }: FilterProps & { value: LogFilters; groups?: KeyGroup[]; groupOptionsState: ReactNode; subscriptions: boolean; onApply: (value: LogFilters) => void }) {
  const [draft, setDraft] = useState(value)
  return <PortalDialog title={text('usage.usageFilters')} onClose={onClose}><form className="space-y-4" onSubmit={(event) => { event.preventDefault(); onApply({ ...draft, model: draft.model?.trim() || undefined, billing_type: subscriptions ? draft.billing_type : undefined }) }}>
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1"><UsageOptionsSelect label={text('usage.apiKey')} value={draft.api_key_id} items={keys} onChange={(api_key_id) => setDraft({ ...draft, api_key_id })} text={text} />{keyOptionsState}</div>
      <ModelInput value={draft.model} models={models} text={text} onChange={(model) => setDraft({ ...draft, model })} />
      <div className="space-y-1"><UsageOptionsSelect label={text('usage.group')} value={draft.group_id} items={groups} renderOption={groups && groupOptionRenderer(groups)} onChange={(group_id) => setDraft({ ...draft, group_id })} text={text} />{groupOptionsState}</div>
      <FilterSelect label={text('usage.requestType')} value={draft.request_type} options={requestKinds} onChange={(request_type) => setDraft({ ...draft, request_type: request_type || undefined })} text={text} />
      <FilterSelect label={text('usage.nativeCompactionV2')} value={draft.native_compaction_v2 ? 'true' : undefined} options={[['true', 'usage.filter.true']]} onChange={(value) => setDraft({ ...draft, native_compaction_v2: value === 'true' || undefined })} text={text} />
      {subscriptions && <FilterSelect label={text('usage.billedTo')} value={draft.billing_type} options={[['0', 'usage.filter.0'], ['1', 'usage.filter.1']]} onChange={(value) => setDraft({ ...draft, billing_type: value === '' ? undefined : Number(value) })} text={text} />}
      <FilterSelect label={text('usage.billingMode')} value={draft.billing_mode} options={billingModes} onChange={(billing_mode) => setDraft({ ...draft, billing_mode: billing_mode || undefined })} text={text} />
    </div>
    <DialogActions onReset={() => setDraft({})} text={text} />
  </form></PortalDialog>
}

function ErrorFilterDialog({ value, keys, keyOptionsState, models, text, onApply, onClose }: FilterProps & { value: ErrorFilters; onApply: (value: ErrorFilters) => void }) {
  const [draft, setDraft] = useState(value)
  return <PortalDialog title={text('usage.errorFilters')} onClose={onClose}><form className="space-y-4" onSubmit={(event) => { event.preventDefault(); onApply({ ...draft, model: draft.model?.trim() || undefined }) }}>
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1"><UsageOptionsSelect label={text('usage.apiKey')} value={draft.api_key_id} items={keys} onChange={(api_key_id) => setDraft({ ...draft, api_key_id })} text={text} />{keyOptionsState}</div>
      <ModelInput value={draft.model} models={models} text={text} onChange={(model) => setDraft({ ...draft, model })} />
      <FilterSelect label={text('usage.category')} value={draft.category} options={errorCategories} onChange={(category) => setDraft({ ...draft, category: category || undefined })} text={text} />
      <Field label={text('usage.httpStatus')}><Input type="number" min={100} max={599} step={1} placeholder={text('usage.allStatusesEG429')} value={draft.status_code ?? ''} onChange={(event) => setDraft({ ...draft, status_code: event.currentTarget.value ? event.currentTarget.valueAsNumber : undefined })} /></Field>
    </div>
    <DialogActions onReset={() => setDraft({})} text={text} />
  </form></PortalDialog>
}

function optionsState(query: { isPending: boolean; error: unknown; refetch: () => unknown }, text: Translate) {
  if (query.error != null) return <p className="text-xs text-muted-foreground" role="status">{text('usage.couldNotLoadOptions')} <button type="button" className="text-foreground underline underline-offset-2" onClick={() => void query.refetch()}>{text('common.retry')}</button></p>
  return query.isPending ? <p className="text-xs text-muted-foreground" role="status">{text('usage.loadingOptions')}</p> : null
}

export function UsagePage() {
  const { locale, text } = usePortalPreferences()
  const [tab, setTab] = useState<Tab>('overview')
  const [modal, setModal] = useState<Modal>(null)
  const [range, setRange] = useState(() => rangeForPreset('last24Hours'))
  const [regularFilters, setRegularFilters] = useState<LogFilters>({})
  const [errorFilters, setErrorFilters] = useState<ErrorFilters>({})
  const [granularity, setGranularity] = useState<Granularity>(() => granularityForRange(range.dates.start_date, range.dates.end_date))
  const [logPage, setLogPage] = useState(1)
  const [errorPage, setErrorPage] = useState(1)
  const [logPageSize, setLogPageSize] = useState<number>()
  const [errorPageSize, setErrorPageSize] = useState<number>()
  const [logSort, setLogSort] = useState<Sort>(latestFirst)
  const [errorSort, setErrorSort] = useState<Sort>(latestFirst)
  const [record, setRecord] = useState<UsageLog | null>(null)
  const [errorId, setErrorId] = useState<number | null>(null)
  const exporter = useRef<AbortController | null>(null)
  const [exporting, setExporting] = useState(false)
  const logPreferences = useHiddenUsageColumns('logs')
  const errorPreferences = useHiddenUsageColumns('errors')
  const settings = usePublicSettingsQuery()
  const canViewErrors = settings.data?.allow_user_view_error_requests === true
  const subscriptions = settings.data?.subscription_enabled !== false
  const activeTab = tab === 'errors' && !canViewErrors ? 'logs' : tab
  const overview = activeTab === 'overview'
  const errorsVisible = activeTab === 'errors'
  const listVisible = activeTab === 'logs'
  const regularParams = { ...range.dates, ...regularFilters, billing_type: subscriptions ? regularFilters.billing_type : undefined }
  const errorParams = { ...range.dates, ...errorFilters, ...errorSort }
  const defaultSize = validPageSize(settings.data?.table_default_page_size) ? settings.data.table_default_page_size : PAGE_SIZE
  const logSize = logPageSize ?? defaultSize
  const errorSize = errorPageSize ?? defaultSize
  const sizeOptions = [...new Set([errorsVisible ? errorSize : logSize, ...(settings.data?.table_page_size_options?.filter(validPageSize) ?? pageSizes)])].sort((a, b) => a - b)
  const overviewStats = usePanelQuery('usage', ['overview', regularParams], (signal) => api.usageStats(regularParams, signal), { enabled: overview })
  const snapshotParams = { ...regularParams, granularity, include_trend: true, include_model_stats: true, include_group_stats: true }
  const snapshotEnabled = overview && (overviewStats.data?.total_requests ?? 0) > 0
  const snapshot = usePanelQuery('usage', ['snapshot', snapshotParams], (signal) => api.usageSnapshot(snapshotParams, signal), { enabled: snapshotEnabled })
  const listParams = { ...regularParams, ...logSort, page: logPage, page_size: logSize }
  const list = usePanelQuery('usage', ['list', listParams], (signal) => api.usage(listParams, signal), { enabled: listVisible })
  const errorsParams = { ...errorParams, page: errorPage, page_size: errorSize }
  const errors = usePanelQuery('usage', ['errors', errorsParams], (signal) => api.usageErrors(errorsParams, signal), { enabled: errorsVisible && canViewErrors })
  const keys = usePanelQuery('usage', ['key-options'], usageKeyOptions, { enabled: modal === 'filters', staleTime: 60_000 })
  const groups = useAvailableGroupsQuery((modal === 'filters' && !errorsVisible)
    || (overview && !!snapshot.data?.groups?.some((row) => row.group_id > 0))
    || (errorsVisible && canViewErrors && !!errors.data?.items.some((row) => row.group_name)))
  const groupsById = new Map(groups.data?.map((group) => [group.id, group]))
  const errorGroups = groupsByUniqueName(groups.data ?? [])
  const closeModal = () => setModal(null)
  const logColumns = usageColumns(text, formatLocale(locale), setRecord, settings.data, logPreferences.hidden)
  const failureColumns = errorColumns(text, setErrorId, errorGroups)
  const modelOptions = [...new Set((errorsVisible ? errors.data?.items : [...(list.data?.items ?? []), ...(snapshot.data?.models ?? [])])?.map(({ model }) => model).filter(Boolean) ?? [])]
  const activeFilterCount = Object.values(errorsVisible ? errorFilters : regularParams).filter((value) => value != null && value !== '').length - (errorsVisible ? 0 : 2)
  const refreshBusy = overview ? overviewStats.isFetching || snapshot.isFetching : errorsVisible ? errors.isFetching : list.isFetching

  useEffect(() => {
    const unsubscribe = useAuthStore.subscribe((next, previous) => { if (next.epoch !== previous.epoch || next.user?.id !== previous.user?.id || next.status !== 'authenticated') exporter.current?.abort() })
    return () => { unsubscribe(); exporter.current?.abort() }
  }, [])

  function switchTab(next: Tab) { setModal(null); setRecord(null); setErrorId(null); setTab(next) }
  function chooseRange(value: DateRange) {
    setRange(value)
    setGranularity(granularityForRange(value.dates.start_date, value.dates.end_date))
    setLogPage(1)
    setErrorPage(1)
  }
  function refresh() {
    if (errorsVisible && canViewErrors) void errors.refetch()
    else if (listVisible) void list.refetch()
    else { void overviewStats.refetch(); if (snapshotEnabled) void snapshot.refetch() }
  }
  async function download() {
    if (exporter.current || useAuthStore.getState().status !== 'authenticated') return
    const controller = new AbortController()
    exporter.current = controller
    setExporting(true)
    try {
      const downloaded = await exportUsage({ ...regularParams, ...logSort }, controller.signal, (seconds) => toast.info(text('usage.exportIsRateLimitedRetryingIn', { seconds })), text)
      if (!controller.signal.aborted) toast[downloaded ? 'success' : 'info'](downloaded ? text('usage.usageExported') : text('usage.noMatchingRecordsToExport'))
    } catch (error) {
      if (!controller.signal.aborted) toast.error(errorMessage(error, text('usage.couldNotExportUsage')))
    } finally {
      if (exporter.current === controller) { exporter.current = null; if (!controller.signal.aborted) setExporting(false) }
    }
  }

  const filterAction = <Button size="sm" variant="secondary" className={pillClass} onClick={() => setModal('filters')}><SlidersHorizontal />{text('usage.filters')}{activeFilterCount > 0 && <span className="rounded-full bg-background px-1.5 tabular-nums">{count(activeFilterCount)}</span>}</Button>
  const recordsToolbar = <div className="flex flex-wrap items-center gap-2">
    <UsageDatePicker value={range} onApply={chooseRange} locale={locale} text={text} compact />
    {filterAction}
    <Button size="sm" variant="secondary" className={pillClass} onClick={() => setModal('columns')}><Columns3 />{text('usage.columns')}</Button>
  </div>
  const commonOptions = { keys: keys.data, keyOptionsState: optionsState(keys, text), models: modelOptions, text, onClose: closeModal }
  const tabActions = <>
    <Button size="sm" variant="secondary" className={pillClass} onClick={refresh} disabled={refreshBusy}><RefreshCw className={refreshBusy ? 'motion-safe:animate-spin' : undefined} />{text('common.refresh')}</Button>
    {!errorsVisible && <Button size="sm" variant="secondary" className={pillClass} disabled={exporting} onClick={() => void download()}><Download />{exporting ? text('usage.exporting') : text('usage.export')}</Button>}
    {exporting && <Button size="sm" variant="ghost" className={pillClass} onClick={() => { exporter.current?.abort(); exporter.current = null; setExporting(false) }}><X />{text('usage.stopExport')}</Button>}
  </>
  return <WorkspacePage title={text('usage.usage')}><Tabs value={activeTab} onValueChange={(next) => switchTab(next as Tab)} activationMode="manual" className="space-y-4">
    <TabsList aria-label={text('usage.usageViews')} actions={tabActions}>
      <TabsTrigger value="overview">{text('usage.overview')}</TabsTrigger>
      <TabsTrigger value="logs">{text('usage.logs')}</TabsTrigger>
      {canViewErrors && <TabsTrigger value="errors">{text('usage.errors')}</TabsTrigger>}
    </TabsList>
    <TabsContent value="overview" className="space-y-4">
      <QueryResult query={overviewStats}>{(stats) => <UsageSummary stats={stats} locale={locale} text={text} />}</QueryResult>
      <div className="space-y-4">
        <UsageChartToolbar range={range} onRange={chooseRange} locale={locale} granularity={granularity} onGranularity={setGranularity} actions={filterAction} text={text} />
        {snapshotEnabled && snapshot.isError && <QueryResult query={snapshot}>{() => null}</QueryResult>}
        {overviewStats.data && <UsageBreakdown snapshot={snapshot.data} stats={overviewStats.data} groups={groupsById} loading={snapshotEnabled && snapshot.isPending} text={text} />}
      </div>
    </TabsContent>
    <TabsContent value="logs" className="space-y-4">
      {recordsToolbar}
      <QueryResult query={list}>{(data) => <>
        <div className="portal-usage-records"><UsageTable records rows={data.items} columns={logColumns} hidden={logPreferences.hidden} sort={logSort} onSort={(value) => { setLogSort(value); setLogPage(1) }} empty={text('usage.noRequestsMatchTheseFilters')} /></div>
        <UsagePagination page={data.page} pages={data.pages} total={data.total} pageSize={data.page_size ?? logSize} size={logSize} sizes={sizeOptions} busy={list.isFetching} setPage={setLogPage} setSize={(size) => { setLogPageSize(size); setLogPage(1) }} text={text} />
      </>}</QueryResult>
    </TabsContent>
    {canViewErrors && <TabsContent value="errors" className="space-y-4">
      {recordsToolbar}
      <QueryResult query={errors}>{(data) => <>
        <UsageTable rows={data.items} columns={failureColumns} hidden={errorPreferences.hidden} sort={errorSort} onSort={(value) => { setErrorSort(value); setErrorPage(1) }} empty={text('usage.noErrorsMatchTheseFilters')} />
        <UsagePagination page={data.page} pages={data.pages} total={data.total} pageSize={data.page_size ?? errorSize} size={errorSize} sizes={sizeOptions} busy={errors.isFetching} setPage={setErrorPage} setSize={(size) => { setErrorPageSize(size); setErrorPage(1) }} text={text} />
      </>}</QueryResult>
    </TabsContent>}
    {modal === 'filters' && (errorsVisible ? <ErrorFilterDialog {...commonOptions} value={errorFilters} onApply={(value) => { setErrorFilters(value); setErrorPage(1); closeModal() }} /> : <LogFilterDialog {...commonOptions} value={regularFilters} groups={groups.data} groupOptionsState={optionsState(groups, text)} subscriptions={subscriptions} onApply={(value) => { setRegularFilters(value); setLogPage(1); closeModal() }} />)}
    {modal === 'columns' && !overview && <PortalDialog title={text('usage.visibleColumns')} onClose={closeModal}>{errorsVisible ? <UsageColumnPicker columns={failureColumns} preferences={errorPreferences} text={text} /> : <UsageColumnPicker columns={logColumns} preferences={logPreferences} text={text} />}</PortalDialog>}
    {listVisible && record && <UsageLogDetail row={record} text={text} locale={formatLocale(locale)} settings={settings.data} onClose={() => setRecord(null)} />}
    {errorsVisible && canViewErrors && errorId != null && <UsageErrorDialog id={errorId} text={text} groups={errorGroups} onClose={() => setErrorId(null)} />}
  </Tabs></WorkspacePage>
}

export default UsagePage
