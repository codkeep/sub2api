import { usePortalPreferences } from '@/components/layout/portal'
import { Badge } from '@/components/ui/badge'
import { formatLocale, type MessageKey, type Translate } from '@/i18n'
import { formatFixed, formatNumber, formatPercent } from '@/lib/number-format'
import { cn } from '@/lib/utils'
import type { MonitorQuotaSnapshot } from '@/types'

const windows: Readonly<Record<string, MessageKey>> = {
  '5h': 'monitor.probe.quota.window.5h',
  '7d': 'monitor.probe.quota.window.7d',
  '7d-sonnet': 'monitor.probe.quota.window.7dSonnet',
  '7d-fable': 'monitor.probe.quota.window.7dFable',
  weekly: 'monitor.probe.quota.window.weekly',
  daily: 'monitor.probe.quota.window.daily',
  '30d': 'monitor.probe.quota.window.30d',
  total: 'monitor.probe.quota.window.total',
}
const labels: Readonly<Record<string, MessageKey>> = {
  requests: 'monitor.probe.quota.label.requests', tokens: 'monitor.probe.quota.label.tokens', shared: 'monitor.probe.quota.label.shared',
  pro: 'monitor.probe.quota.label.pro', flash: 'monitor.probe.quota.label.flash',
}
const windowTones = [
  'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300',
  'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
  'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300',
  'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
] as const

function resetTime(resetAt: string, used: number, now: number, text: Translate, locale: string) {
  const distance = Date.parse(resetAt) - now
  if (!Number.isFinite(distance)) return '-'
  if (distance <= 0) return text(used > 0 ? 'monitor.probe.quota.resetPending' : 'monitor.probe.quota.resetNow')
  const minutes = Math.floor(distance / 60_000)
  const hours = Math.floor(minutes / 60)
  if (hours >= 24) return `${formatNumber(Math.floor(hours / 24), locale)}d ${hours % 24}h`
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`
}

export function MonitorProbeQuota({ snapshot, now }: { snapshot: MonitorQuotaSnapshot; now: number }) {
  const { locale, text } = usePortalPreferences()
  const numberLocale = formatLocale(locale)
  const balances = snapshot.balances?.length ? snapshot.balances : snapshot.balance == null ? [] : [{ currency: snapshot.currency || '?', balance: snapshot.balance }]
  const error = snapshot.error || text('monitor.probe.quota.unavailable')
  return <span className="mt-2 block space-y-1 text-[10px]">
    {snapshot.plan_level && <span className="block"><Badge variant="secondary" className="rounded border-0 px-1.5 text-[10px] leading-[15px]">{snapshot.plan_level}</Badge></span>}
    {snapshot.success ? <>
      {snapshot.tiers?.map((tier, index) => {
        const windowLabel = Object.hasOwn(windows, tier.window) ? text(windows[tier.window]) : tier.window
        const label = !tier.label ? windowLabel : `${Object.hasOwn(labels, tier.label) ? text(labels[tier.label]) : tier.label}/${windowLabel}`
        const used = tier.used_percent
        const severe = used >= 90
        const warning = used >= 75
        const percent = Math.round(used)
        return <span key={`${tier.window}/${tier.label ?? ''}/${index}`} className="flex items-center gap-1" title={label}>
          <span className={cn('max-w-[72px] shrink-0 truncate rounded px-1 font-medium', windowTones[index % windowTones.length])}>{label}</span>
          <span aria-hidden="true" className="h-1.5 w-8 shrink-0 overflow-hidden rounded-full bg-border">
            <span className={cn('block h-full transition-[width] duration-300 motion-reduce:transition-none', severe ? 'bg-[var(--probe-failure-fill)]' : warning ? 'bg-[var(--probe-warning-fill)]' : 'bg-[var(--probe-normal-fill)]')} style={{ width: `${Math.min(100, Math.max(0, used))}%` }} />
          </span>
          <span className={cn('w-8 shrink-0 text-right font-medium tabular-nums', severe ? 'text-[color:var(--probe-failure-ink)]' : warning ? 'text-[color:var(--probe-warning-ink)]' : 'text-muted-foreground')}>
            {percent > 999 ? '>999%' : formatPercent(percent, numberLocale, 0)}
          </span>
          {tier.reset_at && <span className="text-muted-foreground">{resetTime(tier.reset_at, used, now, text, numberLocale)}</span>}
        </span>
      })}
      {balances.length > 0 && <span className="flex flex-wrap gap-x-2 gap-y-0.5">
        {balances.map((entry) => <span key={entry.currency} className={cn('font-medium', entry.balance <= 0 ? 'text-[color:var(--probe-failure-ink)]' : 'text-muted-foreground')}>{Number.isFinite(entry.balance) ? `${formatFixed(entry.balance, 2, numberLocale)} ${entry.currency}` : '—'}</span>)}
      </span>}
    </> : <span className="block truncate text-[color:var(--probe-failure-ink)]" title={snapshot.error}>{error.length > 48 ? `${error.slice(0, 48)}…` : error}</span>}
  </span>
}
