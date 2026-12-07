import type { MessageKey } from '@/i18n'
import { useTranslation } from '@/i18n/react'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import alipayIcon from '@/assets/payment/alipay.svg'
import wechatIcon from '@/assets/payment/wxpay.svg'
import type { Stripe, StripeElements } from '@stripe/stripe-js'
import { PageHeader } from '@/components/common/PageHeader'
import { PageState, errorText } from '@/components/common/PageState'
import { safeWebUrl, usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { paymentOrderId, paymentSecondsLeft, readPaymentRecovery } from '@/lib/payment-recovery'
import { BILLING_ORDERS_PATH } from '@/lib/billing-paths'
import { api, type PaymentOrderCreation, type WechatPaymentParameters } from '@/services/api'
import { usePanelMutation, usePanelQuery, useUserQueryContext } from '@/services/query-hooks'
import { usePaymentStore } from '@/stores/payment-store'
import { paymentLinkState, usePaymentNavigate } from '@/components/layout/payment-navigation'
import { CheckoutFrame } from './CheckoutFrame'
import { QueryResult } from './shared'
import { isAlipayMethod, isMobileCheckout, paymentAmount, providerResultPath, purchaseOptionsPath, resultPath } from './payment-flow'
import { StripePopupLauncher, useStripePopupOrder, type StripePopupOrder } from './StripePopupHandoff'

const isWechat = (method: string) => method === 'wxpay' || method === 'wxpay_direct'
const updates = ['orders', 'current-user', 'subscriptions', 'payment-result']
const safeImage = (image?: string) => image && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(image) ? image : ''

function QRImage({ value, brand }: { value: string; brand?: 'alipay' | 'wechat' }) {
  const text = useTranslation()
  const [result, setResult] = useState<{ source: string; image: string; failed?: boolean }>()
  const image = safeImage(value)
  useEffect(() => {
    if (image) return
    let live = true
    void import('qrcode').then((qr) => qr.toDataURL(value, { margin: 3, width: 512, errorCorrectionLevel: brand ? 'H' : 'M' })).then((data) => { if (live) setResult({ source: value, image: data }) }).catch(() => { if (live) setResult({ source: value, image: '', failed: true }) })
    return () => { live = false }
  }, [value, image, brand])
  const shown = image || (result?.source === value ? result.image : '')
  if (shown) return <div className="portal-payment-qr" data-brand={brand}>
    <img className="aspect-square w-full bg-white" src={shown} alt={text('payment.checkout.qrLabel')} />
    {brand && !image && <span className="portal-payment-qr-brand" aria-hidden="true"><img src={brand === 'alipay' ? alipayIcon : wechatIcon} alt="" /></span>}
  </div>
  return <p role="status" className="text-sm text-muted-foreground">{text(result?.source === value && result.failed ? 'payment.checkout.qrUnavailable' : 'payment.checkout.qrGenerating')}</p>
}

function AlipayAppCheckout({ code }: { code: string }) {
  const { text } = usePortalPreferences()
  const [status, setStatus] = useState<'idle' | 'opening' | 'returned' | 'fallback'>('idle')
  const [showQR, setShowQR] = useState(false)
  const timer = useRef<number | undefined>(undefined)
  const attempted = useRef(false)
  const seenHidden = useRef(false)
  useEffect(() => {
    const visibility = () => {
      if (!attempted.current) return
      if (document.hidden) { seenHidden.current = true; window.clearTimeout(timer.current) }
      else if (seenHidden.current) { setStatus('returned'); attempted.current = false }
    }
    document.addEventListener('visibilitychange', visibility)
    return () => { document.removeEventListener('visibilitychange', visibility); window.clearTimeout(timer.current) }
  }, [])
  const qrUrl = safeWebUrl(code)
  function launch() {
    if (!qrUrl?.startsWith('https:')) { setStatus('fallback'); setShowQR(true); return }
    window.clearTimeout(timer.current)
    attempted.current = true
    seenHidden.current = false
    setStatus('opening')
    const fallback = () => { if (!document.hidden) { attempted.current = false; setStatus('fallback'); setShowQR(true) } }
    timer.current = window.setTimeout(fallback, /MicroMessenger|MQQBrowser|\bQQ\//i.test(navigator.userAgent) ? 400 : 2400)
    try { window.location.assign(`alipays://platformapi/startapp?saId=10000007&qrcode=${encodeURIComponent(qrUrl)}`) }
    catch { window.clearTimeout(timer.current); fallback() }
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap justify-center gap-2">{qrUrl?.startsWith('https:') && <Button disabled={status === 'opening'} onClick={launch}>{status === 'opening' ? text('payment.checkout.openingAlipay') : text('payment.checkout.openInTheAlipayApp')}</Button>}<Button variant="outline" onClick={() => setShowQR((value) => !value)}>{showQR ? text('payment.checkout.hideQrCode') : text('payment.checkout.showPaymentQrCode')}</Button></div>
    {status === 'fallback' && <p className="text-sm text-muted-foreground" role="status">{text('payment.checkout.alipayCouldNotOpenScanThe')}</p>}
    {status === 'returned' && <p className="text-sm text-muted-foreground" role="status">{text('payment.checkout.backInThePortalOrderStatus')}</p>}
    {showQR && <ScanPayment code={code} method="alipay" />}
  </div>
}

type WechatBridge = { invoke: (method: string, payload: WechatPaymentParameters, callback: (result: { err_msg?: string }) => void) => void }
function wechatBridge() { return (window as Window & { WeixinJSBridge?: WechatBridge }).WeixinJSBridge }

function WechatButton({ payload, onComplete }: { payload: WechatPaymentParameters; onComplete: () => void }) {
  const text = useTranslation()
  const [ready, setReady] = useState(() => Boolean(wechatBridge()))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<MessageKey>()
  useEffect(() => {
    const handle = () => setReady(Boolean(wechatBridge()))
    document.addEventListener('WeixinJSBridgeReady', handle)
    handle()
    return () => document.removeEventListener('WeixinJSBridgeReady', handle)
  }, [])
  return <div className="space-y-2"><Button disabled={!ready || busy} onClick={() => {
    const bridge = wechatBridge()
    if (!bridge || busy) return
    setBusy(true); setError(undefined)
    try {
      bridge.invoke('getBrandWCPayRequest', payload, (result) => {
        setBusy(false)
        if (result.err_msg?.endsWith(':ok')) onComplete()
        else setError(result.err_msg?.endsWith(':cancel') ? 'payment.checkout.wechatCancelled' : 'payment.checkout.wechatNotConfirmed')
      })
    } catch { setBusy(false); setError('payment.checkout.wechatLaunchFailed') }
  }}>{busy ? text('payment.checkout.wechatPending') : text('payment.checkout.openWechat')}</Button>{!ready && <p className="text-sm text-muted-foreground">{text('payment.checkout.openInWechat')}</p>}{error && <p className="text-sm text-destructive" role="alert">{text(error)}</p>}</div>
}

function StripeCheckout({ result, method }: { result: Pick<PaymentOrderCreation, 'order_id' | 'client_secret'>; method: string }) {
  const { dark, locale, text } = usePortalPreferences()
  const config = usePanelQuery('checkout', ['config'], api.payment.config)
  const publicKey = config.data?.stripe_publishable_key
  const clientSecret = result.client_secret || ''
  const host = useRef<HTMLDivElement>(null)
  const gateway = useRef<{ stripe: Stripe; elements?: StripeElements } | null>(null)
  const [ready, setReady] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ key: MessageKey } | { cause: unknown }>()
  const [qr, setQr] = useState('')
  const paymentMethod = isAlipayMethod(method) ? 'alipay' : method === 'wxpay' || method === 'wxpay_direct' ? 'wechat' : 'card'
  const context = `${publicKey}:${locale}:${dark}`
  const navigate = usePaymentNavigate()
  const returnUrl = new URL(resultPath(result.order_id), window.location.origin).href
  useEffect(() => {
    if (!publicKey || !clientSecret || !host.current) return
    let live = true
    let destroy: (() => void) | undefined
    const node = host.current
    void import('@stripe/stripe-js/pure').then(({ loadStripe }) => loadStripe(publicKey)).then((stripe) => {
      if (!live) return
      if (!stripe) { setError({ key: 'payment.checkout.stripeUnavailable' }); return }
      if (paymentMethod !== 'card') { gateway.current = { stripe }; setReady(context); return }
      const elements = stripe.elements({ clientSecret, locale: locale === 'zh' ? 'zh' : 'en', appearance: { theme: dark ? 'night' : 'stripe', variables: { borderRadius: '8px' } } })
      const element = elements.create('payment', { layout: 'tabs' })
      destroy = () => element.destroy()
      element.on('ready', () => { if (live) setReady(context) })
      element.on('loaderror', () => { if (live) setError({ key: 'payment.checkout.stripeFormFailed' }) })
      gateway.current = { stripe, elements }
      element.mount(node)
    }).catch(() => { if (live) setError({ key: 'payment.checkout.stripeLoadFailed' }) })
    return () => { live = false; gateway.current = null; destroy?.() }
  }, [clientSecret, context, dark, locale, paymentMethod, publicKey])
  return <form className="space-y-4" onSubmit={async (event) => {
    event.preventDefault()
    const active = gateway.current
    if (!active || busy || ready !== context) return
    setBusy(true); setError(undefined)
    try {
      if (paymentMethod === 'alipay') {
        const response = await active.stripe.confirmAlipayPayment(clientSecret, { return_url: returnUrl })
        if (response.error) throw response.error
        if (response.paymentIntent?.status === 'succeeded' || response.paymentIntent?.status === 'processing') navigate(resultPath(result.order_id))
      } else if (paymentMethod === 'wechat') {
        // Keep the legacy mobile-web option at the SDK boundary; Stripe.js types only expose 'web'.
        type WechatOptions = { payment_method_options: { wechat_pay: { client: 'web' | 'mobile_web' } } }
        const confirm = active.stripe.confirmWechatPayPayment.bind(active.stripe) as (secret: string, options: WechatOptions) => ReturnType<Stripe['confirmWechatPayPayment']>
        const response = await confirm(clientSecret, { payment_method_options: { wechat_pay: { client: isMobileCheckout() ? 'mobile_web' : 'web' } } })
        if (response.error) throw response.error
        const image = safeImage(response.paymentIntent?.next_action?.wechat_pay_display_qr_code?.image_data_url)
        if (image) setQr(image)
        else if (response.paymentIntent?.status === 'succeeded') navigate(resultPath(result.order_id))
        else setError({ key: 'payment.checkout.stripeNotConfirmed' })
      } else if (active.elements) {
        const response = await active.stripe.confirmPayment({ elements: active.elements, confirmParams: { return_url: returnUrl }, redirect: 'if_required' })
        if (response.error) throw response.error
        navigate(resultPath(result.order_id))
      }
    } catch (reason) { setError({ cause: reason }) }
    finally { setBusy(false) }
  }}>
    <div ref={host} className={paymentMethod === 'card' ? 'min-h-12' : 'hidden'} />
    {qr ? <QRImage value={qr} /> : <Button type="submit" disabled={ready !== context || busy}>{busy ? text('payment.checkout.submitting') : text('payment.checkout.payWithStripe')}</Button>}
    {config.isSuccess && !publicKey && <p role="alert" className="text-sm text-destructive">{text('payment.checkout.stripeNotConfigured')}</p>}
    {config.error && <p role="alert" className="text-sm text-destructive">{errorText(config.error)}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{'key' in error ? text(error.key) : errorText(error.cause, text)}</p>}
  </form>
}

function AirwallexCheckout({ result }: { result: PaymentOrderCreation }) {
  const { locale, text } = usePortalPreferences()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <div className="space-y-2"><Button disabled={busy} onClick={async () => {
    if (!result.intent_id || !result.client_secret || busy) return
    setBusy(true); setError('')
    try {
      const sdk = await import('@airwallex/components-sdk')
      const { payments } = await sdk.init({ env: result.payment_env === 'prod' ? 'prod' : 'demo', locale: locale === 'zh' ? 'zh' : 'en', enabledElements: ['payments'] })
      if (!payments) throw new Error(text('payment.checkout.airwallexUnavailable'))
      const next = payments.redirectToCheckout({ intent_id: result.intent_id, client_secret: result.client_secret, currency: result.currency || 'CNY', country_code: result.country_code || 'CN', successUrl: new URL(providerResultPath(result), window.location.origin).href })
      if (typeof next === 'string' && next) {
        const url = safeWebUrl(next)
        if (!url) throw new Error(text('payment.checkout.invalidProviderUrl'))
        window.location.assign(url)
      }
    } catch (reason) { setError(errorText(reason)); setBusy(false) }
  }}>{busy ? text('payment.checkout.openingAirwallex') : text('payment.checkout.payWithAirwallex')}</Button>{error && <p className="text-sm text-destructive" role="alert">{error}</p>}</div>
}

function ScanPayment({ code, method, payUrl }: { code: string; method: string; payUrl?: string }) {
  const text = useTranslation()
  const brand = isAlipayMethod(method) ? 'alipay' : isWechat(method) ? 'wechat' : undefined
  return <div className="flex min-w-0 flex-col items-center gap-4 text-center">
    <h2 className="text-lg font-semibold">{text(brand === 'alipay' ? 'payment.checkout.scanAlipay' : brand === 'wechat' ? 'payment.checkout.scanWechat' : 'payment.checkout.scanTitle')}</h2>
    <QRImage value={code} brand={brand} />
    <p className="text-sm text-muted-foreground">{text(brand === 'alipay' ? 'payment.checkout.scanAlipayHint' : brand === 'wechat' ? 'payment.checkout.scanWechatHint' : 'payment.checkout.scanHint')}</p>
    {payUrl && <ProviderLink url={payUrl} />}
  </div>
}

function ProviderLink({ url }: { url: string }) {
  const text = useTranslation()
  return <Button variant="outline" asChild><a href={url} target="_blank" rel="noopener noreferrer">{text('payment.checkout.openProvider')}</a></Button>
}

function useRemainingSeconds(deadline?: string) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!deadline) return
    let timer: number
    const tick = () => {
      const time = Date.now()
      setNow(time)
      window.clearTimeout(timer)
      if (paymentSecondsLeft(deadline, time)) timer = window.setTimeout(tick, 500)
    }
    timer = window.setTimeout(tick, 0)
    document.addEventListener('visibilitychange', tick)
    return () => { window.clearTimeout(timer); document.removeEventListener('visibilitychange', tick) }
  }, [deadline])
  return paymentSecondsLeft(deadline, now)
}

