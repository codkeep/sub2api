import { SelectField as Select } from '@/components/ui/select'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { formatLocale } from '@/i18n'
import { formatNumber } from '@/lib/number-format'

export function Pagination({ page, pages, total, busy, onChange, pageSize, sizeOptions, label, variant = 'numbered' }: {
  page: number; pages: number; total: number; busy?: boolean; onChange: (page: number) => void
  pageSize?: number; sizeOptions?: { value: number; options: number[]; onChange: (size: number) => void }; label?: string; variant?: 'numbered' | 'simple' | 'split'
}) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const display = (value: number) => formatNumber(value, numberLocale)
  const simple = variant === 'simple'
  const split = variant === 'split'
  if (pages <= 1 && !sizeOptions && !simple && !split) return null
  const last = Math.max(1, pages)
  const current = Math.min(last, Math.max(1, page))
  const previous = text('pagination.previousPage')
  const next = text('pagination.nextPage')
  const aroundCurrent = split ? [current - 2, current - 1, current, current + 1, current + 2] : [current - 1, current, current + 1]
  const targets = split && last <= 7 ? Array.from({ length: last }, (_, index) => index + 1) : [...new Set([1, ...aroundCurrent, last])].filter((target) => target >= 1 && target <= last).sort((a, b) => a - b)
  const from = total && pageSize ? Math.min(total, (current - 1) * pageSize + 1) : 0
  const to = pageSize ? Math.min(total, current * pageSize) : total
  return <nav aria-label={label ?? text('pagination.pagination')} className="portal-pagination">
    <div className={`${split ? 'hidden sm:flex' : 'flex'} flex-wrap items-center gap-x-4 gap-y-2`}>
      <p aria-live="polite">{!simple && from > 0 ? text('pagination.showingOf', { from: display(from), to: display(to), total: display(total) }) : text('pagination.entries', { total: display(total) })}</p>
      {sizeOptions && <label className="flex items-center gap-2 whitespace-nowrap">
        {text('pagination.rowsPerPage')}
        <Select className="h-8 w-auto min-w-16 rounded-md border bg-background px-2 text-foreground" disabled={simple && busy} value={sizeOptions.value} onValueChange={(next) => sizeOptions.onChange(Number(next))}>{sizeOptions.options.map((size) => <option key={size} value={size}>{display(size)}</option>)}</Select>
      </label>}
    </div>
    {split && <div className="flex w-full items-center justify-between gap-2 sm:hidden">
      <Button type="button" size="sm" variant="outline" disabled={busy || current <= 1} onClick={() => onChange(current - 1)}>{previous}</Button>
      <span aria-live="polite">{text('pagination.pageOf', { page: display(current), total: display(last) })}</span>
      <Button type="button" size="sm" variant="outline" disabled={busy || current >= last} onClick={() => onChange(current + 1)}>{next}</Button>
    </div>}
    {simple ? <div className="ml-auto flex items-center gap-2">
      <Button type="button" size="sm" variant="outline" disabled={busy || current <= 1} onClick={() => onChange(current - 1)}>{previous}</Button>
      <Button type="button" size="sm" variant="outline" disabled={busy || current >= last} onClick={() => onChange(current + 1)}>{next}</Button>
    </div> : (split || last > 1) && <div className={`ml-auto ${split ? 'hidden sm:flex' : 'flex'} items-center gap-1`}>
      <Button type="button" size="icon" variant="outline" className="size-8" aria-label={previous} title={previous} disabled={busy || current <= 1} onClick={() => onChange(current - 1)}><ChevronLeft aria-hidden="true" /></Button>
      {!split && <span className="min-w-12 px-1 text-center sm:hidden" aria-live="polite">{display(current)} / {display(last)}</span>}
      <ol className="hidden items-center gap-1 sm:flex">{targets.map((target, index) => <li key={target} className="flex items-center gap-1">
        {index > 0 && target - targets[index - 1] > 1 && <span className="px-1" aria-hidden="true">…</span>}
        <Button type="button" size="sm" variant={target === current ? 'secondary' : 'ghost'} className="h-8 min-w-8 px-2 text-xs tabular-nums" disabled={busy} aria-current={target === current ? 'page' : undefined} aria-label={text('pagination.page', { page: display(target) })} onClick={() => { if (target !== current) onChange(target) }}>{display(target)}</Button>
      </li>)}</ol>
      <Button type="button" size="icon" variant="outline" className="size-8" aria-label={next} title={next} disabled={busy || current >= last} onClick={() => onChange(current + 1)}><ChevronRight aria-hidden="true" /></Button>
    </div>}
  </nav>
}
