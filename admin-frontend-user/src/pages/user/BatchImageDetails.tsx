import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Copy, Download, Image, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { PageState } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { batchImageAPI, batchTerminal, imageMimeTypes, saveBatchDownload, type BatchImageItem, type BatchImageJob } from '@/services/batch-image'
import { batchRootId, loadBatchFamily, type BatchFamilyItem } from '@/services/batch-image-family'
import { usePanelQuery } from '@/services/query-hooks'
import type { ApiKey } from '@/types'
import { BatchCost, BatchDialog, BatchStatus } from './batch-image-ui'
import type { BatchRetryDraft } from './BatchImageComposer'
import { amount, count, dateTime, Select, Table } from './shared'

const itemsPerPage = 30

export default function BatchImageDetails({ apiKey, original, onActivity, onRetry, onClose }: { apiKey: ApiKey; original: BatchImageJob; onActivity: () => void; onRetry: (draft: BatchRetryDraft) => void; onClose: () => void }) {
  const { text } = usePortalPreferences()
  const [selection, setSelection] = useState<{ item: BatchImageItem; index: number } | null>(null)
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(0)
  const [scope, setScope] = useState<'job' | 'family'>('job')
  const keyParts = [apiKey.id, apiKey.updated_at ?? null, original.id] as const
  const detail = usePanelQuery('batch-image', ['job', ...keyParts], (signal) => batchImageAPI.get(apiKey.key, original.id, signal), {
    refetchInterval: (value) => value && !batchTerminal.has(value.status) ? 8000 : false,
  })
  const job = detail.data ?? original
  const items = usePanelQuery('batch-image', ['items', ...keyParts, job.status, job.success_count, job.fail_count, status, page],
    (signal) => batchImageAPI.items(apiKey.key, original.id, status, itemsPerPage, page * itemsPerPage, signal), { enabled: scope === 'job' })

  function copy(value: string) {
    void navigator.clipboard.writeText(value).then(() => toast.success(text('batchImage.details.copied')), () => toast.error(text('batchImage.details.clipboardUnavailable')))
  }

  return <BatchDialog title={job.task_name || job.id} description={job.id} onClose={onClose}>
    <div className="space-y-4">
      <div className="grid gap-3 rounded-lg border bg-card p-4 text-sm sm:grid-cols-3">
        <div><span className="mb-1 block text-xs text-muted-foreground">{text('batchImage.details.modelProvider')}</span>{job.model} <span className="text-muted-foreground">· {job.provider}</span></div>
        <div><span className="mb-1 block text-xs text-muted-foreground">{text('batchImage.details.status')}</span><BatchStatus status={job.status} /></div>
        <div><span className="mb-1 block text-xs text-muted-foreground">{text('batchImage.details.succeededFailedTotal')}</span><span className="tabular-nums">{count(job.success_count)} / {count(job.fail_count)} / {count(job.item_count)}</span></div>
        <div><span className="mb-1 block text-xs text-muted-foreground">{text('batchImage.details.costEstimate')}</span><BatchCost job={job} /> <span className="text-muted-foreground">/ {amount(job.estimated_cost, 6)}</span></div>
        <div><span className="mb-1 block text-xs text-muted-foreground">{text('batchImage.details.created')}</span>{dateTime(new Date(job.created_at * 1000).toISOString())}</div>
        <div><span className="mb-1 block text-xs text-muted-foreground">{text('batchImage.details.download')}</span>{job.downloaded_at ? text('batchImage.details.downloaded') : text('batchImage.details.notDownloaded')}</div>
        {job.parent_batch_id && <div className="sm:col-span-3"><span className="mr-2 text-xs text-muted-foreground">{text('batchImage.details.parentJob')}</span><button type="button" className="break-all font-mono hover:underline" onClick={() => copy(job.parent_batch_id!)}>{job.parent_batch_id}</button></div>}
      </div>
      {detail.error && <p role="alert" className="text-sm text-destructive">{detail.error.message}</p>}
      <Tabs value={scope} onValueChange={(next) => { setScope(next as typeof scope); setSelection(null) }} activationMode="manual" className="space-y-4">
        <TabsList aria-label={text('batchImage.details.resultScope')}>
          <TabsTrigger value="job">{text('batchImage.details.thisJob')}</TabsTrigger>
          <TabsTrigger value="family">{text('batchImage.details.combinedResults')}</TabsTrigger>
        </TabsList>
        <TabsContent value="job" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{text('batchImage.details.generatedItems')}</h3>
            <div className="flex items-center gap-2"><Select className="h-8 w-auto" aria-label={text('batchImage.details.itemStatus')} value={status} onValueChange={(next) => { setStatus(next); setPage(0); setSelection(null) }}><option value="">{text('batchImage.details.allStatuses')}</option><option value="succeeded">{text('batchImage.details.succeeded')}</option><option value="failed">{text('batchImage.details.failed')}</option><option value="pending">{text('batchImage.details.pending')}</option></Select><Button size="sm" variant="outline" disabled={items.isFetching || detail.isFetching} onClick={() => { void detail.refetch(); void items.refetch() }}><RefreshCw aria-hidden="true" />{text('common.refresh')}</Button></div>
          </div>
          {items.isPending || items.error ? <PageState loading={items.isPending} error={items.error} retry={() => void items.refetch()} /> : <Table rows={items.data?.data ?? []} rowKey={(item) => item.custom_id} empty={text('batchImage.details.noResultsYet')} columns={[
            { id: 'item', label: text('batchImage.details.item'), mobileTitle: true, render: (item) => <code className="text-xs">{item.custom_id}</code> },
            { label: text('batchImage.details.prompt'), render: (item) => item.prompt_preview ? <button type="button" className="flex max-w-56 items-center gap-1.5 text-left text-xs hover:underline" title={item.prompt_preview} onClick={() => copy(item.prompt_preview!)}><span className="truncate">{item.prompt_preview}</span><Copy className="size-3 shrink-0" aria-hidden="true" /></button> : '—' },
            { label: text('batchImage.details.status'), render: (item) => <BatchStatus status={item.status} /> },
            { label: text('batchImage.details.result'), render: (item) => item.error ? <p className="max-w-52 whitespace-normal break-words text-xs text-muted-foreground">{item.error.message || item.error.code}</p> : item.image_count > 0 ? `${count(item.image_count)} ${text('batchImage.details.images')}` : '—' },
            { id: 'actions', label: text('batchImage.details.action'), render: (item) => item.image_count > 0 && item.status === 'succeeded' && job.status !== 'output_deleted' ? <Button size="sm" variant="ghost" onClick={() => setSelection({ item, index: 0 })}><Image aria-hidden="true" />{text('batchImage.details.preview')}</Button> : '—' },
          ]} />}
          {(page > 0 || items.data?.has_more) && <div className="flex justify-end gap-2 text-sm"><Button size="sm" variant="outline" disabled={!page || items.isFetching} onClick={() => { setPage(page - 1); setSelection(null) }}>{text('common.previous')}</Button><Button size="sm" variant="outline" disabled={!items.data?.has_more || items.isFetching} onClick={() => { setPage(page + 1); setSelection(null) }}>{text('common.next')}</Button></div>}
          {selection && <div className="space-y-3 rounded-lg border bg-card p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><code className="break-all text-xs">{selection.item.custom_id} · {count(selection.index + 1)}/{count(selection.item.image_count)}</code><div className="flex items-center gap-1"><Button size="icon" className="size-8" variant="ghost" aria-label={text('batchImage.details.previousImage')} disabled={!selection.index} onClick={() => setSelection({ ...selection, index: selection.index - 1 })}><ChevronLeft aria-hidden="true" /></Button><Button size="icon" className="size-8" variant="ghost" aria-label={text('batchImage.details.nextImage')} disabled={selection.index + 1 >= selection.item.image_count} onClick={() => setSelection({ ...selection, index: selection.index + 1 })}><ChevronRight aria-hidden="true" /></Button><Button size="sm" variant="outline" onClick={() => setSelection(null)}>{text('batchImage.details.closePreview')}</Button></div></div>
            <Preview key={`${selection.item.custom_id}-${selection.index}`} apiKey={apiKey.key} jobId={job.id} item={selection.item} index={selection.index} onActivity={onActivity} />
          </div>}
        </TabsContent>
        <TabsContent value="family"><BatchFamilyDetails apiKey={apiKey} opened={original} onActivity={onActivity} onRetry={onRetry} /></TabsContent>
      </Tabs>
    </div>
  </BatchDialog>
}