export default function PaymentCheckoutPage({ inline = false }: { inline?: boolean }) {
  const [params] = useSearchParams()
  const id = paymentOrderId(params.get('order_id'))
  return <PaymentCheckout key={id} id={id} inline={inline} />
}

function PaymentCheckout({ id, inline }: { id: number; inline: boolean }) {
  const { locale, text } = usePortalPreferences()
  const context = useUserQueryContext()
  const location = useLocation()
  const pathname = location.pathname.toLowerCase().replace(/\/+$/, '')
  const [params] = useSearchParams()
  const saved = usePaymentStore((state) => state.order)
  const creation = saved && (saved.result.order_id === id || (!id && saved.result.result_type === 'oauth_required')) ? saved.result : undefined
  const recovery = creation ? undefined : readPaymentRecovery(context.userId, id)
  const ticket = pathname === '/payment/stripe-popup' ? params.get('handoff') : null
  const popup = useStripePopupOrder(ticket, id)
  const order = usePanelQuery('orders', ['detail', id], (signal) => api.order(id, signal), {
    enabled: id > 0,
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: (value) => (!value || value.status.toUpperCase() === 'PENDING') ? 3000 : false,
  })
  const verify = usePanelMutation(({ tradeNo }: { tradeNo: string; manual: boolean }) => api.payment.verifyOrder(tradeNo), updates)
  const cancel = usePanelMutation(api.payment.cancelOrder, updates)
  const data = order.data
  const verified = verify.data
  // A fresh provider result can settle an order before the periodic read catches up.
  const status = (verified && verified.id === id && verified.status.toUpperCase() !== 'PENDING' ? verified.status : data?.status)?.toUpperCase()
  const initialReadReady = order.isFetchedAfterMount && !order.isError
  const pending = initialReadReady && status === 'PENDING'
  const remaining = useRemainingSeconds(pending ? data?.expires_at : undefined)
  const expired = remaining === 0
  const tradeNo = data?.out_trade_no || creation?.out_trade_no
  const method = data?.payment_type || creation?.payment_type || saved?.method || recovery?.method || (popup.order ? 'alipay' : '')
  // Prefer the stored provider handoff from the authenticated order. Session
  // recovery is still useful on older backends and for provider SDK flows.
  const qrCode = data?.qr_code || creation?.qr_code || recovery?.result.qr_code
  const payUrl = safeWebUrl(data?.pay_url) || safeWebUrl(creation?.pay_url) || safeWebUrl(recovery?.result.pay_url) || undefined
  const oauthUrl = safeWebUrl(creation?.oauth?.authorize_url, true)
  const jsapi = creation?.jsapi ?? creation?.jsapi_payload
  const popupOrder: StripePopupOrder | undefined = creation?.client_secret && id > 0 ? { order_id: id, client_secret: creation.client_secret } : undefined
  const alipayApp = isAlipayMethod(method) && (creation?.alipay_mobile_precreate_deep_link || recovery?.result.alipay_mobile_precreate_deep_link) && isMobileCheckout() && qrCode
  const goResult = inline ? `${pathname}?${new URLSearchParams({ ...Object.fromEntries(params), result: '1' })}` : resultPath(id)
  const autoVerify = useRef({ attempts: 0, last: 0 })
  const { mutate: check, isPending: verifying } = verify
  const { isPending: cancelling } = cancel
  useEffect(() => {
    if (!pending || expired || !tradeNo || !(isAlipayMethod(method) || isWechat(method)) || (!qrCode && !payUrl && !jsapi)
      || verifying || cancelling || document.hidden) return
    const now = Date.now()
    // Same fallback cadence as the legacy scan flow; upstream verification is not a 3s poll.
    if (autoVerify.current.attempts >= 6 || now - autoVerify.current.last < 15_000) return
    autoVerify.current.attempts++
    autoVerify.current.last = now
    check({ tradeNo, manual: false })
  }, [pending, expired, method, tradeNo, qrCode, payUrl, jsapi, verifying, cancelling, check, order.dataUpdatedAt])

  const manualVerify = () => {
    if (tradeNo && !verifying && !cancelling) check({ tradeNo, manual: true }, { onSettled: () => { void order.refetch() } })
  }
  if (id > 0 && initialReadReady && status && status !== 'PENDING') return <Navigate replace to={goResult} state={inline ? undefined : paymentLinkState(location)} />
  if (id > 0 && ['cancelled', 'already_paid'].includes(cancel.data?.message || '')) return <Navigate replace to={goResult} state={inline ? undefined : paymentLinkState(location)} />
  const ordersLink = <Button variant="ghost" size="sm" asChild><Link to={BILLING_ORDERS_PATH}>{text('payment.checkout.viewOrders')}</Link></Button>
  const backToPurchase = inline && <Button asChild variant="secondary" size="sm"><Link replace to={purchaseOptionsPath(params)}><ArrowLeft aria-hidden="true" />{text('payment.checkout.backToPurchase')}</Link></Button>
  const content = <div className="space-y-4">
    {inline && <PageHeader title={text('payment.checkout.title')} actions={backToPurchase} />}
    {!id ? <>
      <PageHeader title={text('payment.checkout.title')} description={text('payment.checkout.description')} />
      {oauthUrl ? <div className="portal-billing-card"><Button asChild><a href={oauthUrl} referrerPolicy="no-referrer">{text('payment.checkout.resumeWechatAuthorization')}</a></Button></div>
        : <PageState title={text('payment.checkout.sessionMissing')} description={text('payment.checkout.checkExistingOrder')} action={ordersLink} />}
    </> : <QueryResult query={order}>{(orderData) => !pending ? <PageState loading /> : <div className={inline ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]' : 'space-y-4'}>
      <section className="portal-billing-card portal-payment-scan min-w-0" aria-label={text('payment.checkout.title')}>
        {remaining === 0 ? <><h2 className="text-lg font-semibold">{text('payment.checkout.deadlineReached')}</h2><p className="mt-2 text-sm text-muted-foreground">{text('payment.checkout.deadlineReachedHint')}</p></>
          : oauthUrl ? <Button asChild><a href={oauthUrl} referrerPolicy="no-referrer">{text('payment.checkout.resumeWechatAuthorization')}</a></Button>
          : jsapi ? <WechatButton payload={jsapi} onComplete={manualVerify} />
          : creation?.client_secret && method === 'airwallex' && creation.intent_id ? <AirwallexCheckout key={id} result={creation} />
          : popupOrder && pathname === '/payment/stripe-popup' && !ticket ? <StripePopupLauncher key={id} order={popupOrder} />
          : creation?.client_secret && pathname === '/payment/stripe' ? <StripeCheckout key={id} result={creation} method={method} />
          : popup.order ? <StripeCheckout key={id} result={popup.order} method="alipay" />
          : alipayApp ? <AlipayAppCheckout key={id} code={alipayApp} />
          : qrCode ? <ScanPayment code={qrCode} method={method} payUrl={payUrl} />
          : <><h2 className="text-lg font-semibold">{text('payment.checkout.title')}</h2><p className="my-3 text-sm text-muted-foreground">{text(payUrl ? 'payment.checkout.completeWithProvider' : popup.waiting ? 'payment.checkout.connectingOriginalTab' : creation ? 'payment.checkout.providerNotAvailable' : 'payment.checkout.sessionEnded')}</p>{payUrl && <ProviderLink url={payUrl} />}</>}
      </section>
      <div className="min-w-0 space-y-4">
        <section className="portal-billing-card portal-payment-countdown text-center">
          {inline && <div className="mb-4 space-y-1 border-b border-border pb-4">
            <p className="text-xs text-muted-foreground">#{orderData.id} · {text(orderData.order_type === 'subscription' ? 'purchase.subscription' : 'purchase.addFunds')}</p>
            <p className="text-xs text-muted-foreground">{text('payment.checkout.paymentAmount')}</p>
            <p className="break-words text-2xl font-bold tabular-nums tracking-tight">{paymentAmount(orderData.pay_amount, orderData.currency, locale)}</p>
          </div>}
          <p className="text-sm text-muted-foreground">{text('payment.checkout.timeRemaining')}</p>
          <p role="timer" className="mt-0.5 text-2xl font-bold tabular-nums tracking-tight">{remaining == null ? '—' : `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(remaining % 60).padStart(2, '0')}`}</p>
          <p className="mt-0.5 text-xs text-muted-foreground" role="status">{text(remaining === 0 ? 'payment.checkout.checkingExpiry' : 'payment.checkout.waitingForPayment')}</p>
        </section>
        <Button className="h-11 w-full rounded-xl" variant="secondary" disabled={cancelling || remaining === 0 || (verifying && verify.variables?.manual)} onClick={() => cancel.mutate(id, { onError: () => { void order.refetch() } })}>{cancelling ? text('payment.checkout.cancelling') : text('orders.cancelOrder')}</Button>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-1 text-xs text-muted-foreground">
          {!inline && <span className="min-w-0 break-words">#{orderData.id} · {paymentAmount(orderData.pay_amount, orderData.currency, locale)}</span>}
          <div className="flex flex-wrap items-center gap-1">
            {tradeNo && <Button variant="ghost" size="sm" disabled={cancelling || verifying} onClick={manualVerify}>{text('payment.checkout.checkPaymentResult')}</Button>}
            {ordersLink}
          </div>
        </div>
        {(cancel.error || (verify.variables?.manual && verify.error)) && <p role="alert" className="text-sm text-destructive">{errorText(cancel.error || verify.error)}</p>}
      </div>
    </div>}</QueryResult>}
  </div>
  return inline ? content : <CheckoutFrame>{content}</CheckoutFrame>
}
