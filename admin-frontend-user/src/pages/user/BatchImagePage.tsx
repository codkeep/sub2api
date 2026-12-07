import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { BookOpen, ChevronDown, ChevronLeft, ChevronRight, Download, Image, Plus, RefreshCw } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { toast } from 'sonner'
import { PortalDialog } from '@/components/common/PortalDialog'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { PageState } from '@/components/common/PageState'
import { errorMessage, usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { DatePicker } from '@/components/ui/date-picker'
import { Input } from '@/components/ui/input'
import { useBatchImageAccess } from '@/services/batch-image-access'
import { batchImageAPI, batchStatuses, batchTerminal, saveBatchDownload, type BatchImageFilters, type BatchImageJob } from '@/services/batch-image'
import { usePanelQuery, useUserQueryContext } from '@/services/query-hooks'
import { queryKeys } from '@/services/query-keys'
import type { ApiKey } from '@/types'
import BatchApiGuide from './BatchApiGuide'
import BatchImageComposer, { type BatchRetryDraft } from './BatchImageComposer'
import BatchImageDetails from './BatchImageDetails'
import { BatchCost, BatchStatus, useBatchStatusText } from './batch-image-ui'
import { count, Field, Select, Table } from './shared'

type JobRow = { job: BatchImageJob; keyId: number; keyName: string }
type Action = 'cancel' | 'download' | 'remove' | 'outputs'
type Offsets = Record<number, number>
const canAct = (job: BatchImageJob, action: Action) => {
  if (action === 'cancel') return ['queued', 'running'].includes(job.status)
  if (action === 'remove') return batchTerminal.has(job.status)
  return job.success_count > 0 && job.status !== 'output_deleted' && !job.output_deleted_at && batchTerminal.has(job.status)
}

async function listForKeys(keys: ApiKey[], filters: BatchImageFilters, pageSize: number, offsets: Offsets, signal: AbortSignal) {
  const results: Array<{ key: ApiKey; rows: BatchImageJob[]; more: boolean; used: number }> = []
  const errors: Array<{ keyId: number; name: string; reason: unknown }> = []
  for (let start = 0; start < keys.length && !signal.aborted; start += 6) {
    await Promise.all(keys.slice(start, start + 6).map(async (key) => {
      try {
        const result = await batchImageAPI.list(key.key, filters, pageSize, offsets[key.id] ?? 0, signal)
        results.push({ key, rows: result.data, more: result.has_more, used: 0 })
      } catch (reason) { if (!signal.aborted) errors.push({ keyId: key.id, name: key.name, reason }) }
    }))
  }
  if (signal.aborted) throw signal.reason
  const rows: JobRow[] = []
  while (rows.length < pageSize) {
    // Consume a prefix of each Key's backend ordering, even when timestamps tie.
    const result = results.reduce<(typeof results)[number] | undefined>((best, candidate) => {
      const job = candidate.rows[candidate.used]
      if (!job) return best
      if (!best) return candidate
      const time = job.created_at - best.rows[best.used].created_at
      return time > 0 || (time === 0 && candidate.key.id > best.key.id) ? candidate : best
    }, undefined)
    if (!result) break
    rows.push({ job: result.rows[result.used++], keyId: result.key.id, keyName: result.key.name })
  }
  const next: Offsets = { ...offsets }
  for (const result of results) next[result.key.id] = (offsets[result.key.id] ?? 0) + result.used
  return { rows, errors, next, hasMore: !errors.length && results.some((result) => result.more || result.rows.length > result.used) }
}

export default function BatchImagePage() {
  const { text } = usePortalPreferences()
  const { pathname } = useLocation()
  const { query, allowed } = useBatchImageAccess()
  const isGuide = pathname.startsWith('/docs/')
  const [guideOpen, setGuideOpen] = useState(false)
  const guideAction = !isGuide && <Button type="button" size="sm" variant="outline" aria-haspopup="dialog" onClick={() => setGuideOpen(true)}><BookOpen aria-hidden="true" />{text('batchImage.apiGuide')}</Button>
  return <WorkspacePage title={text(isGuide ? 'batchImage.batchImageApiGuide' : 'batchImage.batchImages')} className="space-y-4">
    {isGuide ? <BatchApiGuide actions={<Button asChild size="sm" variant="outline"><Link to="/batch-image"><Image aria-hidden="true" />{text('batchImage.backToWorkspace')}</Link></Button>} />
      : guideOpen && <PortalDialog wide title={text('batchImage.batchImageApiGuide')} onClose={() => setGuideOpen(false)}><BatchApiGuide embedded /></PortalDialog>}
    {query.isLoading ? <PageState loading /> : !allowed ? <PageState error={query.error} retry={() => void query.refetch()} title={query.error ? undefined : text('batchImage.noEligibleApiKeys')} description={query.error ? undefined : text('batchImage.anActiveApiKeyInA')} action={<div className="flex flex-wrap items-center justify-center gap-2">
      {guideAction}
      <Button asChild variant="outline" size="sm"><Link to="/keys">{text('batchImage.manageApiKeys')}</Link></Button>
    </div>} /> : <BatchWorkspace keys={query.data ?? []} guideAction={guideAction} />}
  </WorkspacePage>
}

function BatchWorkspace({ keys, guideAction }: { keys: ApiKey[]; guideAction: ReactNode }) {
  const { text } = usePortalPreferences()
  const statusText = useBatchStatusText()
  const client = useQueryClient()
  const { epoch, userId } = useUserQueryContext()
  const [keyFilter, setKeyFilter] = useState(0)
  const [filters, setFilters] = useState<BatchImageFilters>({})
  const [dateFilters, setDateFilters] = useState({ from: '', to: '' })
  const [size, setSize] = useState(20)
  const [pages, setPages] = useState<Offsets[]>([{}])
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [details, setDetails] = useState<JobRow | null>(null)
  const [draft, setDraft] = useState<{ keyId?: number; retry?: BatchRetryDraft } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const work = useRef<AbortController | null>(null)
  useEffect(() => () => work.current?.abort(), [])
  const activeKeys = keyFilter ? keys.filter((key) => key.id === keyFilter) : keys
  const offsets = pages[pages.length - 1]
  const refreshData = useCallback(() => {
    void client.invalidateQueries({ queryKey: queryKeys.session(epoch, userId ?? undefined), predicate: (query) => query.queryKey[5] === 'batch-image' && ['jobs', 'job', 'items'].includes(String(query.queryKey[6])) })
  }, [client, epoch, userId])
  const jobs = usePanelQuery('batch-image', ['jobs', activeKeys.map((key) => `${key.id}:${key.updated_at}`).join(','), { ...filters }, size, JSON.stringify(offsets)],
    (signal) => listForKeys(activeKeys, filters, size, offsets, signal), {
      enabled: !!activeKeys.length, refetchOnWindowFocus: false,
      refetchInterval: (value) => pages.length === 1 && !busy && value?.rows.some(({ job }) => !batchTerminal.has(job.status)) ? 10_000 : false,
    })
  const rows = jobs.data?.rows ?? []
  const rootKey = (keyId: number, id: string) => `${keyId}:${id}`
  const rootKeys = new Set(rows.filter(({ job }) => !job.parent_batch_id).map(({ job, keyId }) => rootKey(keyId, job.id)))
  const children = new Map<string, JobRow[]>()
  for (const row of rows) {
    if (!row.job.parent_batch_id) continue
    const parent = rootKey(row.keyId, row.job.parent_batch_id)
    if (rootKeys.has(parent)) children.set(parent, [...(children.get(parent) ?? []), row])
  }
  const visibleRows = rows.flatMap((row) => {
    if (row.job.parent_batch_id && rootKeys.has(rootKey(row.keyId, row.job.parent_batch_id))) return []
    const id = rootKey(row.keyId, row.job.id)
    return expanded.has(id) ? [row, ...(children.get(id) ?? [])] : [row]
  })
  const selected = rows.filter((row) => picked.has(row.job.id))
  const detailsKey = details && keys.find((key) => key.id === details.keyId)

  function firstPage() { setPages([{}]); setPicked(new Set()); setExpanded(new Set()); setError('') }
  function toggleFamily(row: JobRow) {
    const id = rootKey(row.keyId, row.job.id)
    const next = new Set(expanded)
    if (next.delete(id)) {
      const hidden = new Set(children.get(id)?.map(({ job }) => job.id))
      setPicked((value) => new Set([...value].filter((key) => !hidden.has(key))))
    } else next.add(id)
    setExpanded(next)
  }
  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: string) => String(form.get(name) || '').trim() || undefined
    const { from, to: until } = dateFilters
    if (from && until && from > until) { setError(text('batchImage.theEndDateMustNotPrecede')); return }
    const end = until ? new Date(`${until}T00:00:00`) : undefined
    if (end) end.setDate(end.getDate() + 1)
    setKeyFilter(Number(value('key') ?? 0)); setFilters({ task_name: value('task'), status: value('status'), downloaded: value('downloaded'), from: from ? new Date(`${from}T00:00:00`).toISOString() : undefined, to: end?.toISOString() }); firstPage()
  }
  async function act(action: Action, input: JobRow[]) {
    const list = input.filter(({ job }) => canAct(job, action))
    if (!list.length || work.current) return
    if (action !== 'download') {
      const prompts: Record<Exclude<Action, 'download'>, string> = {
        cancel: text('batchImage.requestCancellationForTheSelectedJobs'),
        remove: text('batchImage.removeTheSelectedRecordsFromThe'),
        outputs: text('batchImage.permanentlyDeleteTheGeneratedFiles'),
      }
      if (!window.confirm(prompts[action])) return
    }
    const controller = new AbortController(); work.current = controller
    setBusy(true); setError('')
    const failures: string[] = []
    let success = 0
    try {
      for (const { job, keyId } of list) {
        if (controller.signal.aborted) return
        try {
          const key = keys.find((value) => value.id === keyId)
          if (!key) throw new Error(text('batchImage.apiKeyIsNoLongerAvailable'))
          if (action === 'cancel') await batchImageAPI.cancel(key.key, job.id, controller.signal)
          else if (action === 'download') {
            const zip = await batchImageAPI.zip(key.key, job.id, controller.signal)
            if (!controller.signal.aborted) saveBatchDownload(zip, `${job.id}.zip`)
          } else await batchImageAPI.remove(key.key, job.id, action === 'outputs', controller.signal)
          success++
        } catch (reason) { failures.push(`${job.task_name || job.id} · ${errorMessage(reason, text('batchImage.actionFailed'))}`) }
      }
      if (controller.signal.aborted) return
      if (success) toast.success(text('batchImage.jobsProcessed', { count: count(success) }))
      if (failures.length) setError(failures.join('\n'))
      setPicked(new Set()); refreshData()
    } finally { work.current = null; if (!controller.signal.aborted) setBusy(false) }
  }
  async function prepareRetry(row: JobRow) {
    const key = keys.find((item) => item.id === row.keyId)
    if (!key || work.current || !batchTerminal.has(row.job.status)) return
    const controller = new AbortController(); work.current = controller
    setBusy(true); setError('')
    try {
      const prompts: BatchRetryDraft['prompts'] = []
      const ids = new Set<string>()
      const max = 200
      let complete = false
      while (prompts.length < max) {
        const result = await batchImageAPI.items(key.key, row.job.id, 'failed', Math.min(100, max - prompts.length), prompts.length, controller.signal)
        if (controller.signal.aborted) return
        let valid = true
        for (const item of result.data) {
          if (ids.has(item.custom_id) || item.status !== 'failed') { valid = false; break }
          ids.add(item.custom_id)
          prompts.push({ customId: item.custom_id, prompt: item.prompt_preview ?? '' })
        }
        if (!valid || prompts.length > max) break
        if (!result.has_more) { complete = true; break }
        if (!result.data.length) break
      }
      if (!complete) {
        setError(text('batchImage.theFailedItemsCouldNotAll'))
        return
      }
      if (prompts.length) setDraft({ keyId: row.keyId, retry: { job: row.job, prompts } })
      else setError(text('batchImage.thereAreNoFailedItemsTo'))
    } catch (reason) { if (!controller.signal.aborted) setError(errorMessage(reason, text('batchImage.couldNotLoadFailedItems'))) }
    finally { work.current = null; if (!controller.signal.aborted) setBusy(false) }
  }

  return <>
    <section className="portal-panel-surface rounded-xl" aria-labelledby="batch-workspace-heading">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3.5">
        <div className="min-w-0 space-y-0.5">
          <h2 id="batch-workspace-heading" className="text-sm font-semibold">{text('batchImage.jobs')}</h2>
          <p className="text-xs leading-relaxed text-muted-foreground">{text('batchImage.upTo4ImagesPerItem')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {guideAction}
          <Button type="button" size="icon" variant="outline" className="size-8" aria-label={text('batchImage.refreshJobs')} title={text('batchImage.refreshJobs')} disabled={busy || jobs.isFetching || !activeKeys.length} onClick={() => void jobs.refetch()}><RefreshCw className={jobs.isFetching ? 'motion-safe:animate-spin' : undefined} aria-hidden="true" /></Button>
          <Button type="button" size="sm" aria-haspopup="dialog" disabled={busy} onClick={() => setDraft({ keyId: activeKeys[0]?.id ?? keys[0]?.id })}><Plus aria-hidden="true" />{text('batchImage.newJob')}</Button>
        </div>
      </div>
      <form onSubmit={applyFilters} onReset={() => { setKeyFilter(0); setFilters({}); setDateFilters({ from: '', to: '' }); firstPage() }} className="grid grid-cols-2 gap-3 p-4 max-[359px]:grid-cols-1 xl:grid-cols-[minmax(0,1.35fr)_repeat(3,minmax(0,1fr))]">
      <Field label={text('batchImage.jobName')}><Input name="task" type="search" placeholder={text('batchImage.searchJobs')} /></Field>
      <Field label="API Key"><Select name="key"><option value="0">{text('batchImage.allKeys')}</option>{keys.map((key) => <option value={key.id} key={key.id}>{key.name}</option>)}</Select></Field>
      <Field label={text('batchImage.status')}><Select name="status"><option value="">{text('batchImage.allStatuses')}</option>{batchStatuses.map((status) => <option key={status} value={status}>{statusText(status)}</option>)}</Select></Field>
      <Field label={text('batchImage.downloadStatus')}><Select name="downloaded"><option value="">{text('common.all')}</option><option value="true">{text('batchImage.downloaded')}</option><option value="false">{text('batchImage.notDownloaded')}</option></Select></Field>
      <Field label={text('batchImage.startDate')}><DatePicker label={text('batchImage.startDate')} value={dateFilters.from} clearable onValueChange={(from) => setDateFilters((dates) => ({ ...dates, from }))} /></Field>
      <Field label={text('batchImage.endDate')}><DatePicker label={text('batchImage.endDate')} value={dateFilters.to} clearable onValueChange={(to) => setDateFilters((dates) => ({ ...dates, to }))} /></Field>
        <div className="col-span-full flex flex-wrap items-end gap-2 xl:col-span-2"><Button type="submit" size="sm" variant="outline" disabled={busy}>{text('batchImage.applyFilters')}</Button><Button type="reset" size="sm" variant="ghost" disabled={busy}>{text('batchImage.reset')}</Button></div>
      </form>
    </section>
    {error && <p role="alert" className="whitespace-pre-line rounded-md border bg-card p-3 text-sm text-destructive">{error}</p>}
    {(jobs.data?.errors ?? []).map(({ keyId, name, reason }) => <p role="alert" className="text-sm text-destructive" key={keyId}>{name} · {errorMessage(reason, text('batchImage.unableToLoadJobs'))}</p>)}
    {selected.length > 0 && <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-2 pl-3 text-sm">
      <span>{text('batchImage.selected', { count: count(selected.length) })}</span>
      {(['download', 'cancel', 'remove'] as const).map((action) => <Button key={action} variant="outline" size="sm" disabled={busy || !selected.some(({ job }) => canAct(job, action))} onClick={() => void act(action, selected)}>{action === 'download' ? text('batchImage.downloadSelected') : action === 'cancel' ? text('batchImage.cancelSelectedJobs') : text('batchImage.deleteSelectedRecords')}</Button>)}
    </div>}
    {jobs.isLoading || jobs.error ? <PageState loading={jobs.isLoading} error={jobs.error} retry={() => void jobs.refetch()} /> : <Table pinEdges className="portal-batch-table" label={text('batchImage.batchJobs')} rows={visibleRows} rowKey={({ job }) => job.id} isRowSelected={({ job }) => picked.has(job.id)} empty={text('batchImage.noMatchingJobs')} columns={[
      { id: 'select', label: <SelectAll rows={visibleRows} picked={picked} onChange={(value) => setPicked(value ? new Set(visibleRows.map(({ job }) => job.id)) : new Set())} />, render: ({ job }) => <input type="checkbox" className="portal-key-check" aria-label={text('batchImage.select', { name: job.task_name || job.id })} checked={picked.has(job.id)} onChange={(event) => setPicked((current) => { const next = new Set(current); if (event.target.checked) next.add(job.id); else next.delete(job.id); return next })} /> },
      { id: 'job', label: text('batchImage.job'), mobileTitle: true, render: (row) => {
        const id = rootKey(row.keyId, row.job.id)
        const childCount = children.get(id)?.length ?? 0
        const nested = row.job.parent_batch_id && rootKeys.has(rootKey(row.keyId, row.job.parent_batch_id))
        return <div className={`min-w-0 ${nested ? 'border-l pl-3' : ''}`}><button type="button" className="block max-w-full break-words text-left font-semibold hover:underline md:truncate" title={row.job.task_name || row.job.id} onClick={() => setDetails(row)}>{row.job.task_name || row.job.id}</button><p className="break-words text-xs text-muted-foreground md:truncate" title={row.job.parent_batch_id || row.job.id}>{row.job.parent_batch_id ? `${text('batchImage.retry')} ${row.job.parent_batch_id}` : new Date(row.job.created_at * 1000).toLocaleString()}</p>{childCount > 0 && <button type="button" className="mt-1 inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground" aria-expanded={expanded.has(id)} onClick={() => toggleFamily(row)}><ChevronDown className={`size-3 ${expanded.has(id) ? 'rotate-180' : ''}`} />{text('batchImage.retriesOnThisPage', { count: count(childCount) })}</button>}</div>
      } },
      { id: 'model', label: text('batchImage.model'), render: ({ job }) => <p className="break-words md:truncate" title={job.model}>{job.model}</p> },
      { id: 'key', label: text('batchImage.apiKey'), render: ({ keyName }) => <p className="break-words text-muted-foreground md:truncate" title={keyName}>{keyName}</p> },
      { id: 'status', label: text('batchImage.status'), render: ({ job }) => <BatchStatus status={job.status} /> },
      { id: 'counts', label: text('batchImage.successFailedTotal'), align: 'right', render: ({ job }) => <span className="tabular-nums">{count(job.success_count)} / {count(job.fail_count)} / {count(job.item_count)}</span> },
      { id: 'cost', label: text('batchImage.cost'), align: 'right', render: ({ job }) => <BatchCost job={job} /> },
      { id: 'download', label: text('batchImage.download'), render: ({ job }) => job.downloaded_at ? text('batchImage.downloaded') : text('batchImage.notDownloaded') },
      { id: 'actions', label: text('batchImage.actions'), render: (row) => <div className="portal-batch-row-actions">
        {canAct(row.job, 'download') && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('download', [row])}><Download aria-hidden="true" />ZIP</Button>}
        {canAct(row.job, 'cancel') && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('cancel', [row])}>{text('common.cancel')}</Button>}
        {row.job.fail_count > 0 && batchTerminal.has(row.job.status) && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void prepareRetry(row)}>{text('batchImage.retryFailed')}</Button>}
        {canAct(row.job, 'outputs') && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('outputs', [row])}>{text('batchImage.deleteOutputs')}</Button>}
        {canAct(row.job, 'remove') && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act('remove', [row])}>{text('batchImage.deleteRecord')}</Button>}
      </div> },
    ]} />}
    <nav className="portal-pagination" aria-label={text('batchImage.batchJobPagination')}><Select className="h-8 w-auto" aria-label={text('batchImage.jobsPerPage')} value={size} onValueChange={(next) => { setSize(Number(next)); firstPage() }}>{[20, 50, 100].map((value) => <option value={value} key={value}>{text('batchImage.perPage', { value })}</option>)}</Select><div className="ml-auto flex items-center gap-2"><Button variant="outline" size="icon" className="size-8" aria-label={text('batchImage.previousPage')} disabled={pages.length === 1 || jobs.isFetching} onClick={() => { setPages((current) => current.slice(0, -1)); setPicked(new Set()) }}><ChevronLeft aria-hidden="true" /></Button><span aria-live="polite">{text('batchImage.page', { page: count(pages.length) })}</span><Button variant="outline" size="icon" className="size-8" aria-label={text('batchImage.nextPage')} disabled={!jobs.data?.hasMore || jobs.isFetching} onClick={() => { if (jobs.data) setPages([...pages, jobs.data.next]); setPicked(new Set()) }}><ChevronRight aria-hidden="true" /></Button></div></nav>
    {draft && <BatchImageComposer keys={keys} initialKey={draft.keyId} retry={draft.retry} onClose={() => setDraft(null)} onCreated={(job, keyId) => { setDraft(null); refreshData(); setDetails({ job, keyId, keyName: keys.find((item) => item.id === keyId)?.name ?? '' }); toast.success(text('batchImage.jobSubmitted')) }} />}
    {details && detailsKey && <BatchImageDetails key={details.job.id} apiKey={detailsKey} original={details.job} onActivity={refreshData} onRetry={(retry) => { setDraft({ keyId: detailsKey.id, retry }); setDetails(null) }} onClose={() => setDetails(null)} />}
  </>
}

function SelectAll({ rows, picked, onChange }: { rows: JobRow[]; picked: Set<string>; onChange: (checked: boolean) => void }) {
  const { text } = usePortalPreferences()
  const ref = useRef<HTMLInputElement>(null)
  const checked = rows.length > 0 && rows.every(({ job }) => picked.has(job.id))
  useEffect(() => { if (ref.current) ref.current.indeterminate = !checked && rows.some(({ job }) => picked.has(job.id)) }, [checked, rows, picked])
  return <input ref={ref} type="checkbox" className="portal-key-check" checked={checked} aria-label={text('batchImage.selectAllJobsOnThisPage')} onChange={(event) => onChange(event.target.checked)} />
}

