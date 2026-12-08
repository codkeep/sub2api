import { GroupLabel } from '@/components/common/GroupLabel'
import { useState } from 'react'
import { BadgeCheck, CheckCircle2, CircleDollarSign, Gauge, Gift, Info, Wallet, Zap } from 'lucide-react'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { Pagination } from '@/components/common/Pagination'
import { PageState, errorText } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { api } from '@/services/api'
import { useCurrentUserQuery, usePanelQuery, usePublicSettingsQuery, useRedeemMutation } from '@/services/query-hooks'
import { useAuthStore } from '@/stores/auth-store'
import type { RedeemHistoryItem } from '@/types'
import { describeRedeemActivity, formatRedeemActivityTime } from './redeem-history'
import { amount, count, Field, PAGE_SIZE, QueryResult, Section } from './shared'

const historySizes = [20, 50, 100]
const activityStyles = {
  subscription: { Icon: BadgeCheck, accent: '[--activity-accent:var(--chart-violet)]' },
  balanceAdded: { Icon: CircleDollarSign, accent: '[--activity-accent:var(--status-positive)]' },
  balanceDeducted: { Icon: CircleDollarSign, accent: '[--activity-accent:var(--destructive)]' },
  concurrencyAdded: { Icon: Zap, accent: '[--activity-accent:var(--chart-blue)]' },
  concurrencyReduced: { Icon: Zap, accent: '[--activity-accent:var(--chart-amber)]' },
  neutral: { Icon: Gift, accent: '[--activity-accent:var(--muted-foreground)]' },
}

function RedeemActivityValue({ entry, group }: { entry: ReturnType<typeof describeRedeemActivity>; group?: RedeemHistoryItem['group'] }) {
  const value = entry.groupValue
  return value ? <>{value.before}<GroupLabel group={{ platform: group?.platform, subscription_type: 'subscription' }} variant="text">{value.name}</GroupLabel>{value.after}</> : entry.value
}

