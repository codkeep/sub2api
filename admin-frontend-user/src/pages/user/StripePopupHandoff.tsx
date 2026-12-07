import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { PaymentLink } from '@/components/layout/PaymentDialog'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'

const handshakeMs = 30_000
const ticketPattern = /^[a-f0-9]{32}$/
export type StripePopupOrder = { order_id: number; client_secret: string }

export function useStripePopupOrder(ticket: string | null, orderId: number) {
  const [session, setSession] = useState<{ ticket: string; order: StripePopupOrder }>()
  const [expired, setExpired] = useState('')
  useEffect(() => {
    if (!ticket || !ticketPattern.test(ticket) || orderId <= 0) return
    const parent = window.opener as Window | null
    if (!parent || parent.closed) return
    const handoffTicket = ticket
    const origin = window.location.origin
    function receive(event: MessageEvent) {
      const data = event.data
      if (event.origin !== origin || event.source !== parent || data?.type !== 'portal:stripe-init' || data.ticket !== handoffTicket || data.orderId !== orderId) return
      if (typeof data.clientSecret !== 'string' || !data.clientSecret) return
      parent?.postMessage({ type: 'portal:stripe-ack', ticket: handoffTicket, orderId }, origin)
      window.opener = null
      dispose()
      setSession({ ticket: handoffTicket, order: { order_id: orderId, client_secret: data.clientSecret } })
    }
    function ready() { parent?.postMessage({ type: 'portal:stripe-ready', ticket: handoffTicket, orderId }, origin) }
    function dispose() {
      window.removeEventListener('message', receive)
      window.clearTimeout(timeout)
      window.clearInterval(retry)
    }
    window.addEventListener('message', receive)
    const retry = window.setInterval(ready, 750)
    const timeout = window.setTimeout(() => { dispose(); setExpired(ticket) }, handshakeMs)
    ready()
    return dispose
  }, [orderId, ticket])
  const order = session && session.ticket === ticket && session.order.order_id === orderId ? session.order : undefined
  return { order, waiting: Boolean(ticket && ticketPattern.test(ticket) && orderId > 0 && expired !== ticket && !order && window.opener) }
}

export function StripePopupLauncher({ order }: { order: StripePopupOrder }) {
  const { text } = usePortalPreferences()
  const active = useRef<{ child: Window; dispose: () => void } | null>(null)
  const [status, setStatus] = useState<'idle' | 'opening' | 'open' | 'unavailable'>('idle')
  useEffect(() => () => { active.current?.dispose() }, [])
  function openPayment() {
    const current = active.current?.child
    if (current && !current.closed) { current.focus(); return }
    active.current?.dispose()
    const ticket = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')
    const origin = window.location.origin
    const url = new URL('/payment/stripe-popup', origin)
    url.search = new URLSearchParams({ order_id: String(order.order_id), handoff: ticket }).toString()
    const child = window.open(url.href, '_blank', 'popup,width=520,height=680')
    if (!child) { setStatus('unavailable'); return }
    setStatus('opening')
    let acknowledged = false
    function receive(event: MessageEvent) {
      const data = event.data
      if (event.origin !== origin || event.source !== child || data?.ticket !== ticket || data.orderId !== order.order_id) return
      if (data.type === 'portal:stripe-ready' && !acknowledged) child?.postMessage({ type: 'portal:stripe-init', ticket, orderId: order.order_id, clientSecret: order.client_secret }, origin)
      if (data.type === 'portal:stripe-ack') { acknowledged = true; window.clearTimeout(timeout); window.removeEventListener('message', receive); setStatus('open') }
    }
    function dispose() {
      window.removeEventListener('message', receive)
      window.clearTimeout(timeout)
      window.clearInterval(watch)
      if (!acknowledged && child && !child.closed) child.close()
      active.current = null
    }
    window.addEventListener('message', receive)
    const timeout = window.setTimeout(() => { dispose(); setStatus('unavailable') }, handshakeMs)
    const watch = window.setInterval(() => { if (child.closed) { dispose(); setStatus(acknowledged ? 'idle' : 'unavailable') } }, 1000)
    active.current = { child, dispose }
  }
  const launched = status === 'opening' || status === 'open'
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2"><Button onClick={openPayment}><ExternalLink aria-hidden="true" />{launched ? text('payment.popup.focusPaymentWindow') : text('payment.popup.openAlipayPaymentWindow')}</Button>{!launched && <Button variant="outline" asChild><PaymentLink to={`/payment/stripe?order_id=${order.order_id}`}>{text('payment.popup.payOnThisPage')}</PaymentLink></Button>}</div>
    <p className="text-sm text-muted-foreground" role="status">{status === 'unavailable' ? text('payment.popup.thePaymentWindowCouldNotOpen') : text('payment.popup.alipayOpensThroughStripePayOnly')}</p>
  </div>
}
