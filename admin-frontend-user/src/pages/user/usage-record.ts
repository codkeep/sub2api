import type { UsageLog } from '@/types'

type ImageBilling = Pick<UsageLog, 'billing_mode' | 'image_count'>

// Legacy records may not have a mode. Don't override an explicit mode.
export function billingMode(row: ImageBilling) {
  return row.billing_mode || (isImageUsage(row) ? 'image' : 'token')
}

export function isImageUsage(row: ImageBilling) {
  return (row.image_count ?? 0) > 0 && row.billing_mode !== 'token' && row.billing_mode !== 'video'
}

export function usageKeyName(row: UsageLog) {
  return row.api_key?.name || (row.api_key_id > 0 ? `#${row.api_key_id}` : '—')
}

export function usageGroupName(row: UsageLog) {
  return row.group?.name || (row.group_id != null ? `#${row.group_id}` : '—')
}

export function formatReasoningEffort(effort?: string | null) {
  const raw = effort?.trim() ?? ''
  switch (raw.toLowerCase().replace(/[-_\s]/g, '')) {
    case '': case 'none': case 'minimal': return '—'
    case 'low': return 'Low'
    case 'medium': return 'Medium'
    case 'high': return 'High'
    case 'xhigh': case 'extrahigh': return 'XHigh'
    case 'max': return 'Max'
    default: return raw.charAt(0).toUpperCase() + raw.slice(1)
  }
}

export function usageServiceTier(value?: string | null) {
  const tier = value?.trim().toLowerCase()
  if (!tier || tier === 'default') return 'standard'
  if (tier === 'fast') return 'priority'
  return tier
}

// Text tokens and image tokens add up to the API's input/output totals.
export function textTokenCount(total: number, image?: number | null) {
  return Math.max(0, total - (image ?? 0))
}

export function usageTokenCounts(row: Pick<UsageLog, 'input_tokens' | 'output_tokens' | 'image_input_tokens' | 'image_output_tokens'>) {
  const imageInput = row.image_input_tokens ?? 0
  const imageOutput = row.image_output_tokens ?? 0
  return {
    textInput: textTokenCount(row.input_tokens, imageInput),
    textOutput: textTokenCount(row.output_tokens, imageOutput),
    imageInput,
    imageOutput,
  }
}

export function usageCostBreakdown(row: UsageLog) {
  const { textInput, textOutput, imageInput, imageOutput } = usageTokenCounts(row)
  const tokenBilled = billingMode(row) === 'token'
  const parts = [
    ['textInput', row.input_cost, textInput],
    ['imageInput', row.image_input_cost, imageInput],
    ['textOutput', row.output_cost, textOutput],
    ['imageOutput', row.image_output_cost, imageOutput],
    ['cacheRead', row.cache_read_cost, row.cache_read_tokens],
    ['cacheCreation', row.cache_creation_cost, row.cache_creation_tokens],
  ] as const
  // Costs are the API's standard amounts before the multiplier. Text prices
  // exclude image tokens when the API itemizes image usage separately.
  return parts.flatMap(([kind, cost, quantity]) => {
    if (cost == null || !Number.isFinite(cost) || (cost === 0 && (!tokenBilled || quantity <= 0))) return []
    return [{ kind, cost, pricePerMillion: tokenBilled ? usageUnitPrice(cost, quantity, 1_000_000) : undefined }]
  })
}

// Match the legacy usage table's first-token and total-duration thresholds.
const latencyThresholds = {
  firstToken: [10_000, 30_000, 60_000],
  duration: [60_000, 180_000, 300_000],
} as const

export type UsageLatencyMetric = keyof typeof latencyThresholds

export function usageLatencySeverity(ms: number | null | undefined, metric: UsageLatencyMetric) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return undefined
  const [warn, slow, critical] = latencyThresholds[metric]
  if (ms >= critical) return 'critical'
  if (ms >= slow) return 'slow'
  return ms >= warn ? 'warn' : 'good'
}

// Match the admin usage log: use only the elapsed time after the first token.
export function usageOutputRate(row: Pick<UsageLog, 'output_tokens' | 'duration_ms' | 'first_token_ms' | 'image_count' | 'image_output_tokens' | 'billing_mode' | 'request_type'>) {
  const { output_tokens: tokens, duration_ms: durationMs, first_token_ms: firstTokenMs, request_type: request } = row
  if ((row.image_count ?? 0) > 0 || (row.image_output_tokens ?? 0) > 0 || row.billing_mode === 'image'
    || (request && !['sync', 'stream', 'ws_v2', 'cyber'].includes(request))
    || !Number.isFinite(tokens) || tokens <= 0
    || firstTokenMs == null || !Number.isFinite(firstTokenMs) || firstTokenMs < 0
    || durationMs == null || !Number.isFinite(durationMs) || durationMs <= firstTokenMs) return undefined
  return tokens * 1000 / (durationMs - firstTokenMs)
}

export function usageUnitPrice(cost: number | null | undefined, quantity: number | null | undefined, units = 1) {
  if (cost == null || !Number.isFinite(cost) || quantity == null || !Number.isFinite(quantity) || quantity <= 0) return undefined
  const price = (cost / quantity) * units
  return Number.isFinite(price) ? price : undefined
}

export function cacheCreationBuckets(row: Pick<UsageLog, 'cache_creation_5m_tokens' | 'cache_creation_30m_tokens' | 'cache_creation_1h_tokens' | 'cache_creation_12h_tokens'>) {
  return ([['5m', row.cache_creation_5m_tokens], ['30m', row.cache_creation_30m_tokens], ['1h', row.cache_creation_1h_tokens], ['12h', row.cache_creation_12h_tokens]] as const)
    .filter(([, tokens]) => tokens != null && Number.isFinite(tokens) && tokens > 0)
}

export function imageSizeBreakdown(row: Pick<UsageLog, 'image_size_breakdown'>) {
  const sizes = row.image_size_breakdown ?? {}
  return ['1K', '2K', '4K'].flatMap((tier) => Number.isFinite(sizes[tier]) && sizes[tier] > 0 ? [[tier, sizes[tier]] as const] : [])
}
