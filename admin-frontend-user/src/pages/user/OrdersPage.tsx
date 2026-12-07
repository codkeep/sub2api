import type { MessageKey } from '@/i18n'
import { formatPercent } from '@/lib/number-format'
import { useState } from 'react'
import { DollarSign, RefreshCw, X } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Pagination } from '@/components/common/Pagination'
import { PageState, errorText } from '@/components/common/PageState'
import { PortalDialog } from '@/components/common/PortalDialog'
import { StatusBadge } from '@/components/common/StatusBadge'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { api } from '@/services/api'
import { usePanelMutation, usePanelQuery, usePublicSettingsQuery } from '@/services/query-hooks'
import type { PaymentOrder } from '@/types'
import { clearPaymentRecovery } from '@/lib/payment-recovery'
import { OrderPaymentAction } from './PendingOrders'
import { balanceCreditLabel, paymentAmount } from './payment-flow'
import { amount, dateTime, Field, PAGE_SIZE, QueryResult, Table } from './shared'

const statuses: Record<string, MessageKey> = {
  PENDING: 'orders.status.pending', PAID: 'orders.status.paid', RECHARGING: 'orders.status.recharging',
  COMPLETED: 'orders.status.completed', EXPIRED: 'orders.status.expired', CANCELLED: 'orders.status.cancelled', FAILED: 'orders.status.failed',
  REFUND_REQUESTED: 'orders.status.refundRequested', REFUNDING: 'orders.status.refunding', REFUND_PENDING: 'orders.status.refundPending',
  PARTIALLY_REFUNDED: 'orders.status.partiallyRefunded', REFUNDED: 'orders.status.refunded', REFUND_FAILED: 'orders.status.refundFailed',
}
const filterStatuses = ['PENDING', 'COMPLETED', 'FAILED', 'REFUNDED'] as const
const filterItemClassName = 'min-h-10 cursor-pointer pl-3 pr-9 data-[state=checked]:text-[hsl(var(--brand))]'
const methods: Record<string, MessageKey> = { alipay: 'payment.method.alipay', alipay_direct: 'payment.method.alipayDirect', wxpay: 'payment.method.wxpay', wxpay_direct: 'payment.method.wxpayDirect', stripe: 'payment.method.stripe', airwallex: 'payment.method.airwallex', easypay: 'payment.method.easypay' }
const pending = (status: string) => status.toUpperCase() === 'PENDING'
const validSize = (size: number | undefined): size is number => typeof size === 'number' && Number.isInteger(size) && size > 0 && size <= 1000
const domains = ['orders', 'current-user', 'subscriptions', 'payment-result']
type Dialog = { kind: 'detail' | 'cancel' | 'refund'; order: PaymentOrder }
type Action = { kind: 'verify'; tradeNo: string } | { kind: 'cancel'; id: number } | { kind: 'refund'; id: number; reason: string }

