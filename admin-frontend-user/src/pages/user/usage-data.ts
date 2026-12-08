import { api, type UsageFilters } from '@/services/api'
import type { ApiError, UsageLog } from '@/types'
import { billingMode } from './usage-record'

import type { MessageKey, Translate } from '@/i18n'
export type { Translate } from '@/i18n'
export type Sort = { sort_by: string; sort_order: 'asc' | 'desc' }
export const latestFirst: Sort = { sort_by: 'created_at', sort_order: 'desc' }

export const requestKinds = [
  ['unknown', 'usage.data.requestKinds.unknown'], ['sync', 'usage.data.requestKinds.sync'], ['stream', 'usage.data.requestKinds.stream'],
  ['ws_v2', 'usage.data.requestKinds.wsV2'], ['cyber', 'usage.data.requestKinds.cyber'], ['live', 'usage.data.requestKinds.live'],
] as const
export const billingModes = [
  ['token', 'usage.data.billingModes.token'], ['per_request', 'usage.data.billingModes.perRequest'], ['image', 'usage.data.billingModes.image'], ['video', 'usage.data.billingModes.video'],
] as const
export const errorCategories = [
  ['auth', 'usage.data.errorCategories.auth'], ['rate_limit', 'usage.data.errorCategories.rateLimit'], ['quota', 'usage.data.errorCategories.quota'],
  ['invalid_request', 'usage.data.errorCategories.invalidRequest'], ['service_unavailable', 'usage.data.errorCategories.serviceUnavailable'],
  ['upstream', 'usage.data.errorCategories.upstream'], ['internal', 'usage.data.errorCategories.internal'], ['cyber', 'usage.data.errorCategories.cyber'],
] as const

export function labelFor(options: readonly (readonly [string, MessageKey])[], value: string | null | undefined, text: Translate) {
  const option = options.find(([id]) => id === value)
  return option ? text(option[1]) : value || '—'
}

type UsageRequest = { request_type?: number | string | null; stream?: boolean; openai_ws_mode?: boolean }

export function usageRequestKind(row: UsageRequest) {
  const legacy = row.openai_ws_mode ? 'ws_v2' : row.stream ? 'stream' : row.stream === false ? 'sync' : 'unknown'
  const kind = typeof row.request_type === 'number' ? requestKinds[row.request_type]?.[0] : row.request_type
  return kind ?? legacy
}

export function requestLabel(row: UsageRequest, text: Translate) {
  return labelFor(requestKinds, usageRequestKind(row), text)
}

export function billingSource(row: UsageLog, text: Translate) {
  return row.billing_type === 1 ? text('usage.tables.subscription') : row.billing_type === 0 ? text('usage.tables.balance') : '—'
}

export function logTokens(row: UsageLog) {
  return row.input_tokens + row.output_tokens + row.cache_read_tokens + row.cache_creation_tokens
}

export async function usageKeyOptions(signal: AbortSignal) {
  const options: Array<{ id: number; name: string }> = []
  let pages = 1
  for (let page = 1; page <= pages; page++) {
    const result = await api.keys({ page, page_size: 100 }, signal)
    if (page === 1) pages = result.pages
    for (const { id, name } of result.items) options.push({ id, name })
    if (!result.items.length) break
  }
  return options
}

function quoteCsv(value: string | number | null | undefined) {
  const raw = String(value ?? '')
  const text = typeof value === 'string' && /^(?:\s*[=+\-@]|[\t\r\n])/.test(raw) ? `'${raw}` : raw
  return `"${text.replaceAll('"', '""')}"`
}

const csvHeader = [
  'Time', 'API Key Name', 'Model', 'Reasoning Effort', 'Inbound Endpoint', 'IP Address', 'Type', 'Billing Mode',
  'Input Tokens', 'Output Tokens', 'Cache Read Tokens', 'Cache Creation Tokens', 'Rate Multiplier', 'Billed Cost', 'Original Cost',
  'First Token (ms)', 'Duration (ms)', 'Group', 'Billing Type', 'Response Model', 'Native Compaction V2',
]

function wait(ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => { signal.removeEventListener('abort', cancel); resolve() }, ms)
    function cancel() { window.clearTimeout(timer); reject(signal.reason) }
    signal.addEventListener('abort', cancel, { once: true })
  })
}

export async function exportUsage(filters: UsageFilters, signal: AbortSignal, onWait: (seconds: number) => void, text: Translate) {
  const lines: BlobPart[] = ['\uFEFF', csvHeader.map(quoteCsv).join(','), '\r\n']
  const pageSize = 1000
  let pages = 1
  let rows = 0
  for (let page = 1; page <= pages; page++) {
    const result = await (async () => {
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted()
        try { return await api.usage({ ...filters, page, page_size: pageSize }, signal) }
        catch (error) {
          const response = error as Partial<ApiError> | null
          if (signal.aborted || response?.status !== 429 || attempt >= 3) throw error
          const retryAfter = response.retry_after_seconds ?? 60
          // A longer Retry-After is not shortened: surface the rate limit rather than retrying early.
          if (!Number.isFinite(retryAfter) || retryAfter > 60) throw error
          const seconds = Math.max(1, Math.ceil(retryAfter))
          onWait(seconds)
          await wait(seconds * 1000, signal)
        }
      }
    })()
    if (page === 1) pages = result.pages
    if (!result.items.length) break
    rows += result.items.length
    lines.push(result.items.map((row) => [
      row.created_at, row.api_key?.name, row.model, row.reasoning_effort, row.inbound_endpoint, row.ip_address,
      requestLabel(row, text), labelFor(billingModes, billingMode(row), text), row.input_tokens, row.output_tokens,
      row.cache_read_tokens, row.cache_creation_tokens, row.rate_multiplier, row.actual_cost?.toFixed(8), row.total_cost?.toFixed(8),
      row.first_token_ms, row.duration_ms, row.group?.name ?? row.group_id, row.billing_type, row.response_model,
      row.native_compaction_v2 == null ? undefined : String(row.native_compaction_v2),
    ].map(quoteCsv).join(',')).join('\r\n'), '\r\n')
  }
  signal.throwIfAborted()
  if (!rows) return false
  const href = URL.createObjectURL(new Blob(lines, { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = `usage_${filters.start_date}_to_${filters.end_date}.csv`
  try {
    document.body.append(anchor)
    anchor.click()
  } finally {
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(href), 1000)
  }
  return true
}
