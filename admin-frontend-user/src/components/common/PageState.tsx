import { currentTranslator, useTranslation } from '@/i18n/react'
import type { ReactNode } from 'react'
import { CircleAlert, Inbox } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'

export function errorText(error: unknown, text = currentTranslator()) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string' && error.message) return error.message
  return text('common.requestFailed')
}

export function PageState({ loading, error, empty, retry, title, description, action }: { loading?: boolean; error?: unknown; empty?: string; retry?: () => void; title?: string; description?: string; action?: ReactNode }) {
  const text = useTranslation()
  if (loading) return <div aria-label={text('common.loadingLabel')} aria-busy="true" className="space-y-3 rounded-xl bg-card p-5">
    <Skeleton className="h-5 w-1/4" /><Skeleton className="h-9" /><Skeleton className="h-9" />
  </div>
  const Icon = error ? CircleAlert : Inbox
  return <div role={error ? 'alert' : 'status'} className="flex min-h-32 flex-col items-center justify-center gap-3 rounded-xl bg-card p-5 text-center text-sm text-muted-foreground">
    <Icon className="size-5" aria-hidden="true" />
    <p>{title ?? (error ? errorText(error, text) : empty ?? text('common.noData'))}</p>
    {description && <p className="max-w-md">{description}</p>}
    {action}
    {error != null && retry && <Button size="sm" variant="outline" onClick={retry}>{text('common.retry')}</Button>}
  </div>
}
