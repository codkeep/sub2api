import { Clock3 } from 'lucide-react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { PaymentLink } from '@/components/layout/PaymentDialog'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { BILLING_ORDERS_PATH } from '@/lib/billing-paths'
import { paymentSecondsLeft, readPaymentRecovery } from '@/lib/payment-recovery'
import { useAuthStore } from '@/stores/auth-store'
import { usePaymentStore } from '@/stores/payment-store'
import type { PaymentOrder } from '@/types'
import { paymentAmount, paymentDestination } from './payment-flow'

export function OrderPaymentAction({ order, onOpen, inline, variant = 'outline' }: {
  order: PaymentOrder; onOpen?: () => void; inline?: boolean; variant?: 'outline' | 'ghost';
}) {
  const { text } = usePortalPreferences()
  const userId = useAuthStore((state) => state.user?.id ?? null)
  const saved = usePaymentStore((state) => state.order)
  const current = saved?.result.order_id === order.id ? saved : undefined
  const restored = readPaymentRecovery(userId, order.id)
  const resumable = paymentSecondsLeft(order.expires_at) !== 0 && !!(order.can_resume_payment || current?.result.qr_code || current?.result.pay_url || current?.result.client_secret || current?.result.jsapi || current?.result.jsapi_payload || restored)
  const to = resumable && current ? paymentDestination(current.method, current.result) : `/payment/qrcode?order_id=${order.id}`
  const dedicated = inline && to.startsWith('/payment/qrcode')
  const destination = dedicated ? `/purchase/add-funds?tab=${order.order_type === 'subscription' ? 'subscription' : 'recharge'}&order_id=${order.id}` : to
  const label = text(resumable ? 'purchase.continuePayment' : 'purchase.pending.viewStatus')
  return <Button size="sm" variant={variant} asChild>{dedicated ? <Link to={destination} onClick={onOpen}>{label}</Link> : <PaymentLink to={destination} onClick={onOpen}>{label}</PaymentLink>}</Button>
}

export function PendingOrders({ items, inline, autoResume, onOpen }: { items: readonly PaymentOrder[]; inline?: boolean; autoResume?: boolean; onOpen?: () => void }) {
  const { locale, text } = usePortalPreferences()
  const [params] = useSearchParams()
  const userId = useAuthStore((state) => state.user?.id ?? null)
  const saved = usePaymentStore((state) => state.order)
  // Resume at most one payment. Never open another tab, create an order, or
  // offer a locally cached handoff without a current, still-payable order.
  if (inline && autoResume && params.get('resume') !== '0') {
    const recovered = readPaymentRecovery(userId)
    const payable = items.filter((order) => !!paymentSecondsLeft(order.expires_at))
    const active = payable.find(({ id }) => id === recovered?.result.order_id || (
      id === saved?.result.order_id && !saved.result.client_secret && (saved.result.qr_code || saved.result.pay_url)
    )) ?? payable.find((order) => order.can_resume_payment === true)
    if (active) {
      const next = new URLSearchParams(params)
      next.set('order_id', String(active.id))
      next.delete('result')
      return <Navigate to={`?${next}`} replace />
    }
  }
  return <section className="portal-billing-card portal-pending-orders space-y-2" aria-label={text('purchase.pending.title')}>
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="flex items-center gap-2 text-sm font-semibold"><Clock3 className="size-4 text-muted-foreground" aria-hidden="true" />{text('purchase.pending.title')}</h2><Button size="sm" variant="ghost" asChild><Link to={`${BILLING_ORDERS_PATH}?status=PENDING`}>{text('purchase.myOrders')}</Link></Button></div>
    {inline && <p className="text-xs text-muted-foreground">{text('purchase.pending.resolveFirst')}</p>}
    <ul className="divide-y divide-border">
      {items.slice(0, 3).map((order) => <li key={order.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 last:pb-0">
        <span className="min-w-0 break-words text-sm"><span className="font-medium">{text(order.order_type === 'subscription' ? 'purchase.subscription' : 'purchase.addFunds')}</span> <span className="text-xs tabular-nums text-muted-foreground">· #{order.id} · {paymentAmount(order.pay_amount, order.currency, locale)}</span></span>
        <OrderPaymentAction order={order} inline={inline} onOpen={onOpen} />
      </li>)}
    </ul>
  </section>
}
