import type { MessageKey, Translate } from '@/i18n'
import { formatPercent } from '@/lib/number-format'
import { useEffect } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CircleAlert, CircleCheck, Clock3, ReceiptText, RefreshCw } from 'lucide-react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import { PageState } from '@/components/common/PageState'
import { usePaymentDialogClose } from '@/components/layout/payment-navigation'
import { BrandLink, PreferenceControls } from '@/components/layout/PublicLayout'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { clearPaymentRecovery } from '@/lib/payment-recovery'
import { BILLING_ORDERS_PATH } from '@/lib/billing-paths'
import { api, type PaymentResumeResult, type PublicPaymentVerification } from '@/services/api'
import { usePanelMutation, useUserQueryContext } from '@/services/query-hooks'
import { queryKeys } from '@/services/query-keys'
import { useAuthStore } from '@/stores/auth-store'
import { CheckoutFrame } from './CheckoutFrame'
import { usePaymentStore } from '@/stores/payment-store'
import type { ApiError, PaymentOrder } from '@/types'
import { balanceCreditLabel, paymentAmount, purchaseOptionsPath, resultPath } from './payment-flow'
import { QueryResult, amount, dateTime } from './shared'

type OrderLookup =
  | { source: 'owned'; order: PaymentOrder }
  | { source: 'signed'; order: PaymentResumeResult }
  | { source: 'public'; order: PublicPaymentVerification }
const pollLimit = 15
const pendingStatuses = new Set(['PENDING', 'PAID', 'RECHARGING', 'CREATED', 'WAITING', 'PROCESSING'])
const isPending = (status: string) => pendingStatuses.has(status.toUpperCase())
const balanceDomains = new Set(['orders', 'subscriptions', 'current-user'])

function requestError(error: unknown): Partial<ApiError> {
  return typeof error === 'object' && error !== null ? error as Partial<ApiError> : {}
}

async function lookupOrder({ orderId, resumeToken, tradeNo, canReadPrivate, signal }: {
  orderId: number; resumeToken: string; tradeNo: string; canReadPrivate: boolean; signal: AbortSignal
}): Promise<OrderLookup> {
  if (resumeToken) {
    try { return { source: 'signed', order: await api.payment.resolveOrderPublic(resumeToken, signal) } }
    catch (error) {
      const { reason, status } = requestError(error)
      const fallback = status === 404 || reason === 'INVALID_RESUME_TOKEN' || reason === 'PAYMENT_RESUME_NOT_CONFIGURED'
      if (signal.aborted || !fallback || (!canReadPrivate && !tradeNo)) throw error
    }
  }
  if (canReadPrivate) {
    try {
      const owned = await api.payment.order(orderId, signal)
      if (!tradeNo || tradeNo === owned.out_trade_no) return { source: 'owned', order: owned }
      // These aliases refer to different orders; do not display the private order under another trade number.
    } catch (error) {
      const { status } = requestError(error)
      if (signal.aborted || !tradeNo || ![401, 403, 404].includes(status ?? 0)) throw error
    }
  }
  if (tradeNo) return { source: 'public', order: await api.payment.verifyOrderPublic(tradeNo, signal) }
  throw new Error('Missing order lookup data')
}

export default function PaymentResultPage({ inline = false }: { inline?: boolean }) {
  const { key } = useLocation()
  return <PaymentReturn key={key} routeKey={key} inline={inline} />
}

