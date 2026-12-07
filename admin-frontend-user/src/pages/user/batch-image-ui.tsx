import type { MessageKey } from '@/i18n'
import type { ReactNode } from 'react'
import { PortalDialog } from '@/components/common/PortalDialog'
import { usePortalPreferences } from '@/components/layout/portal'
import type { BatchImageJob } from '@/services/batch-image'
import { amount } from './shared'

const names: Record<string, MessageKey> = {
  queued: 'batchImage.status.queued', running: 'batchImage.status.running', indexing: 'batchImage.status.indexing',
  processing_results: 'batchImage.status.processingResults', settling: 'batchImage.status.settling', completed: 'batchImage.status.completed',
  failed: 'batchImage.status.failed', cancelled: 'batchImage.status.cancelled', output_deleted: 'batchImage.status.outputDeleted',
  pending: 'batchImage.status.pending', succeeded: 'batchImage.status.succeeded',
}
export function BatchStatus({ status }: { status: string }) {
  const { text } = usePortalPreferences()
  const label = Object.hasOwn(names, status) ? names[status] : undefined
  const tone = status === 'completed' || status === 'succeeded' ? 'complete' : status === 'failed' ? 'error' :
    ['running', 'indexing', 'processing_results', 'settling'].includes(status) ? 'working' : undefined
  return <span className="portal-batch-state" data-tone={tone}><span>{label ? text(label) : status}</span></span>
}
export function useBatchStatusText() {
  const { text } = usePortalPreferences()
  return (status: string) => Object.hasOwn(names, status) ? text(names[status]) : status
}
export function BatchCost({ job }: { job: BatchImageJob }) {
  const { text } = usePortalPreferences()
  return <span className="tabular-nums">{job.actual_cost != null
    ? amount(job.actual_cost, 6)
    : ['failed', 'cancelled'].includes(job.status) ? amount(0, 6) : `${text('batchImage.status.held')} ${amount(job.hold_amount, 6)}`}</span>
}
export function BatchDialog({ title, description, busy, onClose, children }: { title: string; description?: string; busy?: boolean; onClose: () => void; children: ReactNode }) {
  return <PortalDialog className="portal-batch-dialog" title={title} description={description} busy={busy} onClose={onClose}>{children}</PortalDialog>
}