export function OrdersPage() {
  const { locale, text } = usePortalPreferences()
  const [page, setPage] = useState(1)
  const [size, setSize] = useState<number>()
  const [params] = useSearchParams()
  const [status, setStatus] = useState<string>(() => filterStatuses.find((value) => value === params.get('status')) ?? '')
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [refundReason, setRefundReason] = useState('')
  const settings = usePublicSettingsQuery()
  const settingsLoading = settings.isPending || settings.isPlaceholderData
  const enabled = !settingsLoading && settings.data?.payment_enabled !== false
  const preferred = settings.data?.table_default_page_size
  const pageSize = size ?? (validSize(preferred) ? preferred : PAGE_SIZE)
  const sizes = [...new Set([pageSize, ...(settings.data?.table_page_size_options?.filter(validSize) || [10, 20, 50, 100])])].sort((a, b) => a - b)
  const orders = usePanelQuery('orders', ['list', page, pageSize, status], (signal) => api.orders({ page, page_size: pageSize, status: status || undefined }, signal), { enabled, keepPreviousPage: true })
  const canTopUp = settings.data?.payment_enabled === true && settings.data.payment_balance_disabled !== true
  const orderListError = orders.error && 'status' in orders.error && orders.error.status === 404
    ? { ...orders.error, message: text('orders.orderHistoryIsNotAvailableOn') }
    : orders.error
  const selected = dialog?.order.id
  const detail = usePanelQuery('orders', ['detail', selected ?? null], (signal) => api.order(selected!, signal), { enabled: enabled && dialog?.kind === 'detail' })
  const providers = usePanelQuery('orders', ['refund-providers'], api.payment.refundProviders, { enabled: enabled && orders.data?.items.some(({ status, order_type }) => status === 'COMPLETED' && order_type === 'balance') === true, staleTime: 60_000 })
  const update = usePanelMutation(async (action: Action) => {
    if (action.kind === 'cancel') return { kind: action.kind, ...await api.payment.cancelOrder(action.id) } as const
    if (action.kind === 'verify') {
      await api.payment.verifyOrder(action.tradeNo)
      return { kind: 'verify' } as const
    }
    await api.payment.requestRefund(action.id, action.reason)
    return { kind: 'refund' } as const
  }, domains)
  const mayRefund = (order: PaymentOrder) => order.status.toUpperCase() === 'COMPLETED' && order.order_type === 'balance' && Boolean(order.provider_instance_id && providers.data?.provider_instance_ids?.includes(order.provider_instance_id))
  const statusLabel = (status: string) => Object.hasOwn(statuses, status.toUpperCase()) ? text(statuses[status.toUpperCase()]) : status
  const methodLabel = (value: string) => Object.hasOwn(methods, value) ? text(methods[value]) : value
  const changeDialog = (target: Dialog | null) => { update.reset(); setRefundReason(''); setDialog(target) }
  const perform = (action: Action) => update.mutate(action, { onSuccess: (result) => {
    if (result.kind === 'verify') {
      toast.success(text('orders.orderStatusRefreshed'))
      return
    }
    changeDialog(null)
    if (action.kind === 'cancel' && ['cancelled', 'already_paid'].includes(result.kind === 'cancel' ? result.message : '')) clearPaymentRecovery(action.id)
    if (result.kind === 'refund') toast.success(text('orders.refundRequestSubmitted'))
    else if (result.message === 'already_paid') toast.info(text('orders.theProviderConfirmedPaymentTheOrder'))
    else if (result.message === 'cancelled') toast.success(text('orders.orderCancelled'))
    else toast.info(text('orders.orderStatusRefreshedCheckItsDetails'))
    if (page > 1 && status && orders.data?.items.length === 1 && (result.kind === 'refund' || result.message === 'cancelled' || result.message === 'already_paid')) setPage(page - 1)
  } })
  const verificationError = update.error && <p role="alert" className="text-sm text-destructive">{errorText(update.error)}</p>
  return <section className="space-y-4" aria-label={text('orders.myOrders')}>
    {settingsLoading ? <PageState loading /> : !enabled ? <PageState empty={text('orders.paymentsAreDisabledForThisSite')} /> : <>
      <Card className="flex flex-wrap items-center gap-3 p-4">
        <Select value={status || 'ALL'} onValueChange={(next) => { setStatus(next === 'ALL' ? '' : next); setPage(1) }}>
          <SelectTrigger aria-label={text('orders.orderStatus')} title={status ? statusLabel(status) : text('common.all')} className="h-9 w-36 max-w-full px-4 [&>span]:min-w-0 [&>span]:truncate [&>svg]:transition-transform [&[data-state=open]>svg]:rotate-180 motion-reduce:[&>svg]:transition-none">
            <SelectValue />
          </SelectTrigger>
          <SelectContent sideOffset={4} collisionPadding={8} className="w-[max(var(--radix-select-trigger-width),12.5rem)] min-w-0 rounded-xl border border-border shadow-lg">
            <SelectItem value="ALL" className={filterItemClassName}>{text('common.all')}</SelectItem>
            {filterStatuses.map((value) => <SelectItem key={value} value={value} className={filterItemClassName}>{statusLabel(value)}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="icon" aria-label={text('common.refresh')} title={text('common.refresh')} disabled={orders.isFetching} onClick={() => void orders.refetch()}>
            <RefreshCw aria-hidden="true" className={orders.isFetching ? 'motion-safe:animate-spin' : undefined} />
          </Button>
          {canTopUp && <Button asChild><Link to="/purchase/add-funds">{text('orders.backToRecharge')}</Link></Button>}
        </div>
      </Card>
      <QueryResult query={{ ...orders, error: orderListError }}>{(data) => <>
        <Table pinEdges headerOnEmpty className="portal-order-table" label={text('orders.myOrders')} rows={data.items} rowKey={(row) => row.id} empty={text('orders.noMatchingOrders')} columns={[
          { id: 'id', label: text('orders.orderId'), noWrap: true, render: (row) => {
            const label = text('orders.order', { selected: row.id })
            return <Button variant="link" className="h-auto rounded-sm p-0 font-mono font-normal text-foreground underline decoration-muted-foreground/50" aria-label={label} title={label} aria-haspopup="dialog" onClick={() => changeDialog({ kind: 'detail', order: row })}>#{row.id}</Button>
          } },
          { id: 'out_trade_no', label: text('orders.orderNumber'), render: (row) => row.out_trade_no || '—' },
          { id: 'pay_amount', label: text('orders.paidAmount'), render: (row) => {
            const bonus = row.bonus_amount ?? 0
            const credit = row.amount !== row.pay_amount || row.currency?.trim().toUpperCase() !== 'USD' || bonus > 0 ? balanceCreditLabel(row, text) : null
            return <div className="tabular-nums">
              <p><span className="whitespace-nowrap font-medium">{paymentAmount(row.pay_amount, row.currency, locale)}</span>{row.fee_rate > 0 && <> <span className="whitespace-nowrap text-xs text-muted-foreground">({text('orders.fee')} {formatPercent(row.fee_rate, locale)})</span></>}</p>
              {credit && <p className="text-xs text-muted-foreground">{credit} <span className="whitespace-nowrap">{amount(row.amount)}</span>{bonus > 0 && <> <span className="whitespace-nowrap">({text('orders.bonusIncluded', { amount: amount(bonus) })})</span></>}</p>}
            </div>
          } },
          { id: 'payment_type', label: text('orders.paymentMethod'), noWrap: true, render: (row) => methodLabel(row.payment_type) },
          { id: 'status', label: text('orders.status'), noWrap: true, render: (row) => <StatusBadge status={row.status} label={statusLabel(row.status)} /> },
          { id: 'created_at', label: text('orders.created'), noWrap: true, render: (row) => <time className="text-xs text-muted-foreground" dateTime={row.created_at}>{dateTime(row.created_at)}</time> },
          { id: 'actions', label: text('orders.actions'), showOnMobile: (row) => pending(row.status) || mayRefund(row), render: (row) => <div className="mr-auto flex flex-wrap items-center gap-1">
            {pending(row.status) && <OrderPaymentAction order={row} variant="ghost" />}
            {pending(row.status) && <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" disabled={orders.isPlaceholderData} onClick={() => changeDialog({ kind: 'cancel', order: row })}><X aria-hidden="true" />{text('orders.cancel')}</Button>}
            {mayRefund(row) && <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 text-xs" disabled={orders.isPlaceholderData} onClick={() => changeDialog({ kind: 'refund', order: row })}><DollarSign aria-hidden="true" />{text('orders.requestRefund')}</Button>}
          </div> },
        ]} />
        {data.total > 0 && <Pagination variant="split" label={text('orders.orderPagination')} page={data.page} pages={data.pages} total={data.total} pageSize={data.page_size ?? pageSize} busy={orders.isFetching} onChange={setPage} sizeOptions={{ value: pageSize, options: sizes, onChange: (value) => { setSize(value); setPage(1) } }} />}
      </>}</QueryResult>
    </>}
    {dialog?.kind === 'detail' && <PortalDialog key="order-detail" title={text('orders.order', { selected: dialog.order.id })} busy={update.isPending} onClose={() => changeDialog(null)}>
      <QueryResult query={detail}>{(order) => {
        const credit = balanceCreditLabel(order, text)
        return <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-3 text-sm"><div className="col-span-2"><dt className="text-muted-foreground">{text('orders.merchantOrderId')}</dt><dd className="break-all font-mono text-xs">{order.out_trade_no || '—'}</dd></div><div><dt className="text-muted-foreground">{text('orders.paymentAmount')}</dt><dd>{paymentAmount(order.pay_amount, order.currency, locale)}</dd></div>{credit && <div><dt className="text-muted-foreground">{credit}</dt><dd>{amount(order.amount)}</dd></div>}<div><dt className="text-muted-foreground">{text('orders.orderStatus')}</dt><dd><StatusBadge status={order.status} label={statusLabel(order.status)} /></dd></div><div><dt className="text-muted-foreground">{text('orders.paidAt')}</dt><dd>{dateTime(order.paid_at)}</dd></div><div><dt className="text-muted-foreground">{text('orders.payBefore')}</dt><dd>{dateTime(order.expires_at)}</dd></div>{order.refund_requested_at && <div><dt className="text-muted-foreground">{text('orders.refundRequested')}</dt><dd>{dateTime(order.refund_requested_at)}</dd></div>}{(order.refund_request_reason || order.refund_reason) && <div className="col-span-2"><dt className="text-muted-foreground">{text('orders.refundNote')}</dt><dd className="whitespace-pre-wrap break-words">{order.refund_request_reason || order.refund_reason}</dd></div>}</dl>
        {verificationError}
        <div className="flex flex-wrap justify-end gap-2">{pending(order.status) && <OrderPaymentAction order={order} onOpen={() => changeDialog(null)} />}{['PENDING', 'PAID', 'RECHARGING'].includes(order.status.toUpperCase()) && order.out_trade_no && <Button variant="outline" disabled={update.isPending} onClick={() => perform({ kind: 'verify', tradeNo: order.out_trade_no })}>{text('orders.checkPayment')}</Button>}{pending(order.status) && <Button variant="outline" disabled={update.isPending} onClick={() => changeDialog({ kind: 'cancel', order })}>{text('orders.cancelOrder')}</Button>}{mayRefund(order) && <Button variant="outline" disabled={update.isPending} onClick={() => changeDialog({ kind: 'refund', order })}>{text('orders.requestRefund')}</Button>}</div>
        </div>
      }}</QueryResult>
    </PortalDialog>}
    {dialog && dialog.kind !== 'detail' && <PortalDialog key="order-action" title={dialog.kind === 'refund' ? text('orders.requestRefund') : text('orders.cancelThisOrder')} description={`#${dialog.order.id} · ${dialog.order.out_trade_no}`} busy={update.isPending} onClose={() => changeDialog(null)}>
      <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (update.isPending) return; if (dialog.kind === 'cancel') perform({ kind: 'cancel', id: dialog.order.id }); else if (mayRefund(dialog.order) && refundReason.trim()) perform({ kind: 'refund', id: dialog.order.id, reason: refundReason.trim() }) }}>
        {dialog.kind === 'refund' ? <><p className="text-sm text-muted-foreground">{text('orders.creditedBalance')}: <strong className="text-foreground">{amount(dialog.order.amount)}</strong> · {text('orders.submittingARequestDoesNotIssue')}</p><Field label={text('orders.reasonForRefund')}><textarea required value={refundReason} onChange={(event) => setRefundReason(event.target.value)} rows={3} maxLength={500} className="w-full resize-y rounded-md border bg-background px-3 py-2" /></Field></> : <p className="text-sm text-muted-foreground">{text('orders.thisOrderCannotBePaidAfter')}</p>}
        {verificationError}
        <div className="flex justify-end gap-2"><Button variant="outline" disabled={update.isPending} onClick={() => changeDialog(null)}>{text('common.back')}</Button><Button type="submit" variant={dialog.kind === 'cancel' ? 'destructive' : 'default'} disabled={update.isPending || (dialog.kind === 'refund' && (!refundReason.trim() || !mayRefund(dialog.order)))}>{dialog.kind === 'refund' ? text('orders.submitRequest') : text('orders.confirmCancellation')}</Button></div>
      </form>
    </PortalDialog>}
  </section>
}

export default OrdersPage
