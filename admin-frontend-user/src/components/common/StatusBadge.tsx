import type { MessageKey } from '@/i18n'
import { useTranslation } from '@/i18n/react'
import { Badge } from '@/components/ui/badge'

const labels: Record<string, MessageKey> = {
  active: 'status.active', inactive: 'status.inactive', disabled: 'status.disabled', pending: 'status.pending', processing: 'status.processing',
  paid: 'status.paid', completed: 'status.completed', failed: 'status.failed', cancelled: 'status.cancelled', canceled: 'status.cancelled', expired: 'status.expired',
  rejected: 'status.rejected', available: 'status.available', unavailable: 'status.unavailable', healthy: 'status.healthy', degraded: 'status.degraded', used: 'status.used',
  refund_requested: 'status.refundRequested', refunding: 'status.refunding', refunded: 'status.refunded', partially_refunded: 'status.partiallyRefunded',
}

export function StatusBadge({ status, label }: { status?: string | number | null; label?: string }) {
  const text = useTranslation()
  const key = String(status ?? '').toLowerCase()
  const messageKey = Object.hasOwn(labels, key) ? labels[key] : undefined
  const tone = ['failed', 'rejected', 'unavailable'].includes(key) ? 'destructive' : 'secondary'
  return <Badge variant={tone}>{label ?? (messageKey ? text(messageKey) : key ? status : '—')}</Badge>
}