export function RedeemPage() {
  const { locale, text } = usePortalPreferences()
  const [code, setCode] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(PAGE_SIZE)
  const [receipt, setReceipt] = useState<RedeemHistoryItem | null>(null)
  const me = useCurrentUserQuery()
  const storedUser = useAuthStore((state) => state.user)
  const user = me.data ?? storedUser
  const settings = usePublicSettingsQuery()
  const contact = settings.data?.contact_info?.trim()
  const history = usePanelQuery('redeem-history', [page, pageSize], (signal) => api.redeemHistory({ page, page_size: pageSize }, signal), { keepPreviousPage: true })
  const redeem = useRedeemMutation()
  const historyGroup = receipt ? history.data?.items.find(({ id }) => id === receipt.id)?.group : undefined
  const receiptGroup = receipt?.group?.platform ? receipt.group : historyGroup ?? receipt?.group
  const benefit = receipt && describeRedeemActivity(receipt, locale, historyGroup?.name)

  return <WorkspacePage title={text('redeem.redeem')} className="space-y-6">
    <div className="grid gap-3 sm:grid-cols-2">
      {[
        { label: text('redeem.currentBalance'), value: amount(user?.balance), icon: Wallet },
        { label: text('redeem.concurrencyLimit'), value: count(user?.concurrency), icon: Gauge },
      ].map(({ label, value, icon: Icon }) => <div key={label} className="portal-panel-surface flex min-w-0 items-center gap-3 rounded-xl px-4 py-3.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground"><Icon className="size-4" aria-hidden="true" /></span>
        <div className="min-w-0"><p className="text-xs text-muted-foreground">{label}</p><p className="mt-0.5 break-words text-lg font-semibold tabular-nums">{value}</p></div>
      </div>)}
    </div>
    <Section title={text('redeem.applyACode')}>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => {
        event.preventDefault()
        if (!code.trim() || redeem.isPending) return
        setReceipt(null)
        redeem.mutate(code.trim(), { onSuccess: (result) => { setReceipt(result); setCode(''); setPage(1) } })
      }}>
        <div className="w-full max-w-sm"><Field label={text('redeem.redemptionCode')}><Input required value={code} readOnly={redeem.isPending} onChange={(event) => { if (redeem.error) redeem.reset(); setCode(event.target.value) }} placeholder={text('redeem.enterYourCode')} autoComplete="off" spellCheck={false} /></Field></div>
        <Button type="submit" disabled={redeem.isPending || !code.trim()}><Gift aria-hidden="true" />{redeem.isPending ? text('redeem.applying') : text('redeem.redeem')}</Button>
      </form>
      {redeem.error && <p role="alert" className="text-sm text-destructive">{errorText(redeem.error)}</p>}
      {receipt && benefit && <div role="status" className="portal-callout flex items-start gap-3 rounded-lg p-4 text-sm">
        <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[hsl(var(--status-positive))]" aria-hidden="true" />
        <div className="min-w-0"><p className="font-semibold">{text('redeem.codeRedeemed')}</p><p className="mt-1 break-words text-muted-foreground">{benefit.title} · <span className="font-medium text-foreground"><RedeemActivityValue entry={benefit} group={receiptGroup} /></span></p></div>
      </div>}
    </Section>
    <aside aria-labelledby="redeem-rules" className="flex items-start gap-3 rounded-xl bg-[hsl(var(--card))] p-4 text-sm sm:gap-4 sm:p-5">
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-slate-200/50 text-slate-500 dark:bg-muted dark:text-muted-foreground"><Info className="size-4" aria-hidden="true" /></span>
      <div className="min-w-0">
        <h2 id="redeem-rules" className="font-semibold text-gray-700 dark:text-foreground">{text('redeem.aboutRedemptionCodes')}</h2>
        <ul className="mt-1.5 list-disc space-y-1 pl-4 text-gray-700/70 marker:text-slate-400/70 dark:text-muted-foreground dark:marker:text-muted-foreground/75">
          <li>{text('redeem.eachCodeCanBeUsedOnce')}</li>
          <li>{text('redeem.availableBenefits')}</li>
          <li>{text('redeem.contactSiteSupportIfACode')}{contact && <> <span className="inline-block max-w-full whitespace-pre-wrap rounded-md bg-[hsl(var(--chart-teal)/.1)] px-2 py-0.5 align-middle text-xs font-medium text-foreground [overflow-wrap:anywhere]">{contact}</span></>}</li>
          <li>{text('redeem.instantUpdates')}</li>
        </ul>
      </div>
    </aside>
    <Card role="region" aria-labelledby="redeem-activity">
      <CardHeader className="border-b border-border px-4 py-4 sm:px-6"><CardTitle as="h2" id="redeem-activity">{text('redeem.recentActivity')}</CardTitle></CardHeader>
      <CardContent className="space-y-4 p-4 sm:p-6"><QueryResult query={history}>{(data) => <>
        {data.items.length ? <ul role="list" className="grid gap-2.5">
          {data.items.map((row) => {
            const entry = describeRedeemActivity(row, locale)
            const { Icon, accent } = activityStyles[entry.tone]
            const time = row.used_at || row.created_at
            return <li key={row.id} className={cn('grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 rounded-xl bg-[hsl(var(--portal-inset))] px-3 py-3 sm:grid-cols-[auto_minmax(0,2fr)_minmax(0,3fr)] sm:gap-x-4 sm:px-4', accent)}>
              <span className="grid size-9 place-items-center rounded-lg bg-[hsl(var(--activity-accent)/.13)] text-[hsl(var(--activity-accent))]"><Icon className="size-4" aria-hidden="true" /></span>
              <div className="min-w-0">
                <p className="text-sm font-semibold [overflow-wrap:anywhere]">{entry.title}</p>
                <time dateTime={time || undefined} className="block text-xs tabular-nums text-muted-foreground">{formatRedeemActivityTime(time, locale)}</time>
              </div>
              <div className="col-start-2 min-w-0 [overflow-wrap:anywhere] sm:col-start-3 sm:text-right">
                <p className="text-sm font-semibold tabular-nums text-[hsl(var(--activity-accent))]"><RedeemActivityValue entry={entry} group={row.group} /></p>
                {entry.source && <p className="text-xs text-muted-foreground">{entry.source}</p>}
                {entry.maskedCode && <p className="text-xs text-muted-foreground"><code aria-label={text('redeem.redemptionCode2', { maskedCode: entry.maskedCode })}>{entry.maskedCode}</code></p>}
                {entry.note && <p className="mt-1 whitespace-pre-line text-xs text-muted-foreground">{entry.note}</p>}
              </div>
            </li>
          })}
        </ul> : <PageState empty={text('redeem.noRedemptionOrAccountAdjustmentRecords')} />}
        <Pagination
          variant="simple"
          page={data.page}
          pages={data.pages}
          total={data.total}
          busy={history.isFetching || redeem.isPending}
          onChange={setPage}
          sizeOptions={{ value: pageSize, options: historySizes, onChange: (size) => { setPageSize(size); setPage(1) } }}
          label={text('redeem.redemptionHistoryPagination')}
        />
      </>}</QueryResult></CardContent>
    </Card>
  </WorkspacePage>
}
export default RedeemPage
