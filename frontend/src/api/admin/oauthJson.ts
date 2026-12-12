import { apiClient } from '@/api/client'

export interface OAuthJSONGenerateRequest {
  input: string
  proxy_id?: number
}

export interface OAuthJSONGenerateResult {
  blob: Blob
  filename: string
  contentType: string
  total?: number
  succeeded?: number
  failed?: number
}

function parseCount(value: unknown): number | undefined {
  const normalized = Array.isArray(value) ? value[0] : value
  if (typeof normalized !== 'string' && typeof normalized !== 'number') return undefined
  const count = Number(normalized)
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined
}

function fallbackFilename(contentType: string): string {
  const extension = contentType.toLowerCase().includes('application/json') ? 'json' : 'zip'
  const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
  return `oauth-json-${timestamp}.${extension}`
}

function filenameFromDisposition(disposition: unknown): string | undefined {
  if (typeof disposition !== 'string') return undefined

  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i)
  const quotedMatch = disposition.match(/filename="([^"]+)"/i)
  const plainMatch = disposition.match(/filename=([^;]+)/i)
  const encoded = utf8Match?.[1] ?? quotedMatch?.[1] ?? plainMatch?.[1]
  if (!encoded) return undefined

  let decoded = encoded.trim()
  try {
    decoded = decodeURIComponent(decoded)
  } catch {
    // Keep the server-provided ASCII fallback when percent decoding fails.
  }

  const basename = decoded
    .split(/[\\/]/)
    .pop()
    ?.split('')
    .filter((character) => {
      const code = character.charCodeAt(0)
      return code > 31 && code !== 127
    })
    .join('')
    .trim()
  return basename || undefined
}

async function blobText(blob: Blob): Promise<string> {
  if (typeof blob.text === 'function') return blob.text()
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.readAsText(blob)
  })
}

async function normalizeBlobError(error: unknown): Promise<never> {
  const response = (error as { response?: { status?: number; data?: unknown; headers?: Record<string, unknown> } } | null)?.response
  const data = response?.data as { type?: unknown; text?: unknown; arrayBuffer?: unknown } | undefined
  const isBlobLike = !!data && typeof data === 'object' && (typeof data.text === 'function' || typeof data.arrayBuffer === 'function')
  if (isBlobLike) {
    const blob = data as Blob
    const contentType = String(response?.headers?.['content-type'] || blob.type || '')
    if (contentType.toLowerCase().includes('json')) {
      let payload: Record<string, unknown> | null = null
      try {
        payload = JSON.parse(await blobText(blob)) as Record<string, unknown>
      } catch {
        payload = null
      }
      if (payload) {
        throw {
          status: response?.status,
          code: payload.code,
          reason: payload.reason,
          message: payload.message || payload.detail || (error instanceof Error ? error.message : 'Request failed'),
          metadata: payload.metadata
        }
      }
    }
  }
  if (error && typeof error === 'object') {
    const structured = error as Record<string, unknown>
    const marker = typeof structured.code === 'string' ? structured.code : structured.reason
    if (typeof marker === 'string') {
      throw Object.assign(new Error(typeof structured.message === 'string' ? structured.message : marker), structured)
    }
  }
  throw error
}

export async function generateBatch(request: OAuthJSONGenerateRequest): Promise<OAuthJSONGenerateResult> {
  const payload: OAuthJSONGenerateRequest = { input: request.input }
  if (request.proxy_id !== undefined) payload.proxy_id = request.proxy_id

  try {
    const response = await apiClient.post<Blob>('/admin/openai/oauth-json', payload, {
      responseType: 'blob',
      timeout: 0
    })
    const contentType = String(response.headers['content-type'] || response.data.type || 'application/zip')

    return {
      blob: response.data,
      filename: filenameFromDisposition(response.headers['content-disposition']) || fallbackFilename(contentType),
      contentType,
      total: parseCount(response.headers['x-oauth-json-total']),
      succeeded: parseCount(response.headers['x-oauth-json-succeeded']),
      failed: parseCount(response.headers['x-oauth-json-failed'])
    }
  } catch (error) {
    await normalizeBlobError(error)
  }
  throw new Error('Unreachable OAuth JSON error state')
}

export interface OAuthJSONAccountResult {
  filename: string
  data: Record<string, unknown>
}

export interface OAuthJSONRowResult {
  successes: OAuthJSONAccountResult[]
  failures: { code: string; message: string }[]
}

// The console runs one row at a time so the result can be used as soon as it
// arrives. Keep the attachment response available for existing API consumers.
export async function generateRow(request: OAuthJSONGenerateRequest, signal: AbortSignal): Promise<OAuthJSONRowResult> {
  const { data } = await apiClient.post<OAuthJSONRowResult>('/admin/openai/oauth-json', {
    ...request,
    result_format: 'json'
  }, { timeout: 0, signal })
  if (!Array.isArray(data?.successes) || !Array.isArray(data?.failures)) {
    throw new Error('Invalid OAuth JSON result')
  }
  return data
}

export const oauthJsonAPI = {
  generateBatch,
  generateRow
}

export default oauthJsonAPI