function PaymentReturn({ routeKey, inline }: { routeKey: string; inline: boolean }) {
  const [params] = useSearchParams()
  const idParam = params.get('order_id') || ''
  const orderId = /^\d+$/.test(idParam) && Number.isSafeInteger(Number(idParam)) ? Number(idParam) : 0
  const tradeNo = params.get('out_trade_no')?.trim() || ''
  const resumeToken = params.get('resume_token')?.trim() || ''
  const auth = useAuthStore((state) => state.status)
  const context = useUserQueryContext()
  const client = useQueryClient()
  const { locale, text } = usePortalPreferences()
  const close = usePaymentDialogClose()
  const ResultHeading = close ? 'h2' : 'h1'
  const canReadPrivate = auth === 'authenticated' && context.userId !== null && orderId > 0
  const enabled = auth !== 'initializing' && Boolean(canReadPrivate || tradeNo || resumeToken)
  const order = useQuery<OrderLookup>({
    // Signed lookup details stay out of cache keys. Scope any authenticated fallback to the current session.
    queryKey: canReadPrivate ? queryKeys.private(context, 'payment-result', orderId, routeKey) : ['payment-result-public', routeKey],
    enabled,
    gcTime: 0,
    queryFn: ({ signal }) => lookupOrder({ orderId, resumeToken, tradeNo, canReadPrivate, signal }),
    refetchInterval: ({ state }) => state.data && state.dataUpdateCount <= pollLimit && state.fetchFailureCount === 0 && isPending(state.data.order.status) ? 2000 : false,
  })
  const verify = usePanelMutation((value: string) => api.payment.verifyOrder(value), ['orders', 'subscriptions', 'current-user'])
  const data = order.data?.order
  const status = data?.status.toUpperCase() || ''

  useEffect(() => {
    if (!data || (isPending(data.status) && !['PAID', 'RECHARGING'].includes(status))) return
    if (order.data?.source === 'owned' && 'id' in data) clearPaymentRecovery(data.id)
    const checkout = usePaymentStore.getState()
    const result = checkout.order?.result
    const sameOrder = result && ('id' in data ? result.order_id === data.id : result.out_trade_no === data.out_trade_no)
    if (sameOrder) checkout.setOrder(null)
  }, [data, order.data?.source, status])

  useEffect(() => {
    if (auth !== 'authenticated' || context.userId == null || status !== 'COMPLETED') return
    void client.invalidateQueries({
      queryKey: queryKeys.session(context.epoch, context.userId),
      predicate: (query) => typeof query.queryKey[5] === 'string' && balanceDomains.has(query.queryKey[5]),
    })
  }, [auth, client, context.epoch, context.userId, status])

  const ordersLink = <Button asChild><Link to={BILLING_ORDERS_PATH}>{text('payment.result.viewOrders')}</Link></Button>
  const back = inline ? purchaseOptionsPath(params) : '/purchase'
  const content = <div className="space-y-5">
      {!close && <Button asChild variant="ghost" size="sm" className="-ml-2"><Link replace={inline} to={back}><ArrowLeft aria-hidden="true" />{text(inline ? 'payment.checkout.backToPurchase' : 'payment.result.backToBilling')}</Link></Button>}
      {auth === 'initializing' ? <PageState loading />
        : !enabled && orderId > 0 ? <PageState title={text('payment.result.signInToViewYourOrder')} action={<Button asChild><Link to={`/login?${new URLSearchParams({ redirect: resultPath(orderId) })}`}>{text('payment.result.signIn')}</Link></Button>} />
        : !enabled ? <PageState title={text('payment.result.orderDetailsAreMissing')} description={text('payment.result.ifYouHaveAlreadyPlacedAn')} action={ordersLink} />
        : <QueryResult query={order}>{({ order: result, source }) => {
          const { heading, badge, hint, Icon } = paymentStatus(status, text)
          const credit = 'pay_amount' in result ? balanceCreditLabel(result, text) : null
          const reconcile = source === 'owned' && (status === 'PENDING' || status === 'EXPIRED')
          const refresh = () => {
            if (reconcile && result.out_trade_no) verify.mutate(result.out_trade_no, { onSettled: () => { void order.refetch() } })
            else void order.refetch()
          }
          return <>
            <div className="space-y-2" aria-live="polite">
              <span className="inline-flex size-10 items-center justify-center rounded-lg bg-card"><Icon className="size-5" aria-hidden="true" /></span>
              <ResultHeading className="pr-8 text-2xl font-semibold tracking-tight">{heading}</ResultHeading>
              <p className="text-sm leading-6 text-muted-foreground">{hint}</p>
            </div>
            <dl className="portal-billing-card text-sm">
              <ReceiptLine name={text('payment.result.status')} value={badge} />
              {'id' in result && <ReceiptLine name={text('payment.result.orderId')} value={`#${result.id}`} />}
              {result.out_trade_no && <ReceiptLine name={text('payment.result.transactionReference')} value={result.out_trade_no} />}
              {'pay_amount' in result && <>
                <ReceiptLine name={text('payment.result.paymentAmount')} value={paymentAmount(result.pay_amount, result.currency, locale)} />
                {result.fee_rate > 0 && <ReceiptLine name={text('payment.result.processingFeeRate')} value={formatPercent(result.fee_rate, locale)} />}
                {credit && <ReceiptLine name={credit} value={amount(result.amount)} />}
                {credit && (result.bonus_amount ?? 0) > 0 && <ReceiptLine name={text('payment.result.includesPromotionalCredit')} value={amount(result.bonus_amount)} />}
                <ReceiptLine name={text('payment.result.paymentMethod')} value={paymentMethodLabel(result.payment_type, text)} />
                {result.refund_amount > 0 && <ReceiptLine name={result.order_type === 'balance' ? text('payment.result.orderCreditUnderRefund') : text('payment.result.planValueUnderRefund')} value={amount(result.refund_amount)} />}
              </>}
              {result.created_at && <ReceiptLine name={text('payment.result.created')} value={dateTime(result.created_at)} />}
              {result.paid_at && <ReceiptLine name={text('payment.result.paidAt')} value={dateTime(result.paid_at)} />}
              {result.completed_at && <ReceiptLine name={text('payment.result.completedAt')} value={dateTime(result.completed_at)} />}
              {isPending(status) && result.expires_at && <ReceiptLine name={text('payment.result.paymentDeadline')} value={dateTime(result.expires_at)} />}
            </dl>
            <div className="flex flex-wrap gap-2">{ordersLink}<Button variant="outline" onClick={refresh} disabled={order.isFetching || verify.isPending}><RefreshCw aria-hidden="true" />{text('payment.result.checkStatus')}</Button></div>
            {reconcile && verify.error && <p role="alert" className="text-sm text-destructive">{text('payment.result.couldNotVerifyWithThePayment')}</p>}
          </>
        }}</QueryResult>}
    </div>
  if (inline) return content
  if (close) return <CheckoutFrame>{content}</CheckoutFrame>
  return <main className="mx-auto flex min-h-dvh w-full max-w-[37rem] flex-col gap-8 px-5 pb-12 pt-5 sm:px-8">
    <header className="flex flex-wrap items-center justify-between gap-3"><BrandLink to="/purchase" /><PreferenceControls /></header>
    {content}
  </main>
}

