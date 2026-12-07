import { GroupLabel } from '@/components/common/GroupLabel'
import type { MessageKey } from '@/i18n'
import { formatPercent } from '@/lib/number-format'
import { ArrowLeft, ChevronRight, CircleHelp, CreditCard, Plus, ReceiptText, Sparkles, Ticket, UserRound } from 'lucide-react'
import { lazy, useRef, useState, type ReactNode } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import airwallexIcon from '@/assets/payment/airwallex.svg'
import alipayIcon from '@/assets/payment/alipay.svg'
import paymentIcon from '@/assets/payment/payment.svg'
import stripeIcon from '@/assets/payment/stripe.svg'
import wechatIcon from '@/assets/payment/wxpay.svg'
import MarkdownDocument from '@/components/common/MarkdownDocument'
import { PageHeader } from '@/components/common/PageHeader'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { PageState, errorText } from '@/components/common/PageState'
import { PortalDialog } from '@/components/common/PortalDialog'
import { BILLING_RECHARGE_TRIGGER_ID, usePaymentNavigate } from '@/components/layout/payment-navigation'
import { usePortalPreferences } from '@/components/layout/portal'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { paymentOrderId, savePaymentRecovery } from '@/lib/payment-recovery'
import { BILLING_ORDERS_PATH } from '@/lib/billing-paths'
import { DialogClose } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { api, type CheckoutInfo, type CreatePaymentOrder, type PaymentOrderCreation } from '@/services/api'
import { useActiveSubscriptionsQuery, useCurrentUserQuery, usePanelMutation, usePanelQuery, usePublicSettingsQuery, useRedeemMutation, useUserQueryContext } from '@/services/query-hooks'
import { usePaymentStore } from '@/stores/payment-store'
import { count, dateTime, safeHttpUrl } from './shared'
import { availableCheckoutModes, isAlipayMethod, isMobileCheckout, paymentAmount, paymentDestination, paymentFractionDigits, paymentMethodAcceptsQuote, paymentMethodOptions, quotePayment, type CheckoutMode } from './payment-flow'
import { quickstartKeyId, quickstartSetupPath } from './key-quickstart'
import { SubscriptionCheckoutOptions, SubscriptionGuide, SubscriptionPlanCard } from './SubscriptionCheckoutOptions'
import { PendingOrders } from './PendingOrders'

const InlineCheckout = lazy(() => import('./PaymentCheckoutPage'))
const InlinePaymentResult = lazy(() => import('./PaymentResultPage'))

const methodsDisplay: Record<string, MessageKey> = { alipay: 'payment.method.alipay', wxpay: 'payment.method.wxpay', stripe: 'payment.method.stripe', airwallex: 'payment.method.airwallex', easypay: 'payment.method.easypay' }
const methodIcons = new Map([['alipay', alipayIcon], ['wxpay', wechatIcon], ['stripe', stripeIcon], ['airwallex', airwallexIcon]])
const rechargePresets = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000]

export function BillingPage() {
  const { text } = usePortalPreferences()
  const [params] = useSearchParams()
  const settings = usePublicSettingsQuery()
  const [checkoutOpen, setCheckoutOpen] = useState(false)
  if (['subscription', 'recharge'].includes(params.get('tab') || '') || params.has('order_id') || params.has('wechat_resume_token') || params.has('openid')) return <Navigate to={`${params.has('order_id') ? '/payment/qrcode' : '/purchase/add-funds'}?${params}`} replace />
  const paymentEnabled = !settings.isPending && !settings.isPlaceholderData && settings.data?.payment_enabled !== false
  const modes = availableCheckoutModes(settings.data)
  const initialMode = modes[0]
  const actionLabel = modes.length > 1 ? text('purchase.rechargeAndSubscription') : initialMode === 'subscription' ? text('purchase.explorePlans') : text('purchase.addFunds')
  return <div className="space-y-5">
    <BillingSummary balanceAction={paymentEnabled && initialMode && <Button id={BILLING_RECHARGE_TRIGGER_ID} type="button" size="sm" aria-haspopup="dialog" onClick={() => setCheckoutOpen(true)}><Plus aria-hidden="true" />{actionLabel}</Button>} />
    <PurchaseCheckout dialog={{ open: checkoutOpen, initialMode, onClose: () => setCheckoutOpen(false) }} />
    {paymentEnabled && settings.data?.contact_info && <aside className="portal-callout flex gap-3 rounded-xl p-4"><CircleHelp className="mt-0.5 size-4 shrink-0" aria-hidden="true" /><div className="min-w-0"><p className="font-medium">{text('purchase.needHelpWithBilling')}</p><p className="mt-1 whitespace-pre-wrap break-words text-xs text-muted-foreground">{settings.data.contact_info}</p></div></aside>}
  </div>
}