function BatchFamilyDetails({ apiKey, opened, onActivity, onRetry }: { apiKey: ApiKey; opened: BatchImageJob; onActivity: () => void; onRetry: (draft: BatchRetryDraft) => void }) {
  const { text } = usePortalPreferences()
  const [filter, setFilter] = useState('all')
  const [page, setPage] = useState(0)
  const [selection, setSelection] = useState<{ row: BatchFamilyItem; index: number } | null>(null)
  const family = usePanelQuery('batch-image', ['family', apiKey.id, apiKey.updated_at ?? null, batchRootId(opened), opened.id],
    (signal) => loadBatchFamily(apiKey.key, opened, signal), { gcTime: 0, refetchOnWindowFocus: false })
  const data = family.data
  const matching = data?.rows.filter(({ item, recovered }) => filter === 'all' || (filter === 'recovered' ? recovered : filter === 'failed' ? item.status === 'failed' && !recovered : item.status === filter)) ?? []
  const pageCount = Math.max(1, Math.ceil(matching.length / itemsPerPage))
  const currentPage = Math.min(page, pageCount - 1)
  const retry = data?.retryPrompts ?? []
  const canRetry = !!data?.complete && !data.pending && !family.isFetching && !family.error && retry.length > 0 && retry.length <= 200
  const actualCost = data ? data.jobs.reduce((value, job) => value + (job.actual_cost ?? 0), 0) : 0
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{text('batchImage.details.originalAndRetryResults')}</h3>
      <div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={family.isFetching} onClick={() => { setSelection(null); void family.refetch() }}><RefreshCw />{text('batchImage.details.refreshGroup')}</Button>{data && <Button size="sm" disabled={!canRetry} onClick={() => { if (canRetry) onRetry({ job: data.root, prompts: retry }) }}>{text('batchImage.details.retryRemainingFailures', { count: count(retry.length) })}</Button>}</div>
    </div>
    {family.isPending || family.error ? <PageState loading={family.isPending} error={family.error} retry={() => void family.refetch()} /> : data && <>
      <p className="portal-inset rounded-lg p-3 text-sm">{text('batchImage.details.jobsRecovered', { count: count(data.jobs.length), recovered: count(data.recovered) })} <span className="text-muted-foreground">· {text('batchImage.details.settledChargesLoadedJobs')} {amount(actualCost, 6)}</span></p>
      {(!data.complete || data.pending || retry.length > 200) && <p className="text-xs text-muted-foreground">{!data.complete ? text('batchImage.details.onlyPartOfThisGroupCould') : data.pending ? text('batchImage.details.aJobIsStillRunningRefresh') : text('batchImage.details.remainingFailuresExceedTheSubmissionLimit')}</p>}
      <Select className="h-8 w-auto" aria-label={text('batchImage.details.filterCombinedResults')} value={filter} onValueChange={(next) => { setFilter(next); setPage(0); setSelection(null) }}><option value="all">{text('batchImage.details.allResults')}</option><option value="succeeded">{text('batchImage.details.succeeded')}</option><option value="failed">{text('batchImage.details.failedNotRecovered')}</option><option value="recovered">{text('batchImage.details.recoveredByRetry')}</option><option value="pending">{text('batchImage.details.pending')}</option></Select>
      <Table rows={matching.slice(currentPage * itemsPerPage, (currentPage + 1) * itemsPerPage)} rowKey={({ job, item }) => JSON.stringify([job.id, item.custom_id])} empty={text('batchImage.details.noMatchingResults')} columns={[
        { label: text('batchImage.details.source'), render: ({ job }) => <div className="max-w-32"><span className="block truncate text-xs" title={job.id}>{job.task_name || job.id}</span><span className="text-xs text-muted-foreground">{job.id === data.root.id ? text('batchImage.details.original') : text('batchImage.details.retryJob')}</span></div> },
        { id: 'item', label: text('batchImage.details.itemPromptPreview'), mobileTitle: true, render: ({ item }) => <div className="min-w-0 md:max-w-52"><code className="block break-words text-xs md:truncate" title={item.custom_id}>{item.custom_id}</code><p className="truncate text-xs text-muted-foreground" title={item.prompt_preview || undefined}>{item.prompt_preview || '—'}</p></div> },
        { label: text('batchImage.details.status'), render: ({ item, recovered }) => recovered ? <span className="text-xs text-muted-foreground">{text('batchImage.details.recovered')}</span> : <BatchStatus status={item.status} /> },
        { label: text('batchImage.details.result'), render: (row) => row.item.status === 'succeeded' && row.item.image_count > 0 && row.job.status !== 'output_deleted' && !row.job.output_deleted_at ? <Button variant="ghost" size="sm" onClick={() => setSelection({ row, index: 0 })}><Image />{text('batchImage.details.preview')}</Button> : row.item.error ? <p className="max-w-48 whitespace-normal break-words text-xs text-muted-foreground">{row.item.error.message || row.item.error.code}</p> : '—' },
      ]} />
      {pageCount > 1 && <div className="flex items-center justify-end gap-2 text-xs text-muted-foreground"><Button variant="outline" size="icon" className="size-8" disabled={currentPage === 0} aria-label={text('batchImage.details.previousPage')} onClick={() => { setPage(currentPage - 1); setSelection(null) }}><ChevronLeft /></Button>{count(currentPage + 1)} / {count(pageCount)}<Button variant="outline" size="icon" className="size-8" disabled={currentPage + 1 >= pageCount} aria-label={text('batchImage.details.nextPage')} onClick={() => { setPage(currentPage + 1); setSelection(null) }}><ChevronRight /></Button></div>}
      {selection && <div className="space-y-3 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><code className="break-all text-xs">{selection.row.item.custom_id} · {count(selection.index + 1)}/{count(selection.row.item.image_count)}</code><div className="flex gap-1"><Button size="icon" variant="ghost" aria-label={text('batchImage.details.previousImage')} disabled={!selection.index} onClick={() => setSelection({ ...selection, index: selection.index - 1 })}><ChevronLeft /></Button><Button size="icon" variant="ghost" aria-label={text('batchImage.details.nextImage')} disabled={selection.index + 1 >= selection.row.item.image_count} onClick={() => setSelection({ ...selection, index: selection.index + 1 })}><ChevronRight /></Button><Button size="sm" variant="outline" onClick={() => setSelection(null)}>{text('batchImage.details.closePreview')}</Button></div></div>
        <Preview key={JSON.stringify([selection.row.job.id, selection.row.item.custom_id, selection.index])} apiKey={apiKey.key} jobId={selection.row.job.id} item={selection.row.item} index={selection.index} onActivity={onActivity} />
      </div>}
    </>}
  </section>
}

