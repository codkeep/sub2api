import { currentLocale, useTranslation } from '@/i18n/react'
import { formatLocale } from '@/i18n'
import type { ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatNumber } from '@/lib/number-format'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { PageState, errorText } from '@/components/common/PageState'

export const PAGE_SIZE = 20

export function amount(value?: number | null, maximumFractionDigits = 2) {
  return formatNumber(value, formatLocale(currentLocale()), { style: 'currency', currency: 'USD', maximumFractionDigits })
}

export function count(value?: number | null) {
  return formatNumber(value, formatLocale(currentLocale()))
}

export function dateTime(value?: string | null) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isFinite(date.valueOf()) ? date.toLocaleString(formatLocale(currentLocale())) : '—'
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-sm font-medium"><span>{label}</span>{children}</label>
}

export { SelectField as Select } from '@/components/ui/select'

export function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return <Card>
    <CardHeader className={actions ? 'flex-row flex-wrap items-center justify-between' : undefined}>
      <CardTitle as="h2">{title}</CardTitle>
      {actions}
    </CardHeader>
    <CardContent className="space-y-4">{children}</CardContent>
  </Card>
}

type QueryState<T> = { data?: T; isPending: boolean; isFetching: boolean; error: unknown; refetch: () => unknown }
export function QueryResult<T>({ query, children, empty }: { query: QueryState<T>; children: (value: T) => ReactNode; empty?: string }) {
  if (query.data === undefined) return <PageState loading={query.isPending} error={query.error} retry={() => void query.refetch()} empty={empty} />
  return <>{query.error != null && <p role="alert" className="text-sm text-destructive">{errorText(query.error)}</p>}{children(query.data)}</>
}

export function RefreshButton({ query }: { query: Pick<QueryState<unknown>, 'isFetching' | 'refetch'> }) {
  const text = useTranslation()
  return <Button variant="outline" onClick={() => void query.refetch()} disabled={query.isFetching}><RefreshCw className={cn(query.isFetching && 'motion-safe:animate-spin')} />{text('common.refresh')}</Button>
}

export { Table, type Column } from '@/components/common/PortalTable'

export function safeHttpUrl(value?: string | null): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value, window.location.origin)
    if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) return undefined
    return url.href
  } catch { return undefined }
}