function BillingSummary({ balanceAction }: { balanceAction?: ReactNode }) {
  const { locale, text } = usePortalPreferences()
  const user = useCurrentUserQuery()
  const redeem = useRedeemMutation()
  return <div className="grid items-stretch gap-3 sm:grid-cols-2">
    <section className="portal-billing-card flex flex-wrap items-end justify-between gap-3" aria-label={text('purchase.accountBalance')}>
      <div><p className="text-xs text-muted-foreground">{text('purchase.balance')}</p><p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{paymentAmount(user.data?.balance, 'USD', locale)}</p></div>
      {balanceAction}
    </section>
    <form className="portal-billing-card flex flex-col justify-center gap-2" onSubmit={(event) => {
      event.preventDefault()
      const form = event.currentTarget
      const code = String(new FormData(form).get('code') || '').trim()
      if (code && !redeem.isPending) redeem.mutate(code, { onSuccess: () => form.reset() })
    }}>
      <label className="block text-xs text-muted-foreground" htmlFor="billing-code">{text('purchase.redeemCode')}</label>
      <div className="flex items-center gap-2">
        <span className="relative min-w-0 flex-1"><Ticket className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" /><Input className="h-9 rounded-full border-transparent bg-secondary pl-8 shadow-none" id="billing-code" name="code" autoComplete="off" readOnly={redeem.isPending} required placeholder={text('purchase.enterACode')} /></span>
        <Button type="submit" variant="ghost" size="sm" className="bg-popover" disabled={redeem.isPending}>{redeem.isPending ? text('purchase.applying') : text('purchase.apply')}</Button>
      </div>
      {redeem.error && <p className="text-xs text-destructive" role="alert">{errorText(redeem.error)}</p>}
      {redeem.isSuccess && <p className="text-xs" role="status">{text('purchase.codeRedeemed')}</p>}
    </form>
  </div>
}

export default function PurchasePage() {
  const [params] = useSearchParams()
  if (paymentOrderId(params.get('order_id'))) return params.get('result') === '1' ? <InlinePaymentResult inline /> : <InlineCheckout inline />
  return <PurchaseCheckout />
}