function Preview({ apiKey, jobId, item, index, onActivity }: { apiKey: string; jobId: string; item: BatchImageItem; index: number; onActivity: () => void }) {
  const { text } = usePortalPreferences()
  const [result, setResult] = useState<{ blob: Blob; url?: string } | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    void batchImageAPI.image(apiKey, jobId, item.custom_id, index, controller.signal).then((blob) => {
      if (controller.signal.aborted) return
      if (imageMimeTypes.includes(blob.type)) url = URL.createObjectURL(blob)
      setResult({ blob, url })
      onActivity()
    }, (reason: unknown) => { if (!controller.signal.aborted) setError(reason) })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [apiKey, jobId, item.custom_id, index, attempt, onActivity])
  if (!result) return <PageState loading={!error} error={error} retry={() => { setError(null); setAttempt((value) => value + 1) }} />
  return <div className="space-y-2">{result.url ? <img src={result.url} alt={item.custom_id} className="mx-auto max-h-[52dvh] max-w-full rounded-md object-contain" /> : <p className="text-sm text-muted-foreground">{text('batchImage.details.thisImageTypeCannotBePreviewed')}</p>}
    <Button variant="outline" size="sm" onClick={() => saveBatchDownload(result.blob, `${item.custom_id}-${index + 1}.${item.file_extension?.replace(/^\./, '') || 'bin'}`)}><Download aria-hidden="true" />{text('batchImage.details.saveImage')}</Button>
  </div>
}