function ReceiptLine({ name, value }: { name: string; value: string }) {
  return <div className="flex items-baseline justify-between gap-x-4 py-2 first:pt-0 last:pb-0"><dt className="shrink-0 text-muted-foreground">{name}</dt><dd className="min-w-0 break-words text-right font-medium tabular-nums">{value}</dd></div>
}

function paymentStatus(status: string, text: Translate) {
  if (status === 'COMPLETED') return { heading: text('payment.result.paymentComplete'), badge: text('payment.result.completed'), hint: text('payment.result.yourBalanceOrSubscriptionIsReady'), Icon: CircleCheck }
  if (status === 'PAID' || status === 'RECHARGING') return { heading: text('payment.result.paymentReceived'), badge: text('payment.result.processing'), hint: text('payment.result.yourBalanceOrSubscriptionIsStill'), Icon: Clock3 }
  if (isPending(status)) return { heading: text('payment.result.awaitingPaymentConfirmation'), badge: text('payment.result.pending'), hint: text('payment.result.ifYouHaveAlreadyPaidWait'), Icon: Clock3 }
  const labels: Record<string, MessageKey> = {
    FAILED: 'payment.result.status.failed', EXPIRED: 'payment.result.status.expired', CANCELLED: 'payment.result.status.cancelled',
    REFUND_REQUESTED: 'payment.result.status.refundRequested', REFUND_PENDING: 'payment.result.status.refundPending', REFUNDING: 'payment.result.status.refunding',
    REFUNDED: 'payment.result.status.refunded', PARTIALLY_REFUNDED: 'payment.result.status.partiallyRefunded', REFUND_FAILED: 'payment.result.status.refundFailed',
  }
  const label = Object.hasOwn(labels, status) ? labels[status] : undefined
  return { heading: label ? text(label) : text('payment.result.orderStatus'), badge: label ? text(label) : status || '—', hint: text('payment.result.seeYourOrdersForMoreDetails'), Icon: status.startsWith('REFUND') || status === 'PARTIALLY_REFUNDED' ? ReceiptText : CircleAlert }
}

function paymentMethodLabel(method: string, text: Translate) {
  if (method === 'alipay' || method === 'alipay_direct') return text('payment.result.alipay')
  if (method === 'wxpay' || method === 'wxpay_direct') return text('payment.result.wechatPay')
  const brands: Record<string, string> = { stripe: 'Stripe', airwallex: 'Airwallex', easypay: text('payment.result.easypay') }
  return brands[method] || method || '—'
}