function PurchaseCheckout({ dialog }: { dialog?: { open: boolean; initialMode?: CheckoutMode; onClose: () => void } }) {
  const { locale, text } = usePortalPreferences()
  const settings = usePublicSettingsQuery()
  const settingsLoading = settings.isPending || settings.isPlaceholderData
  const paymentsDisabled = settings.data?.payment_enabled === false
  const [params, setParams] = useSearchParams()
  const context = useUserQueryContext()
  const [dialogMode, setDialogMode] = useState<CheckoutMode>()
  const subscriptionLink = !dialog && params.get('tab') === 'subscription'
  const subscriptionUnavailable = subscriptionLink && settings.data?.subscription_enabled === false
  const checkoutEnabled = (dialog?.open ?? true) && !settingsLoading && !paymentsDisabled && !subscriptionUnavailable
  const pending = usePanelQuery('orders', ['pending-checkout'], (signal) => api.orders({ page: 1, page_size: 20, status: 'PENDING' }, signal), { enabled: checkoutEnabled, staleTime: 0 })
  const pendingOrders = pending.data?.items.filter((order) => order.status.toUpperCase() === 'PENDING') ?? []
  // Reopening checkout must not offer new orders based on a cached empty list.
  const pendingReady = checkoutEnabled && pending.isSuccess && pending.fetchStatus === 'idle'
  const hasPendingOrders = pendingReady && pendingOrders.length > 0
  const canStartOrder = pendingReady && !hasPendingOrders
  const checkout = usePanelQuery('checkout', [], api.payment.checkout, { enabled: checkoutEnabled })
  const modes = availableCheckoutModes(settings.data, checkout.data)
  const requestedMode: CheckoutMode = dialog ? dialogMode ?? dialog.initialMode ?? 'recharge' : subscriptionLink ? 'subscription' : 'recharge'
  const mode = modes.includes(requestedMode) ? requestedMode : modes[0]
  const buyingPlan = mode === 'subscription'
  const renewal = subscriptionLink && params.has('group')
  const renewalGroup = renewal ? quickstartKeyId(params.get('group')) : undefined
  const active = useActiveSubscriptionsQuery(checkoutEnabled && modes.includes('subscription'))
  const user = useCurrentUserQuery(checkoutEnabled)
  const accountName = user.data?.username || user.data?.email?.split('@')[0] || '—'
  const navigate = usePaymentNavigate()
  const draft = usePaymentStore((state) => state.draft)
  const setDraft = usePaymentStore((state) => state.setDraft)
  const remember = usePaymentStore((state) => state.setOrder)
  const callbackResume = usePaymentStore((state) => state.wechatResume)
  const setWechatResume = usePaymentStore((state) => state.setWechatResume)
  const [planChoice, setPlanChoice] = useState<{ scope: number | undefined; id: number }>()
  const plans = (checkout.data?.plans ?? []).filter((plan) => plan.for_sale !== false && (!renewal || plan.group_id === renewalGroup))
  const chosenPlan = planChoice?.scope === renewalGroup ? planChoice?.id : undefined
  const plan = buyingPlan ? plans.find((item) => item.id === chosenPlan) ?? (chosenPlan == null && renewal && plans.length === 1 ? plans[0] : undefined) : undefined
  const activeGroups = new Set((active.data ?? []).map(({ group_id }) => Number(group_id)))
  const choosePlan = (id: number) => { create.reset(); setPlanChoice({ scope: renewalGroup, id }) }
  const runOrderSubmission = useOrderSubmissionLock()
  const create = usePanelMutation(api.payment.createOrder, ['orders'])
  const orderError = create.error
  const orderErrorReason = orderError && 'reason' in orderError ? orderError.reason : undefined
  const pendingLimit = orderErrorReason === 'TOO_MANY_PENDING'
  const orderErrorNotice = orderError && <div className="space-y-2 text-sm" role="alert">
    <p className="text-destructive">{orderErrorReason === 'LOCAL_PREVIEW_ORDER_DISABLED'
      ? text('purchase.ordersAreDisabledInThisPreview')
      : pendingLimit
        ? text('purchase.youHaveReachedThePendingOrder')
        : errorText(orderError)}</p>
    {pendingLimit && <Link to={BILLING_ORDERS_PATH} className="underline underline-offset-4">{text('purchase.goToMyOrders')}</Link>}
  </div>
  const dismissCheckout = () => {
    create.reset()
    setPlanChoice(undefined)
    setDialogMode(undefined)
    dialog?.onClose()
  }
  const selectTab = (name: string) => {
    if ((name !== 'recharge' && name !== 'subscription') || name === mode || create.isPending) return
    setPlanChoice(undefined)
    create.reset()
    if (dialog) {
      setDialogMode(name)
    } else {
      const next = new URLSearchParams(params)
      next.set('tab', name)
      if (name === 'recharge') next.delete('group')
      setParams(next, { replace: true })
    }
  }
  const openPayment = (destination: string) => {
    // Release the checkout focus trap before handing off to the payment route dialog.
    dialog?.onClose()
    navigate(destination)
  }
  const continueOrder = (method: string, result: PaymentOrderCreation) => {
    const destination = paymentDestination(method, result)
    remember({ method, result })
    savePaymentRecovery(context.userId, method, result)
    if (!dialog && result.order_id > 0 && destination.startsWith('/payment/qrcode?')) {
      const next = new URLSearchParams(params)
      next.set('tab', mode ?? 'recharge')
      next.set('order_id', String(result.order_id))
      next.delete('result')
      setParams(next)
    } else openPayment(destination)
  }
  function submit(payload: CreatePaymentOrder) {
    const wechatResume = !!(payload.wechat_resume_token || payload.openid)
    if (settingsLoading || paymentsDisabled || (!wechatResume && !canStartOrder)) return
    // Per-call success only opens checkout while this page is still mounted.
    runOrderSubmission(() => create.mutateAsync(payload, {
      onSuccess: (result) => { setWechatResume(null); continueOrder(payload.payment_type, result) },
      onError: (error) => {
        if (!wechatResume && 'reason' in error && error.reason === 'TOO_MANY_PENDING') void pending.refetch()
      },
    }))
  }
  if (dialog && !dialog.open) return null
  const resumeToken = callbackResume?.token || ''
  const openid = callbackResume?.openid || ''
  if (!dialog && !settingsLoading && !paymentsDisabled && (resumeToken || openid)) {
    const plan = Number(callbackResume?.planId) || undefined
    return <div className="space-y-5"><PageHeader title={text('purchase.continueWithWechatPay')} description={text('purchase.wechatAuthorizationIsCompleteConfirmTo')} /><Button disabled={create.isPending} onClick={() => submit({ amount: resumeToken ? 0 : Number(callbackResume?.amount || 0), order_type: plan ? 'subscription' : 'balance', plan_id: plan, payment_type: 'wxpay', payment_source: 'wechat_in_app_resume', return_url: new URL('/payment/result', window.location.origin).href, is_mobile: true, wechat_resume_token: resumeToken || undefined, openid: resumeToken ? undefined : openid })}>{create.isPending ? text('purchase.creatingOrder') : text('purchase.continueToPayment')}</Button><Button variant="ghost" asChild onClick={() => setWechatResume(null)}><Link to="/purchase">{text('purchase.backToBilling')}</Link></Button>{orderErrorNotice}</div>
  }
  const keyId = params.get('from') === 'quickstart' ? quickstartKeyId(params.get('key_id')) : undefined
  const backPath = renewal ? '/subscriptions' : keyId ? quickstartSetupPath(keyId) : '/purchase'
  const backText = renewal ? text('purchase.backToSubscriptions') : keyId ? text('purchase.backToConnectionSetup') : text('purchase.backToBilling')
  const later = dialog ? <DialogClose asChild><Button variant="ghost" size="sm">{text('common.close')}</Button></DialogClose>
    : <Button variant="ghost" size="sm" asChild><Link to={backPath}>{backText}</Link></Button>
  function renderCheckoutForm(data: CheckoutInfo) {
    const methods = paymentMethodOptions(data.methods)
    if (renewal && (renewalGroup == null || plans.length === 0)) return <PageState title={text('purchase.noRenewalPlanForThisGroup')} description={text('purchase.thereAreNoPlansOnSale')} action={later} />
    if (buyingPlan && plans.length === 0) return <PageState empty={text('purchase.noSubscriptionPlansAreCurrentlyAvailable')} action={later} />
    if (!mode) return <PageState empty={text('purchase.noTopUpOrSubscriptionOptions')} action={later} />
    const entered = draft.amount ?? 0
    type Method = (typeof methods)[number]
    type Limit = Method[1]
    const currencyOf = (limit: Limit) => limit.currency?.trim().toUpperCase() || 'CNY'
    const methodQuote = (limit: Limit) => quotePayment(data, currencyOf(limit), plan ? 0 : entered, plan?.price)
    // The backend applies provider limits to the full payable, including any fee.
    const accepts = ([, limit]: Method) => paymentMethodAcceptsQuote(limit, methodQuote(limit))
    // The checkout endpoint lists configured methods without an availability flag.
    const available = methods.filter(([, limit]) => limit.available !== false)
    const preferred = available.find(([id]) => id === draft.method) ?? available[0]
    // Don't silently reinterpret a typed balance amount in another currency.
    const selected = preferred && (accepts(preferred) ? preferred : available.find((item) => (plan || currencyOf(item[1]) === currencyOf(preferred[1])) && accepts(item)) ?? preferred)
    const renderMethods = (selectedId?: string) => <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-medium">{text('purchase.payWith')}</legend>
      <div className="portal-payment-methods">{methods.map(([id, limit]) => {
        const label = Object.hasOwn(methodsDisplay, id) ? methodsDisplay[id] : undefined
        const title = limit.display_name || (label ? text(label) : id)
        const selectable = limit.available !== false && (!(entered > 0 || plan) || accepts([id, limit]) || id === selectedId)
        return <Button key={id} variant="outline" className="portal-payment-method" data-method={id} title={title} disabled={!selectable || create.isPending} aria-pressed={id === selectedId} onClick={() => { create.reset(); setDraft({ method: id }) }}>
          <img className="size-7 shrink-0 object-contain" src={methodIcons.get(id) ?? paymentIcon} alt="" />
          <span className="min-w-0 break-words text-left">{title}</span>
        </Button>
      })}</div>
    </fieldset>
    const helpImage = safeHttpUrl(data.help_image_url)
    const paymentHelp = (data.help_text?.trim() || helpImage) && <aside className="portal-billing-card space-y-2 text-sm text-muted-foreground">
      <h2 className="font-medium text-foreground">{text('purchase.paymentHelp')}</h2>
      {data.help_text?.trim() && <MarkdownDocument source={data.help_text} anchorPrefix="portal-payment-help" embedded />}
      {helpImage && <img src={helpImage} referrerPolicy="no-referrer" alt={text('purchase.paymentHelp')} className="max-h-44 max-w-full rounded-md" />}
    </aside>
    if (buyingPlan && !plan) return <section className="space-y-3">
      {/* <h2 className="text-sm font-semibold">{text(renewal ? 'purchase.subscription.renewalPlans' : 'purchase.subscription.chooseAPlan')}</h2> */}
      <div className="portal-checkout-grid">
        <div className="min-w-0 space-y-4">
          <SubscriptionCheckoutOptions plans={plans} activeGroups={activeGroups} settings={settings.data} onSelect={choosePlan} />
          {!!active.data?.length && <section className="portal-billing-card space-y-2"><h2 className="text-sm font-semibold">{text('purchase.activeSubscriptions')}</h2>
            <ul className="divide-y divide-border">{active.data.map((sub) => <li key={sub.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm last:pb-0"><GroupLabel group={{ platform: sub.group?.platform, subscription_type: 'subscription' }}>{sub.group?.name || sub.group_name || `#${sub.group_id}`}</GroupLabel><span className="text-xs text-muted-foreground">{sub.expires_at ? dateTime(sub.expires_at) : text('purchase.noSubscriptionExpiry')}</span></li>)}</ul>
          </section>}
          {paymentHelp}
        </div>
        <div className="min-w-0 space-y-4">
          <section className="portal-billing-card space-y-2" aria-label={text('purchase.paymentSummary')}>
            <h2 className="font-semibold">{text('purchase.paymentSummary')}</h2>
            <p className="text-sm text-muted-foreground">{text('purchase.subscription.pickPlanHint')}</p>
          </section>
          <SubscriptionGuide />
        </div>
      </div>
    </section>
    const confirmCard = plan && <SubscriptionPlanCard plan={plan} active={activeGroups.has(Number(plan.group_id))} settings={settings.data} />
    const cancelSelection = <Button variant="secondary" className="w-full rounded-xl" disabled={create.isPending} onClick={() => choosePlan(0)}>{text('common.cancel')}</Button>
    if (!selected) {
      const unavailable = <PageState empty={text('purchase.noPaymentMethodsAreCurrentlyAvailable')} action={later} />
      return plan ? <div className="portal-checkout-grid">
        <div className="min-w-0 space-y-4">{confirmCard}{paymentHelp}</div>
        <section className="portal-billing-card space-y-4" aria-label={text('purchase.paymentSummary')}>
          <h2 className="font-semibold">{text('purchase.paymentSummary')}</h2>
          {methods.length > 0 && renderMethods()}
          <p role="status" className="text-sm text-muted-foreground">{text('purchase.noPaymentMethodsAreCurrentlyAvailable')}</p>
          {cancelSelection}
        </section>
      </div> : <div className="space-y-4">{methods.length > 0 && renderMethods()}{unavailable}{paymentHelp}</div>
    }
    const [method, limits] = selected
    const currency = currencyOf(limits)
    const digits = paymentFractionDigits(currency)
    const scale = 10 ** digits
    const step = 1 / scale
    const min = Math.max(1, Math.ceil((data.min_amount ?? 0) * scale - 1e-8)) / scale
    const configuredMax = data.max_amount ?? 0
    const max = configuredMax > 0 ? Math.floor(configuredMax * scale + 1e-8) / scale : undefined
    const quote = methodQuote(limits)
    const fitsInput = (value: number) => value >= min && (max == null || value <= max) && Math.round(value * scale) / scale === value
    const valid = paymentMethodAcceptsQuote(limits, quote) && (plan != null || fitsInput(entered))
    const presets = plan ? [] : rechargePresets.flatMap((value) => {
      if (!fitsInput(value)) return []
      const preview = quotePayment(data, currency, value)
      return paymentMethodAcceptsQuote(limits, preview) ? [{ value, preview }] : []
    })
    const formatOfferPercent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 })
    const paymentLabel = (value: number) => paymentAmount(value, currency, locale)
    const creditLabel = (value: number) => paymentAmount(value, 'USD', locale)
    const invalidPrecision = !plan && entered > 0 && Math.round(entered * scale) / scale !== entered
    const amountOutOfRange = !plan && entered > 0 && (entered < min || (max != null && entered > max))
    const symbol = currencySymbol(currency, locale)
    return <form className="portal-checkout-grid" onSubmit={(event) => {
      event.preventDefault()
      if (!valid) return
      const wechat = method === 'wxpay' || method === 'wxpay_direct'
      const alipay = isAlipayMethod(method)
      const forceDesktop = alipay && data.alipay_force_qrcode && !data.alipay_mobile_precreate_deep_link
      submit({ amount: plan?.price ?? entered, payment_type: method, order_type: plan ? 'subscription' : 'balance', plan_id: plan?.id, return_url: new URL('/payment/result', window.location.origin).href, is_mobile: !forceDesktop && isMobileCheckout(), payment_source: wechat && /MicroMessenger/i.test(navigator.userAgent) ? 'wechat_in_app_resume' : 'hosted_redirect' })
    }}>
      <div className="min-w-0 space-y-4">
        {plan ? confirmCard : <section className="portal-billing-card space-y-5">
          {data.recharge_bonus_notice?.trim() && <aside className="portal-callout rounded-xl px-4 py-3 text-sm"><MarkdownDocument source={data.recharge_bonus_notice} anchorPrefix="portal-recharge-notice" embedded /></aside>}
          {!!presets.length && <fieldset className="portal-checkout-amounts min-w-0">
            <legend className="mb-3 text-base font-semibold">{text('purchase.suggestedAmounts')} <span className="text-xs font-normal text-muted-foreground">· {text('payment.checkout.paymentAmount')} ({currency})</span></legend>
            <div className="portal-checkout-presets">{presets.map(({ value, preview }) => {
              const percent = preview.offerPercent > 0 ? formatOfferPercent.format(preview.offerPercent / 100) : null
              const offer = percent == null ? null : preview.discount > 0 ? text('purchase.quickAmountDiscount', { percent }) : `+${percent}`
              return <Button key={value} variant="ghost" className="portal-recharge-amount" data-offer={offer != null || undefined} aria-pressed={value === entered} disabled={create.isPending} onClick={() => { create.reset(); setDraft({ amount: value }) }}>
                <span className="portal-amount-value">{paymentLabel(preview.base)}</span>
                <span className="portal-amount-credit">{text('purchase.creditPreview', { amount: creditLabel(preview.credited) })}</span>
                {offer != null && <Badge variant="outline" className="portal-amount-offer rounded-full px-2 py-0.5 text-[.625rem] font-semibold leading-tight">{offer}</Badge>}
              </Button>
            })}</div>
          </fieldset>}
          <div className="space-y-2">
            <label htmlFor="top-up-amount" className="block text-sm font-medium">{text('purchase.customAmount')} <span className="text-xs text-muted-foreground">· {currency}</span></label>
            <div className="flex min-h-12 flex-wrap items-center gap-2 rounded-xl bg-secondary px-3 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring">
              <span aria-hidden="true" className="text-lg font-semibold text-muted-foreground">{symbol}</span>
              <Input id="top-up-amount" aria-describedby="top-up-limits" className="h-12 min-w-16 flex-1 border-0 bg-transparent px-0 text-lg font-semibold shadow-none" type="number" required min={min} max={max} step={step} inputMode="decimal" placeholder="0" value={draft.amount ?? ''} readOnly={create.isPending} onChange={(event) => setDraft({ amount: Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : null })} />
              <span className="whitespace-nowrap text-xs text-muted-foreground">{text('purchase.min')} {paymentLabel(min)}</span>
            </div>
            <p id="top-up-limits" className="text-xs leading-5 text-muted-foreground">{max != null ? text('purchase.maximumPerOrderPaymentMethodsMay', { amount: paymentLabel(max) }) : text('purchase.paymentMethodsMayHaveSeparateLimits')}</p>
          </div>
        </section>}
        {paymentHelp}
      </div>
      <section className="portal-billing-card space-y-4" aria-label={text('purchase.paymentSummary')}>
        <div className="space-y-2 border-b border-border pb-4">
          <h2 className="font-semibold">{text('purchase.paymentSummary')}</h2>
          {plan ? <p className="break-words text-sm text-muted-foreground">{plan.name}</p> : <dl className="text-xs"><CheckoutAmount label={text('purchase.rechargeAccount')} value={accountName} /></dl>}
        </div>
        {plan || entered > 0 ? <dl className="space-y-2 text-sm">
          <CheckoutAmount label={text(plan ? 'purchase.planSubtotal' : 'purchase.amount')} value={paymentLabel(plan ? quote.base : entered)} />
          {quote.discount > 0 && <CheckoutAmount label={text('purchase.topUpDiscount')} value={`−${paymentLabel(quote.discount)}`} />}
          {data.recharge_fee_rate > 0 && <CheckoutAmount label={`${text('purchase.estimatedProcessingFee')} (${formatPercent(data.recharge_fee_rate, locale)})`} value={paymentLabel(quote.fee)} />}
          <div className="flex justify-between gap-2 border-t border-border pt-2.5 font-semibold"><dt>{text('purchase.estimatedTotal')}</dt><dd className="text-right tabular-nums">{quote.valid ? paymentLabel(quote.total) : '—'}</dd></div>
          {quote.bonus > 0 && quote.discount === 0 && <CheckoutAmount label={text('purchase.includesBonusCredit')} value={`+${creditLabel(quote.bonus)}`} />}
          {!plan && <CheckoutAmount label={text('purchase.expectedCredit')} value={creditLabel(quote.credited)} />}
        </dl> : <p className="py-1 text-sm text-muted-foreground">{text('purchase.pickAmountHint')}</p>}
        <div className="border-t border-border pt-4">{renderMethods(method)}</div>
        {(entered > 0 || plan) && !valid && <p role="status" className="text-sm text-destructive">{invalidPrecision
          ? digits === 0 ? text('purchase.enterAWholeAmountForThis') : text('purchase.thisCurrencySupportsUpToDecimal', { digits })
          : amountOutOfRange ? text('purchase.enterAnAmountWithinTheAllowed')
          : text('purchase.theAmountIsOutsideThePayment')}</p>}
        {orderErrorNotice}
        <Button id={dialog ? undefined : "purchase-create-order"} type="submit" className="h-11 w-full rounded-xl bg-brand hover:bg-brand/90" disabled={!valid || create.isPending}>{create.isPending ? text('purchase.creatingOrder') : valid ? text('purchase.createOrderFor', { amount: paymentLabel(quote.total) }) : text('purchase.payNow')}</Button>
        {plan && cancelSelection}
      </section>
    </form>
  }

  const checkoutContent = paymentsDisabled ? <PageState empty={text('purchase.paymentsAreNotEnabled')} action={later} />
    : subscriptionUnavailable && !settingsLoading ? <PageState empty={text('purchase.subscriptionPurchasesAreDisabled')} action={later} />
    : settingsLoading ? <PageState loading />
    : pending.isError ? <PageState error={pending.error}
      title={text('purchase.pending.loadError')}
      action={<Button size="sm" variant="outline" onClick={() => void pending.refetch()} disabled={pending.isFetching}>{text('common.retry')}</Button>} />
    : !pendingReady ? <PageState loading />
    : hasPendingOrders ? <PendingOrders items={pendingOrders} inline={!dialog} autoResume={pending.isFetchedAfterMount && !create.isPending && !create.error && !planChoice} onOpen={dialog ? dismissCheckout : undefined} />
    : checkout.isPending ? <PageState loading />
    : checkout.isError ? <PageState error={checkout.error}
      title={text('purchase.couldNotLoadPaymentSettings')}
      description={text('purchase.paymentMethodsAndPlansCouldNot')}
      action={<Button size="sm" variant="outline" onClick={() => void checkout.refetch()} disabled={checkout.isFetching}>{text('common.retry')}</Button>} />
    : checkout.data ? renderCheckoutForm(checkout.data) : null
  const showSubscriptions = subscriptionLink || buyingPlan
  const heading = canStartOrder && plan ? text('purchase.subscription.confirmPlan') : renewal ? text('purchase.renewSubscription') : showSubscriptions ? text('purchase.subscriptionPlans') : text('purchase.addFunds')
  const description = hasPendingOrders ? text('purchase.pending.resolveFirst') : !canStartOrder || plan ? undefined : renewal ? text('purchase.seeAvailablePlansForThisSubscription') : showSubscriptions ? text('purchase.chooseAPlanWithTheAllowance') : text('purchase.addCreditToYourAccountFor')
  const showCheckout = canStartOrder && checkout.isSuccess
  const checkoutPanel = showCheckout && !renewal && !plan && mode && modes.length > 1
    ? <Tabs value={mode} onValueChange={selectTab} activationMode="manual">
      <TabsList aria-label={text('purchase.billingType')}>
        <TabsTrigger value="recharge" disabled={create.isPending}>{text('purchase.addFunds')}</TabsTrigger>
        <TabsTrigger value="subscription" disabled={create.isPending}>{text('purchase.subscription')}</TabsTrigger>
      </TabsList>
      <TabsContent value="recharge" className="pt-4">{!buyingPlan && checkoutContent}</TabsContent>
      <TabsContent value="subscription" className="pt-4">{buyingPlan && checkoutContent}</TabsContent>
    </Tabs>
    : checkoutContent

  if (dialog) return <PortalDialog title={modes.length > 1 ? text('purchase.rechargeAndSubscription') : heading} description={description} className={showCheckout ? 'portal-recharge-dialog' : 'portal-recharge-dialog portal-recharge-dialog--compact'} busy={create.isPending} onClose={dismissCheckout} returnFocus={() => document.getElementById(BILLING_RECHARGE_TRIGGER_ID)}>
    {checkoutPanel}
  </PortalDialog>

  return <WorkspacePage title={heading} className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="secondary" size="sm" asChild><Link to={backPath}><ArrowLeft aria-hidden="true" />{backText}</Link></Button>
      {!paymentsDisabled && <Button variant="ghost" size="sm" asChild><Link to={BILLING_ORDERS_PATH}><ReceiptText aria-hidden="true" />{text('purchase.myOrders')}</Link></Button>}
    </div>
    {!plan && <>
      {showCheckout && <div className="grid gap-3 sm:grid-cols-2">
        <section className="portal-billing-card portal-checkout-stat"><CreditCard aria-hidden="true" /><div><p className="text-xs text-muted-foreground">{text('purchase.accountBalance')}</p><p className="text-xl font-semibold tabular-nums">{user.data ? paymentAmount(user.data.balance, 'USD', locale) : '—'}</p></div></section>
        {modes.includes('subscription') ? <Link className="portal-billing-card portal-checkout-stat portal-checkout-stat-link" to="/subscriptions"><Sparkles aria-hidden="true" /><div><p className="text-xs text-muted-foreground">{text('purchase.activeSubscriptions')}</p><p className="text-xl font-semibold tabular-nums">{count(active.data?.length)}</p></div><ChevronRight className="ml-auto !size-4 text-muted-foreground" aria-hidden="true" /></Link>
          : <section className="portal-billing-card portal-checkout-stat"><UserRound aria-hidden="true" /><div className="min-w-0"><p className="text-xs text-muted-foreground">{text('purchase.rechargeAccount')}</p><p className="truncate text-lg font-semibold" title={accountName}>{accountName}</p></div></section>}
      </div>}
    </>}
    {checkoutPanel}
  </WorkspacePage>
}

function useOrderSubmissionLock() {
  const locked = useRef(false)
  return (createOrder: () => Promise<PaymentOrderCreation>) => {
    if (locked.current) return
    locked.current = true
    void createOrder()
      .catch(() => { /* Render the mutation error beside payment actions. */ })
      .finally(() => { locked.current = false })
  }
}

function CheckoutAmount({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-2"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words text-right tabular-nums">{value}</dd></div>
}

function currencySymbol(currency: string, locale: string) {
  try { return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).formatToParts(0).find(({ type }) => type === 'currency')?.value || currency }
  catch { return currency }
}
