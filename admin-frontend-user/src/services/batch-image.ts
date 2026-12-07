import { buildGatewayUrl } from './request'

export interface BatchImageJob {
  id: string
  task_name: string
  parent_batch_id?: string | null
  status: string
  model: string
  provider: string
  item_count: number
  success_count: number
  fail_count: number
  estimated_cost: number
  hold_amount: number
  actual_cost: number | null
  created_at: number
  submitted_at: number | null
  settled_at: number | null
  downloaded_at?: number | null
  output_deleted_at?: number | null
}

export interface BatchImageItem {
  custom_id: string
  status: string
  prompt_preview?: string | null
  mime_type?: string | null
  file_extension?: string | null
  image_count: number
  error?: { code: string; message: string; source?: string } | null
}

export interface BatchImageSubmit {
  model: string
  task_name?: string
  parent_batch_id?: string
  provider?: string
  image_size: '1K'
  response_mime_type: string
  items: Array<{ custom_id: string; prompt: string; output_count: number; reference_images?: Array<{ mime_type: string; data: string }> }>
}

export interface BatchImageFilters {
  status?: string
  task_name?: string
  downloaded?: string
  from?: string
  to?: string
}

type BatchList<T> = { data: T[]; has_more: boolean }
export const batchTerminal = new Set(['completed', 'failed', 'cancelled', 'output_deleted'])
export const batchStatuses = ['queued', 'running', 'processing_results', 'settling', 'completed', 'failed', 'cancelled', 'output_deleted'] as const
export const imageMimeTypes = ['image/png', 'image/jpeg', 'image/webp']

async function batchFetch(key: string, path: string, signal?: AbortSignal, init?: RequestInit, timeout = 30_000) {
  const headers = new Headers(init?.headers)
  headers.set('Authorization', `Bearer ${key}`)
  const response = await fetch(buildGatewayUrl(`/v1/images/batches${path}`), {
    ...init, headers, credentials: 'omit', redirect: 'error', cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    const message = payload?.error?.message || payload?.message || response.statusText || `HTTP ${response.status}`
    const requestId = response.headers.get('X-Request-Id')
    throw new Error(`${message}${requestId ? ` · ${requestId}` : ''}`)
  }
  return response
}

function paging(limit: number, cursor: number) { return new URLSearchParams({ limit: String(limit), cursor: String(cursor) }) }
function jobPath(id: string) { return `/${encodeURIComponent(id)}` }

export const batchImageAPI = {
  async list(key: string, filters: BatchImageFilters, limit: number, cursor: number, signal?: AbortSignal): Promise<BatchList<BatchImageJob>> {
    const params = paging(limit, cursor)
    for (const [name, value] of Object.entries(filters)) if (value) params.set(name, value)
    return (await batchFetch(key, `?${params}`, signal)).json()
  },
  async models(key: string, signal?: AbortSignal): Promise<{ data: Array<{ id: string; provider: string }> }> {
    return (await batchFetch(key, '/models', signal)).json()
  },
  async get(key: string, id: string, signal?: AbortSignal): Promise<BatchImageJob> {
    return (await batchFetch(key, jobPath(id), signal)).json()
  },
  async items(key: string, id: string, status: string, limit: number, cursor: number, signal?: AbortSignal): Promise<BatchList<BatchImageItem>> {
    const params = paging(limit, cursor)
    if (status) params.set('status', status)
    return (await batchFetch(key, `${jobPath(id)}/items?${params}`, signal)).json()
  },
  async submit(key: string, body: BatchImageSubmit, idempotencyKey: string, signal?: AbortSignal): Promise<BatchImageJob> {
    return (await batchFetch(key, '', signal, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(body) }, 180_000)).json()
  },
  async cancel(key: string, id: string, signal?: AbortSignal): Promise<BatchImageJob> {
    return (await batchFetch(key, `${jobPath(id)}/cancel`, signal, { method: 'POST' })).json()
  },
  async remove(key: string, id: string, outputsOnly: boolean, signal?: AbortSignal): Promise<void> {
    await batchFetch(key, `${jobPath(id)}${outputsOnly ? '/outputs' : ''}`, signal, { method: 'DELETE' })
  },
  async zip(key: string, id: string, signal?: AbortSignal): Promise<Blob> {
    return (await batchFetch(key, `${jobPath(id)}/download`, signal, undefined, 180_000)).blob()
  },
  async image(key: string, id: string, customId: string, index: number, signal?: AbortSignal): Promise<Blob> {
    return (await batchFetch(key, `${jobPath(id)}/items/${encodeURIComponent(customId)}/content?image_index=${index}`, signal, undefined, 60_000)).blob()
  },
}

export function saveBatchDownload(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = href
  // The C0 range is intentional: Windows rejects control characters in filenames.
  // eslint-disable-next-line no-control-regex
  link.download = filename.replace(/[\\/<>:"|?*\x00-\x1f]/g, '_')
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(href), 1_000)
}
