import { useEffect, useId, useRef, useState } from 'react'
import { CalendarDays, Clock, DollarSign, TimerReset, type LucideIcon } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { formatLocale, getTranslator, type Locale, type MessageKey, type Translate } from '@/i18n'
import type { PublicSettings } from '@/types'
import { dateTime } from './shared'
import { quotaAmountPair } from '@/lib/subscription-units'

type Quota = { limit: number; used: number; remaining: number }
type Period = 'daily' | 'weekly' | 'monthly'
type Subscription = Partial<Record<`${Period}_${'limit' | 'usage'}_usd`, number | null>> & {
  pricing_unit?: string
  subscription_usage_display?: string
}

export type KeyUsageQuotaData = {
  mode?: string
  quota?: Quota
  rate_limits?: Array<Quota & { window: string; reset_at?: string }>
  subscription?: Subscription
  balance?: number
}

type RingItem = { id: string; title: string; icon: LucideIcon; amount: string; percent?: number; resetAt?: string }
const gradients = [
  { from: '#14b8a6', to: '#5eead4', ink: 'var(--chart-teal)' },
  { from: '#6366f1', to: '#a5b4fc', ink: 'var(--chart-violet)' },
  { from: '#10b981', to: '#6ee7b7', ink: 'var(--chart-green)' },
  { from: '#f59e0b', to: '#fcd34d', ink: 'var(--chart-amber)' },
] as const
const rateWindows = new Map<string, { label: MessageKey; icon: LucideIcon }>([
  ['5h', { label: 'keys.editors.field.rateLimit_5h', icon: Clock }],
  ['1d', { label: 'keys.editors.field.rateLimit_1d', icon: CalendarDays }],
  ['7d', { label: 'keys.editors.field.rateLimit_7d', icon: CalendarDays }],
])
const periods: Record<Period, MessageKey> = {
  daily: 'subscriptions.allowance.daily',
  weekly: 'subscriptions.allowance.weekly',
  monthly: 'subscriptions.allowance.monthly',
}
const periodOrder = ['daily', 'weekly', 'monthly'] as const
const circumference = 2 * Math.PI * 68
const isFiniteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

function getRingItems(data: KeyUsageQuotaData, locale: Locale, text: Translate, settings?: PublicSettings) {
  const items: RingItem[] = []
  const usd = new Intl.NumberFormat(formatLocale(locale), { style: 'currency', currency: 'USD' })
  const usdRange = (used: number, limit: number) => `${usd.format(used)} / ${usd.format(limit)}`
  function addQuota(
    ring: Omit<RingItem, 'percent' | 'amount'>,
    used: number | null | undefined,
    limit: number | null | undefined,
    format = usdRange,
  ) {
    if (!isFiniteNumber(used) || !isFiniteNumber(limit) || limit <= 0) return
    const percent = Math.round(Math.min(100, Math.max(0, used / limit * 100)))
    items.push({ ...ring, percent, amount: format(used, limit) })
  }

  if (data.mode === 'quota_limited') {
    addQuota({ id: 'total', title: text('keys.details.totalQuota'), icon: DollarSign }, data.quota?.used, data.quota?.limit)
    for (const rate of Array.isArray(data.rate_limits) ? data.rate_limits : []) {
      const known = rateWindows.get(rate.window)
      addQuota({
        id: `window:${rate.window}`,
        title: known ? text(known.label) : rate.window,
        icon: known?.icon ?? Clock,
        resetAt: rate.reset_at,
      }, rate.used, rate.limit)
    }
  } else if (data.subscription) {
    const sub = data.subscription
    const group = { subscription_type: 'subscription', pricing_unit: sub.pricing_unit }
    const percentage = new Intl.NumberFormat(formatLocale(locale), { style: 'percent', maximumFractionDigits: 1 })
    for (const period of periodOrder) {
      addQuota({ id: period, title: text(periods[period]), icon: CalendarDays }, sub[`${period}_usage_usd`], sub[`${period}_limit_usd`], (used, limit) => (
        sub.subscription_usage_display === 'percentage'
          ? percentage.format(Math.max(0, used / limit))
          : quotaAmountPair(used, limit, group, settings, locale).text
      ))
    }
  } else if (isFiniteNumber(data.balance)) {
    items.push({ id: 'balance', title: text('purchase.accountBalance'), icon: DollarSign, amount: data.balance >= 0 ? usd.format(data.balance) : '—' })
  }

  return items
}

