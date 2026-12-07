import { useRef, useState, type FormEvent } from 'react'
import { Copy, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { Pagination } from '@/components/common/Pagination'
import { errorText } from '@/components/common/PageState'
import { StatCard } from '@/components/common/StatCard'
import { StatusBadge } from '@/components/common/StatusBadge'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatPercent } from '@/lib/number-format'
import { forgetWithdrawal, newWithdrawalKey, readWithdrawalReceipt, rememberWithdrawal, withdrawalDigest, type WithdrawalReceipt } from '@/services/affiliate-withdrawal'
import { api, type WithdrawalInput } from '@/services/api'
import { usePanelMutation, usePanelQuery } from '@/services/query-hooks'
import { useAuthStore } from '@/stores/auth-store'
import { amount, count, dateTime, Field, PAGE_SIZE, QueryResult, Section, Select, Table } from './shared'

const domains = ['affiliate', 'withdrawals', 'current-user', 'profile', 'dashboard']
const maxAmount = 1e12
const amountPattern = /^(?:\d+(?:\.\d{0,8})?|\.\d{1,8})$/
const withdrawalAmount = (value: number | null | undefined) => amount(value, 8)
type PendingWithdrawal = WithdrawalReceipt & { body?: WithdrawalInput }

function AffiliateContent({ userId, epoch }: { userId: number; epoch: number }) {
  const { text, locale } = usePortalPreferences()
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const [recovery, setRecovery] = useState<PendingWithdrawal | null>(() => readWithdrawalReceipt(userId))
  const [action, setAction] = useState<'withdraw' | 'transfer' | null>(null)
  const [failure, setFailure] = useState('')
  const [confirmTransfer, setConfirmTransfer] = useState(false)
  const occupied = useRef(false)
  const referral = usePanelQuery('affiliate', [], api.affiliate)
  const policy = usePanelQuery('withdrawal-policy', [], api.withdrawalPolicy)
  const withdrawals = usePanelQuery('withdrawals', [page, status], (signal) => api.withdrawals({ page, page_size: PAGE_SIZE, status: status || undefined }, signal), { keepPreviousPage: true })
  const transfer = usePanelMutation(api.transferAffiliateQuota, domains)
  const withdraw = usePanelMutation(({ body, key }: { body: WithdrawalInput; key: string }) => api.applyWithdrawal(body, key), domains)
  const quota = referral.data?.aff_quota
  const minimum = policy.data?.minimum_amount
  const statuses = { pending: text('affiliate.pending'), processing: text('affiliate.processing'), paid: text('affiliate.paid'), rejected: text('affiliate.rejected') }
  const minimumLabel = minimum == null ? '' : minimum > 0
    ? text('affiliate.minimumWithdrawal', { amount: withdrawalAmount(minimum) })
    : text('affiliate.noMinimumWithdrawal')
  const hasQuota = quota != null && minimum != null && quota > 0 && quota >= minimum

  function sameSession() {
    const state = useAuthStore.getState()
    return state.status === 'authenticated' && state.epoch === epoch && state.user?.id === userId
  }

  function refresh() {
    void referral.refetch()
    void policy.refetch()
    void withdrawals.refetch()
  }

  async function copy(value: string, label: string) {
    try { await navigator.clipboard.writeText(value); toast.success(label) }
    catch { toast.error(text('affiliate.clipboardUnavailable')) }
  }

  async function moveToBalance() {
    if (occupied.current || !sameSession() || recovery || quota == null || quota <= 0) return
    const saved = readWithdrawalReceipt(userId)
    if (saved) { setRecovery(saved); return }
    if (!confirmTransfer) { transfer.reset(); setConfirmTransfer(true); return }
    occupied.current = true
    setAction('transfer')
    try {
      const result = await transfer.mutateAsync(undefined)
      setConfirmTransfer(false)
      toast.success(text('affiliate.transferred', { amount: withdrawalAmount(result.transferred_quota) }))
    } catch { /* The mutation error is shown below the action. */ }
    finally { occupied.current = false; setAction(null) }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (occupied.current || !sameSession()) return
    setFailure('')
    const form = event.currentTarget
    const pending = recovery ?? readWithdrawalReceipt(userId)
    let body = recovery?.body
    if (!body) {
      const values = new FormData(form)
      const field = (name: string) => String(values.get(name) ?? '').trim()
      const raw = field('amount')
      const requested = Number(raw)
      if (!amountPattern.test(raw) || !Number.isFinite(requested) || requested <= 0 || requested >= maxAmount) {
        setFailure(text('affiliate.enterAnAmountGreaterThanZero'))
        return
      }
      if (!pending && (quota == null || minimum == null)) return
      if (!pending && minimum != null && requested < minimum) { setFailure(minimumLabel); return }
      if (!pending && quota != null && requested > quota) { setFailure(text('affiliate.theAmountExceedsYourAvailableRebate')); return }
      body = { amount: requested, payout_method: field('method'), payout_account: field('account'), payout_name: field('name'), user_note: field('note') }
      if (!body.payout_method || !body.payout_account || !body.payout_name) {
        setFailure(text('affiliate.enterYourPayoutMethodAccountAnd'))
        return
      }
    }

    occupied.current = true
    setAction('withdraw')
    setConfirmTransfer(false)
    let receipt: WithdrawalReceipt | undefined
    try {
      const key = pending?.key ?? newWithdrawalKey()
      const digest = recovery?.body ? pending?.digest ?? null : await withdrawalDigest(key, body)
      if (!sameSession()) return
      if (pending && !recovery?.body && (!digest || digest !== pending.digest)) {
        setRecovery(pending)
        setFailure(text('affiliate.reEnterTheExactAmountPayout'))
        return
      }
      // Re-read after hashing in case the user left and reopened this page during preparation.
      const current = readWithdrawalReceipt(userId)
      if (current && current.key !== key) {
        setRecovery(current)
        setFailure(text('affiliate.aWithdrawalIsAwaitingConfirmationRetry'))
        return
      }
      receipt = { key, digest }
      rememberWithdrawal(userId, receipt)
      setRecovery({ ...receipt, body })
      await withdraw.mutateAsync({ body, key })
      forgetWithdrawal(userId, key)
      setRecovery(null)
      form.reset()
      setPage(1)
      setStatus('')
      toast.success(text('affiliate.withdrawalRequestReceived'))
    } catch (error) {
      const apiError = error as { status?: number; reason?: string; code?: string } | undefined
      const statusCode = apiError?.status
      const uncertain = !statusCode || statusCode === 408 || statusCode === 429 || statusCode >= 500
        || (!!pending && (statusCode === 401 || statusCode === 403)) || !sameSession()
      if (receipt && !uncertain) {
        forgetWithdrawal(userId, receipt.key)
        setRecovery(null)
      }
      const reason = apiError?.reason ?? apiError?.code
      if (reason === 'AFFILIATE_WITHDRAWAL_BELOW_MINIMUM') void policy.refetch()
      if (reason === 'AFFILIATE_QUOTA_INSUFFICIENT') void referral.refetch()
      setFailure(errorText(error))
    } finally {
      withdraw.reset()
      occupied.current = false
      setAction(null)
    }
  }

  return <WorkspacePage title={text('affiliate.referrals')} className="space-y-5">
    <QueryResult query={referral}>{(data) => {
      const link = new URL('/register', window.location.origin)
      link.searchParams.set('aff', data.aff_code)
      return <>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard title={text('affiliate.effectiveRebate')} value={formatPercent(data.effective_rebate_rate_percent, locale)} />
          <StatCard title={text('affiliate.invitedUsers')} value={count(data.aff_count)} />
          <StatCard title={text('affiliate.availableRebate')} value={withdrawalAmount(data.aff_quota)} detail={text('affiliate.frozen', { amount: withdrawalAmount(data.aff_frozen_quota) })} />
          <StatCard title={text('affiliate.lifetimeRebate')} value={withdrawalAmount(data.aff_history_quota)} />
        </div>
        <Section title={text('affiliate.inviteCodeAndLink')}>
          <div className="flex flex-wrap items-center gap-2"><code className="rounded-md bg-muted px-2.5 py-1.5 text-sm">{data.aff_code}</code><Button variant="ghost" size="sm" onClick={() => void copy(data.aff_code, text('affiliate.inviteCodeCopied'))}>{text('affiliate.copyInviteCode')}</Button></div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/25 px-3 py-2"><p className="min-w-0 break-all font-mono text-xs">{link.href}</p><Button variant="outline" size="sm" onClick={() => void copy(link.href, text('affiliate.inviteLinkCopied'))}><Copy />{text('affiliate.copyLink')}</Button></div>
          <p className="text-sm text-muted-foreground">{text('affiliate.qualifyingActivityFromUsersWhoSign')}</p>
        </Section>
        <Section title={text('affiliate.transferToBalance')}>
          <p className="text-sm text-muted-foreground">{text('affiliate.moveAllAvailableRebatesToYour')}</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!!action || !!recovery || data.aff_quota <= 0} onClick={() => void moveToBalance()}>{action === 'transfer' ? text('affiliate.transferring') : confirmTransfer ? text('affiliate.confirmTransferOfAllAvailableRebates') : text('affiliate.transferRebate')}</Button>
            {confirmTransfer && <Button variant="outline" disabled={!!action} onClick={() => setConfirmTransfer(false)}>{text('common.cancel')}</Button>}
          </div>
          {transfer.error && <p role="alert" className="text-sm text-destructive">{errorText(transfer.error)}</p>}
        </Section>
      </>
    }}</QueryResult>
    <Section title={text('affiliate.requestAWithdrawal')}>
      {minimumLabel && <p className="text-sm text-muted-foreground">{minimumLabel} · USD</p>}
      {policy.error && <p role="alert" className="text-sm text-destructive">{errorText(policy.error)}</p>}
      <form className="space-y-4" autoComplete="off" noValidate onSubmit={(event) => void submit(event)}>
        <fieldset disabled={!!action || !!recovery?.body} className="grid gap-3 sm:grid-cols-2">
          <Field label={text('affiliate.amountUsd')}><Input name="amount" inputMode="decimal" placeholder="0.00" maxLength={21} required /></Field>
          <Field label={text('affiliate.payoutMethod')}><Input name="method" maxLength={40} required /></Field>
          <Field label={text('affiliate.payoutAccount')}><Input name="account" maxLength={200} required /></Field>
          <Field label={text('affiliate.recipientName')}><Input name="name" maxLength={100} required /></Field>
          <div className="sm:col-span-2"><Field label={text('affiliate.noteOptional')}><textarea name="note" maxLength={500} rows={2} className="w-full rounded-lg border border-input bg-background px-3 py-2 font-normal focus-visible:outline focus-visible:outline-2 disabled:opacity-60" /></Field></div>
        </fieldset>
        {recovery && !action && <p role="status" className="portal-callout rounded-lg px-3 py-2.5 text-sm">
          {recovery.body
            ? text('affiliate.theLastWithdrawalIsUnconfirmedRetry')
            : text('affiliate.thisTabHasAnUnconfirmedWithdrawal')}
        </p>}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <Button type="submit" disabled={!!action || (!recovery && !hasQuota)}>{action === 'withdraw' ? text('affiliate.submitting') : recovery ? text('affiliate.retryOriginalRequest') : text('affiliate.submitWithdrawal')}</Button>
      </form>
    </Section>
    <Section title={text('affiliate.withdrawalHistory')}
      actions={<Button variant="outline" size="sm" disabled={referral.isFetching || policy.isFetching || withdrawals.isFetching} onClick={refresh}><RefreshCw />{text('common.refresh')}</Button>}>
      <div className="max-w-xs"><Field label={text('affiliate.status')}><Select value={status} onValueChange={(next) => { setStatus(next); setPage(1) }}><option value="">{text('common.all')}</option>{Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select></Field></div>
      <QueryResult query={withdrawals}>{(data) => <><Table rows={data.items} rowKey={(row) => row.id} columns={[
        { id: 'withdrawal', label: text('affiliate.amountId'), mobileTitle: true, render: (row) => <><span className="font-medium tabular-nums">{withdrawalAmount(row.amount)}</span><p className="text-xs text-muted-foreground">#{row.id}</p></> },
        { label: text('affiliate.payoutDetails'), render: (row) => <div className="min-w-32 max-w-60 whitespace-normal break-words"><p>{row.payout_method} · {row.payout_name}</p><p className="break-all text-xs text-muted-foreground">{row.payout_account}</p>{row.user_note && <p className="mt-1 text-xs text-muted-foreground">{row.user_note}</p>}</div> },
        { label: text('affiliate.status'), render: (row) => <StatusBadge status={row.status} label={statuses[row.status]} /> },
        { label: text('affiliate.result'), render: (row) => <div className="max-w-60 whitespace-normal break-words"><p>{row.admin_note || '—'}</p>{row.payment_reference && <p className="text-xs text-muted-foreground">{text('affiliate.paymentReference')}: {row.payment_reference}</p>}{row.processed_at && <p className="text-xs text-muted-foreground">{dateTime(row.processed_at)}</p>}</div> },
        { label: text('affiliate.requestedAt'), render: (row) => dateTime(row.created_at) },
      ]} /><Pagination page={data.page} pages={data.pages} total={data.total} pageSize={data.page_size} busy={withdrawals.isFetching} onChange={setPage} /></>}</QueryResult>
    </Section>
    {referral.data && <Section title={text('affiliate.invitedUsers')}><Table rows={referral.data.invitees ?? []} rowKey={(row) => row.user_id} columns={[
      { id: 'email', label: text('affiliate.email'), mobileTitle: true, render: (row) => row.email }, { label: text('affiliate.username'), render: (row) => row.username || '—' },
      { label: text('affiliate.totalRebate'), align: 'right', render: (row) => withdrawalAmount(row.total_rebate) }, { label: text('affiliate.joinedAt'), render: (row) => dateTime(row.created_at) },
    ]} /></Section>}
  </WorkspacePage>
}

export function AffiliatePage() {
  const userId = useAuthStore((state) => state.user?.id)
  const epoch = useAuthStore((state) => state.epoch)
  return userId == null ? null : <AffiliateContent key={`${userId}:${epoch}`} userId={userId} epoch={epoch} />
}
export default AffiliatePage
