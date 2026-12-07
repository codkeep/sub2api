import { GroupLabel } from '@/components/common/GroupLabel'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ImagePlus, Plus, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorMessage, usePortalPreferences } from '@/components/layout/portal'
import { batchImageAPI, imageMimeTypes, type BatchImageJob, type BatchImageSubmit } from '@/services/batch-image'
import { usePanelQuery } from '@/services/query-hooks'
import type { ApiKey } from '@/types'
import { count, Field, Select } from './shared'
import { BatchDialog } from './batch-image-ui'

type PromptRow = { rowId: number; customId: string; prompt: string; outputs: number; files: File[] }
export type BatchRetryDraft = { job: BatchImageJob; prompts: Array<{ customId: string; prompt: string }> }
const MiB = 1024 * 1024
const maxOutputs = 200
const mimeLabels = ['PNG', 'JPEG', 'WebP']

function fileAsReference(file: File): Promise<{ mime_type: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string' || !result.includes(',')) { reject(new Error('Unable to read the image')); return }
      resolve({ mime_type: file.type, data: result.slice(result.indexOf(',') + 1) })
    }
    reader.readAsDataURL(file)
  })
}

export default function BatchImageComposer({ keys, initialKey, retry, onClose, onCreated }: {
  keys: ApiKey[]; initialKey?: number; retry?: BatchRetryDraft; onClose: () => void; onCreated: (job: BatchImageJob, keyId: number) => void
}) {
  const { text } = usePortalPreferences()
  const [keyId, setKeyId] = useState(initialKey ?? keys[0]?.id)
  const key = keys.find((value) => value.id === keyId)
  const [task, setTask] = useState(() => retry ? `${retry.job.task_name || retry.job.id} ${text('batchImage.composer.retry')}`.slice(0, 255) : '')
  const [chosenModel, setChosenModel] = useState('')
  const [format, setFormat] = useState('image/png')
  const [rows, setRows] = useState<PromptRow[]>(() => retry
    ? retry.prompts.map((item, index) => ({ ...item, rowId: index + 1, outputs: 1, files: [] }))
    : [{ rowId: 1, customId: '', prompt: '', outputs: 1, files: [] }])
  const nextRow = useRef((retry?.prompts.length ?? 1) + 1)
  const [error, setError] = useState('')
  const [reviewedRetry, setReviewedRetry] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submission = useRef<AbortController | null>(null)
  const idempotency = useRef<string | undefined>(undefined)
  useEffect(() => () => submission.current?.abort(), [])
  const models = usePanelQuery('batch-image', ['models', key?.id ?? null, key?.updated_at ?? null],
    (signal) => key ? batchImageAPI.models(key.key, signal) : Promise.resolve({ data: [] }), { enabled: !!key && !retry })
  const modelIds = [...new Set((models.data?.data ?? []).map((item) => item.id).filter(Boolean))]
  const model = retry?.job.model ?? (modelIds.includes(chosenModel) ? chosenModel : modelIds[0] ?? '')
  const lowerModel = model.toLowerCase()
  const referenceLimit = lowerModel.includes('pro-image') ? 14 : lowerModel.includes('flash-image') ? 3 : 0
  const outputCount = rows.reduce((count, row) => count + row.outputs, 0)
  const bytes = rows.reduce((total, row) => total + row.files.reduce((value, file) => value + file.size, 0), 0)

  function dirty() { idempotency.current = undefined; setError(''); if (retry) setReviewedRetry(false) }
  function changeRow(id: number, patch: Partial<PromptRow>) {
    dirty(); setRows((current) => current.map((row) => row.rowId === id ? { ...row, ...patch } : row))
  }
  function selectFiles(row: PromptRow, files: File[]) {
    if (!files.length) return
    if (row.files.length + files.length > referenceLimit || bytes + files.reduce((sum, file) => sum + file.size, 0) > 128 * MiB
      || files.some((file) => !imageMimeTypes.includes(file.type) || !file.size || file.size > 10 * MiB)) {
      setError(text('batchImage.composer.thisModelAcceptsUpToPng', { limit: referenceLimit }))
      return
    }
    changeRow(row.rowId, { files: [...row.files, ...files] })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!key || !model || submission.current || (retry && !reviewedRetry)) return
    const explicit = rows.map((row) => row.customId.trim()).filter(Boolean)
    if (new Set(explicit).size !== explicit.length) { setError(text('batchImage.composer.itemIdsMustBeUnique')); return }
    if (rows.some((row) => !row.prompt.trim() || row.files.length > referenceLimit) || outputCount > maxOutputs) {
      setError(text('batchImage.composer.enterAPromptForEveryItem')); return
    }
    const controller = new AbortController()
    submission.current = controller
    setSubmitting(true); setError('')
    idempotency.current ??= `portal-batch-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`
    const idempotencyKey = idempotency.current
    try {
      const generated = new Set(explicit)
      const items: BatchImageSubmit['items'] = []
      for (const row of rows) {
        if (controller.signal.aborted) return
        let customId = row.customId.trim()
        if (!customId) {
          const base = `img_${String(row.rowId).padStart(3, '0')}`
          customId = base
          for (let i = 1; generated.has(customId); i++) customId = `${base}_${i}`
          generated.add(customId)
        }
        const references = []
        for (const file of row.files) {
          if (controller.signal.aborted) return
          references.push(await fileAsReference(file))
        }
        items.push({ custom_id: customId, prompt: row.prompt.trim(), output_count: row.outputs, ...(references.length ? { reference_images: references } : {}) })
      }
      if (controller.signal.aborted) return
      const job = await batchImageAPI.submit(key.key, {
        model, task_name: task.trim() || undefined, parent_batch_id: retry ? retry.job.parent_batch_id || retry.job.id : undefined,
        provider: retry?.job.provider || undefined, image_size: '1K', response_mime_type: format, items,
      }, idempotencyKey, controller.signal)
      if (!controller.signal.aborted) onCreated(job, key.id)
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason, text('batchImage.composer.submissionWasNotConfirmedRetryWithout')))
    } finally {
      submission.current = null
      if (!controller.signal.aborted) setSubmitting(false)
    }
  }

  return <BatchDialog title={retry ? text('batchImage.composer.retryFailedItems') : text('batchImage.composer.newImageJob')} description={text('batchImage.composer.submitMultiplePromptsAndPreviewOr')} busy={submitting} onClose={onClose}>
    <form onSubmit={(event) => void submit(event)} className="space-y-5">
      {retry && <p className="portal-callout rounded-lg px-4 py-3 text-sm">{text('batchImage.composer.aRetryIsASeparatelyBilled')}</p>}
      <fieldset disabled={submitting} className="grid gap-3 sm:grid-cols-2">
        <Field label={text('batchImage.composer.jobNameOptional')}><Input value={task} maxLength={255} onChange={(event) => { dirty(); setTask(event.target.value) }} /></Field>
        <Field label="API Key"><Select value={keyId ?? ''} renderOption={(value, label) => {
          const item = keys.find(({ id }) => String(id) === value)
          return item?.group?.name ? <>{item.name} · <GroupLabel group={item.group} variant="text">{item.group.name}</GroupLabel></> : label
        }} disabled={!!retry} onValueChange={(next) => { dirty(); setKeyId(Number(next)); setChosenModel('') }}>{keys.map((item) => <option key={item.id} value={item.id}>{item.name}{item.group?.name ? ` · ${item.group.name}` : ''}</option>)}</Select></Field>
        <Field label={text('batchImage.composer.model')}><Select value={model} disabled={!!retry || models.isPending || !modelIds.length} onValueChange={(next) => { dirty(); setChosenModel(next) }}>{retry ? <option value={model}>{model}</option> : modelIds.length ? modelIds.map((id) => <option key={id} value={id}>{id}</option>) : <option value="">{models.isFetching ? text('common.loading') : text('batchImage.composer.noAvailableModels')}</option>}</Select></Field>
        <Field label={text('batchImage.composer.outputFormat1k')}><Select value={format} onValueChange={(next) => { dirty(); setFormat(next) }}>{imageMimeTypes.map((mime, index) => <option value={mime} key={mime}>{mimeLabels[index]}</option>)}</Select></Field>
      </fieldset>
      {models.error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">{models.error.message}<Button variant="outline" size="sm" onClick={() => void models.refetch()}>{text('batchImage.composer.reloadModels')}</Button></div>}
      <fieldset disabled={submitting} className="space-y-3">
        <legend className="mb-2 font-semibold">{text('batchImage.composer.prompts')} <span className="ml-2 text-xs font-normal text-muted-foreground">{text('batchImage.composer.promptsImages', { count: count(rows.length), images: count(outputCount) })}</span></legend>
        {rows.map((row, index) => <div key={row.rowId} className="space-y-3 rounded-lg border bg-card p-3 sm:p-4">
          <div className="flex items-center justify-between gap-2"><span className="text-xs font-semibold text-muted-foreground">{String(index + 1).padStart(2, '0')}</span><Button variant="ghost" size="icon" className="size-7" aria-label={text('batchImage.composer.removePrompt', { index: index + 1 })} disabled={rows.length === 1} onClick={() => { dirty(); setRows((value) => value.filter((item) => item.rowId !== row.rowId)) }}><Trash2 aria-hidden="true" /></Button></div>
          <textarea aria-label={text('batchImage.composer.prompt', { index: index + 1 })} value={row.prompt} required maxLength={8000} rows={3} onChange={(event) => changeRow(row.rowId, { prompt: event.target.value })} className="block w-full resize-y rounded-md border border-input bg-background p-2.5 text-sm focus-visible:outline focus-visible:outline-2" placeholder={text('batchImage.composer.describeTheImageToGenerate')} />
          <div className="grid gap-2 sm:grid-cols-[1fr_8rem]">
            <Field label={text('batchImage.composer.itemIdOptional')}><Input value={row.customId} maxLength={255} onChange={(event) => changeRow(row.rowId, { customId: event.target.value })} /></Field>
            <Field label={text('batchImage.composer.imageCount')}><Select value={row.outputs} onValueChange={(next) => changeRow(row.rowId, { outputs: Number(next) })}>{[1, 2, 3, 4].map((value) => <option key={value} value={value}>{value}</option>)}</Select></Field>
          </div>
          <label className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"><ImagePlus className="size-4" aria-hidden="true" />{text('batchImage.composer.references', { count: count(row.files.length), limit: count(referenceLimit) })}<input aria-label={text('batchImage.composer.addReferenceImages')} className="max-w-full text-xs file:mr-2 file:rounded-full file:border-0 file:bg-secondary file:px-3 file:py-1 file:text-foreground" type="file" multiple accept={imageMimeTypes.join(',')} disabled={!referenceLimit || row.files.length >= referenceLimit} onChange={(event) => { selectFiles(row, Array.from(event.target.files ?? [])); event.target.value = '' }} /></label>
          {row.files.length > 0 && <ul className="flex flex-wrap gap-2">{row.files.map((file, fileIndex) => <li className="flex min-w-0 items-center gap-1 rounded-full bg-secondary pl-3 text-xs" key={`${file.name}-${fileIndex}`}><span className="max-w-44 truncate" title={file.name}>{file.name}</span><Button variant="ghost" size="sm" onClick={() => changeRow(row.rowId, { files: row.files.filter((_, i) => i !== fileIndex) })}>{text('batchImage.composer.remove')}</Button></li>)}</ul>}
        </div>)}
        <Button size="sm" variant="outline" disabled={outputCount >= maxOutputs} onClick={() => { dirty(); const rowId = nextRow.current++; setRows((value) => [...value, { rowId, customId: '', prompt: '', outputs: 1, files: [] }]) }}><Plus aria-hidden="true" />{text('batchImage.composer.addPrompt')}</Button>
      </fieldset>
      {retry && <label className="flex items-start gap-2 rounded-lg border p-3 text-sm"><input className="mt-1" type="checkbox" checked={reviewedRetry} disabled={submitting} onChange={(event) => setReviewedRetry(event.target.checked)} />{text('batchImage.composer.iHaveReviewedThePromptsReferences')}</label>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t pt-4"><Button type="submit" disabled={submitting || !key || !model || outputCount > maxOutputs || (!!retry && !reviewedRetry)}>{submitting ? text('batchImage.composer.submitting') : text('batchImage.composer.submitJob')}</Button></div>
    </form>
  </BatchDialog>
}