function resetCountdown(resetAt: string | undefined, now: number, locale: Locale, text: Translate) {
  const reset = resetAt ? Date.parse(resetAt) : NaN
  if (!Number.isFinite(reset)) return undefined
  if (reset <= now) return new Intl.RelativeTimeFormat(formatLocale(locale), { numeric: 'auto' }).format(0, 'second')
  const minutes = Math.floor((reset - now) / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor(minutes / 60) % 24
  return days ? text('subscriptions.dH', { days, hours }) : hours
    ? text('subscriptions.hM', { hours, minutes: minutes % 60 })
    : text('subscriptions.m', { minutes })
}

function QuotaRing({ item, index, locale, text, now }: { item: RingItem; index: number; locale: Locale; text: Translate; now: number }) {
  const gradient = gradients[index % gradients.length]
  const gradientId = useId()
  const arcRef = useRef<SVGCircleElement>(null)
  // Wallet balance is an amount, not a percentage; it gets the legacy full ring.
  const offset = circumference * (1 - (item.percent ?? 100) / 100)
  const Icon = item.icon
  const reset = resetCountdown(item.resetAt, now, locale, text)

  useEffect(() => {
    const arc = arcRef.current
    if (!arc?.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const animation = arc.animate(
      [{ strokeDashoffset: `${circumference}` }, { strokeDashoffset: `${offset}` }],
      { duration: 1200, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
    )
    return () => animation.cancel()
  }, [offset])

  return <Card className="min-w-0 border border-border p-5 sm:p-6">
    <div className="mb-4 flex items-center justify-between gap-2 text-muted-foreground">
      <h2 className="text-sm font-semibold uppercase tracking-wider">{item.title}</h2>
      <Icon className="size-5 shrink-0" aria-hidden="true" />
    </div>
    <div className="relative mx-auto w-44 max-w-full">
      <svg className="block w-full" viewBox="0 0 160 160" aria-hidden="true" focusable="false">
        <defs><linearGradient id={gradientId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={gradient.from} />
          <stop offset="100%" stopColor={gradient.to} />
        </linearGradient></defs>
        <circle cx="80" cy="80" r="68" fill="none" stroke="hsl(var(--chart-grid))" strokeWidth="10" />
        {item.percent !== 0 && <circle ref={arcRef} cx="80" cy="80" r="68" fill="none" stroke={`url(#${gradientId})`}
          strokeWidth="10" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={offset} transform="rotate(-90 80 80)" />}
      </svg>
      <div className="absolute inset-[16%] flex flex-col items-center justify-center text-center tabular-nums">
        {item.percent !== undefined && <>
          <span className="text-3xl font-bold leading-none">{new Intl.NumberFormat(formatLocale(locale), { style: 'percent' }).format(item.percent / 100)}</span>
          <span className="mt-0.5 text-xs text-muted-foreground">{text('keyUsage.used')}</span>
        </>}
        <span className={item.percent === undefined ? 'w-full break-words text-2xl font-bold' : 'mt-1 w-full break-words text-sm font-semibold leading-tight'}
          style={{ color: `hsl(${gradient.ink})` }}>{item.amount}</span>
        {reset && <time dateTime={item.resetAt} title={`${text('keyUsage.resetsAt')}: ${dateTime(item.resetAt)}`}
          className="mt-1 inline-flex items-center gap-1 whitespace-nowrap text-xs text-muted-foreground">
          <span className="sr-only">{text('keyUsage.resetsAt')}: </span><TimerReset className="size-3 shrink-0" aria-hidden="true" />{reset}
        </time>}
      </div>
    </div>
  </Card>
}

export function KeyUsageQuotaRings({ data, locale, settings }: { data: KeyUsageQuotaData; locale: Locale; settings?: PublicSettings }) {
  const text = getTranslator(locale)
  const items = getRingItems(data, locale, text, settings)
  const [now, setNow] = useState(Date.now)
  const hasReset = items.some(({ resetAt }) => resetAt && Number.isFinite(Date.parse(resetAt)))
  useEffect(() => {
    if (!hasReset) return
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [hasReset])

  if (!items.length) return null
  const columns = items.length === 1 ? 'mx-auto w-full max-w-md' : items.length === 2 ? 'md:grid-cols-2' : 'md:grid-cols-2 lg:grid-cols-3'
  return <div className={`grid grid-cols-1 gap-6 ${columns}`}>
    {items.map((item, index) => <QuotaRing key={item.id} item={item} index={index} locale={locale} text={text} now={now} />)}
  </div>
}
