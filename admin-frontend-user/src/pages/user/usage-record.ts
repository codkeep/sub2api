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

// Match the legacy metric: divide by the entire request duration, not the time
// after the first token. It isn't a meaningful measure for image/live requests.
export function usageOutputRate(row: Pick<UsageLog, 'output_tokens' | 'duration_ms' | 'image_count' | 'image_output_tokens' | 'billing_mode' | 'request_type'>) {
  const { output_tokens: tokens, duration_ms: ms, request_type: request } = row
  if ((row.image_count ?? 0) > 0 || (row.image_output_tokens ?? 0) > 0 || row.billing_mode === 'image'
    || (request && !['sync', 'stream', 'ws_v2', 'cyber'].includes(request))
    || !Number.isFinite(tokens) || tokens <= 0 || ms == null || !Number.isFinite(ms) || ms <= 0) return undefined
  return (tokens / ms) * 1000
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
