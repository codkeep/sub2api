import type { Translate } from '@/i18n'
import type { CheckoutInfo, PaymentMethodLimit, PaymentOrderCreation } from '@/services/api'
import type { PaymentOrder, PublicSettings } from '@/types'
import { BILLING_ORDERS_PATH, BILLING_PATH } from '../../lib/billing-paths.ts'

export type CheckoutMode = 'recharge' | 'subscription'

export function purchaseOptionsPath(params: URLSearchParams) {
  const next = new URLSearchParams(params)
  next.delete('order_id')
  next.delete('result')
  next.set('resume', '0')
  return `${BILLING_PATH}/add-funds?${next}`
}

export function availableCheckoutModes(
  settings?: Pick<PublicSettings, 'payment_enabled' | 'payment_balance_disabled' | 'subscription_enabled'>,
  checkout?: Pick<CheckoutInfo, 'balance_disabled'>,
): CheckoutMode[] {
  if (settings?.payment_enabled === false) return []
  const modes: CheckoutMode[] = []
  // The authenticated checkout configuration takes precedence over public settings.
  if (!(checkout?.balance_disabled ?? settings?.payment_balance_disabled)) modes.push('recharge')
  if (settings?.subscription_enabled !== false) modes.push('subscription')
  return modes
}

export function balanceCreditLabel(order: Pick<PaymentOrder, 'order_type' | 'status' | 'completed_at'>, text: Translate) {
  if (order.order_type !== 'balance') return null
  const status = order.status.toUpperCase()
  if (status === 'COMPLETED') return text('payment.credit.balanceCredited')
  if (status === 'PENDING' || status === 'PAID' || status === 'RECHARGING') return text('payment.credit.expectedBalanceCredit')
  if (order.completed_at && (status.startsWith('REFUND') || status === 'PARTIALLY_REFUNDED')) return text('payment.credit.originalBalanceCredit')
  return null
}

export function resultPath(orderId?: number) {
  return orderId && orderId > 0 ? `/payment/result?order_id=${orderId}` : BILLING_ORDERS_PATH
}

// Use only order identifiers issued by the server; payment form secrets never belong in return URLs.
export function providerResultPath(result: Pick<PaymentOrderCreation, 'order_id' | 'out_trade_no' | 'resume_token'>) {
  const params = new URLSearchParams()
  if (result.order_id > 0) params.set('order_id', String(result.order_id))
  if (result.out_trade_no) params.set('out_trade_no', result.out_trade_no)
  if (result.resume_token) params.set('resume_token', result.resume_token)
  return params.size ? `/payment/result?${params}` : BILLING_ORDERS_PATH
}

const paymentMethodOrder = ['alipay', 'wxpay', 'stripe', 'airwallex']

function visiblePaymentMethod(id: string) {
  if (id === 'alipay_direct') return 'alipay'
  if (id === 'wxpay_direct') return 'wxpay'
  return id
}

export function paymentMethodOptions(methods: CheckoutInfo['methods'] = {}) {
  const visible = new Map<string, { limit: PaymentMethodLimit; priority: number }>()
  for (const [key, limit] of Object.entries(methods)) {
    const trimmed = key.trim()
    const id = visiblePaymentMethod(trimmed)
    if (!id) continue
    // The canonical record is authoritative for currency, limits and availability.
    const priority = key === id ? 2 : trimmed === id ? 1 : 0
    if (priority > (visible.get(id)?.priority ?? -1)) visible.set(id, { limit, priority })
  }
  const rank = (id: string) => {
    const index = paymentMethodOrder.indexOf(id)
    return index < 0 ? paymentMethodOrder.length : index
  }
  return [...visible].sort(([a], [b]) => rank(a) - rank(b)).map(([id, { limit }]): [string, PaymentMethodLimit] => [id, limit])
}

export function isAlipayMethod(method: string) { return method === 'alipay' || method === 'alipay_direct' }
export function isMobileCheckout() { return /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) }

export function paymentDestination(method: string, result: Pick<PaymentOrderCreation, 'order_id' | 'client_secret' | 'intent_id'>) {
  const search = result.order_id > 0 ? `?order_id=${result.order_id}` : ''
  if (result.client_secret && method === 'airwallex' && result.intent_id) return `/payment/airwallex${search}`
  if (result.client_secret) return `/payment/${isAlipayMethod(method) && result.order_id > 0 && !isMobileCheckout() ? 'stripe-popup' : 'stripe'}${search}`
  return `/payment/qrcode${search}`
}

// The provider's supported input precision is not always the browser's ISO formatting default.
const wholePaymentCurrencies = new Set('BIF CLP DJF GNF JPY KMF KRW MGA PYG RWF VND VUV XAF XOF XPF ISK UGX'.split(' '))
const threeDecimalPaymentCurrencies = new Set('BHD IQD JOD KWD LYD OMR TND'.split(' '))
function paymentCurrencyCode(currency?: string | null) {
  return currency?.trim().toUpperCase() || 'CNY'
}

export function paymentFractionDigits(currency: string) {
  const code = paymentCurrencyCode(currency)
  return wholePaymentCurrencies.has(code) ? 0 : threeDecimalPaymentCurrencies.has(code) ? 3 : 2
}

export function paymentAmount(value: number | null | undefined, currency?: string | null, locale?: string) {
  if (value == null || !Number.isFinite(value)) return '—'
  const code = paymentCurrencyCode(currency)
  const digits = paymentFractionDigits(code)
  try { return new Intl.NumberFormat(locale, { style: 'currency', currency: code, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value) }
  catch { return `${value.toFixed(digits)} ${code}` }
}

export interface PaymentQuote {
  /** The gateway base is positive and representable in the payment currency. Site recharge bounds still apply to the input. */
  valid: boolean
  base: number
  fee: number
  total: number
  discount: number
  credited: number
  bonus: number
  /** Configured tier percentage, only when the quote actually applies the offer. */
  offerPercent: number
}

// Use decimal products and integer minor units so a binary rounding error can't
// move a quote across a provider limit. All operands below are non-negative.
type Decimal = { units: bigint; places: number }

function decimal(value: number): Decimal {
  const [mantissa, exponent = '0'] = value.toString().split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  return { units: BigInt(whole + fraction), places: fraction.length - Number(exponent) }
}

function multiply(left: Decimal, right: Decimal): Decimal {
  return { units: left.units * right.units, places: left.places + right.places }
}

function minorUnits(value: Decimal, digits: number, rounding: 'half-up' | 'up' = 'half-up'): bigint {
  const shift = digits - value.places
  if (shift >= 0) return value.units * 10n ** BigInt(shift)
  const divisor = 10n ** BigInt(-shift)
  const remainder = value.units % divisor
  const increment = rounding === 'up' ? remainder > 0n : remainder * 2n >= divisor
  return value.units / divisor + (increment ? 1n : 0n)
}

function fromMinorUnits(units: bigint, digits: number): number {
  return Number(`${units}e-${digits}`)
}

function percentOf(value: Decimal, rate: Decimal): Decimal {
  const product = multiply(value, rate)
  const result = { units: product.units, places: product.places + 2 }
  // shopspring/decimal Div(100) rounds to at most 16 decimal places before currency rounding.
  return result.places > 16 ? { units: minorUnits(result, 16), places: 16 } : result
}

export function quotePayment(config: CheckoutInfo, currency: string, entered: number, planPrice?: number): PaymentQuote {
  const code = paymentCurrencyCode(currency)
  const digits = paymentFractionDigits(code)
  const amount = planPrice ?? entered
  if (!Number.isFinite(amount) || amount <= 0 || !/^[A-Z]{3}$/.test(code)) {
    return { valid: false, base: 0, fee: 0, total: 0, discount: 0, credited: 0, bonus: 0, offerPercent: 0 }
  }

  const original = decimal(amount)
  let base = amount
  let discount = 0n
  let credited = 0n
  let bonus = 0n
  let offerPercent = 0
  if (planPrice == null) {
    const rate = config.balance_recharge_multiplier
    const multiplier = decimal(Number.isFinite(rate) && rate > 0 ? rate : 1)
    const credit = (value: Decimal) => minorUnits(multiply(value, multiplier), 2)
    credited = credit(original)
    // Match the highest threshold first: a 0% tier can turn off a lower tier.
    const tier = (config.recharge_bonus_tiers ?? []).filter((row) => row.min_amount <= amount + 1e-9)
      .sort((a, b) => b.min_amount - a.min_amount)[0]
    if (tier && Number.isFinite(tier.bonus_percent) && tier.bonus_percent > 0) {
      const percent = decimal(tier.bonus_percent)
      if (config.recharge_bonus_mode?.trim().toLowerCase() === 'discount') {
        if (tier.bonus_percent < 100) {
          const remaining = { units: minorUnits(decimal(100), percent.places) - percent.units, places: percent.places }
          const discounted = minorUnits(percentOf(original, remaining), digits)
          const candidate = fromMinorUnits(discounted, digits)
          if (candidate > 0 && candidate < amount) {
            base = candidate
            discount = minorUnits(original, digits) - discounted
            bonus = credited - credit(decimal(base))
          }
        }
      } else {
        bonus = minorUnits(percentOf({ units: credited, places: 2 }, percent), 2)
        credited += bonus
      }
      if (discount > 0n || bonus > 0n) offerPercent = tier.bonus_percent
    }
  } else {
    const rate = config.subscription_usd_to_cny_rate
    if (code === 'CNY' && Number.isFinite(rate) && rate > 0) {
      base = fromMinorUnits(minorUnits(multiply(original, decimal(rate)), digits), digits)
    }
  }

  // Only discount and explicit exchange-rate conversion round the base before
  // validation. Direct gateway amounts with excess precision are rejected.
  const gatewayBase = Number.isFinite(base) && base > 0 ? decimal(base) : null
  const precise = gatewayBase != null && gatewayBase.places <= digits
  const feeRate = config.recharge_fee_rate
  const fee = precise && Number.isFinite(feeRate) && feeRate > 0
    ? minorUnits(percentOf(gatewayBase, decimal(feeRate)), digits, 'up') : 0n
  const total = precise ? fromMinorUnits(minorUnits(gatewayBase, digits) + fee, digits) : 0
  return {
    valid: precise && Number.isFinite(total), base, total, fee: fromMinorUnits(fee, digits),
    discount: fromMinorUnits(discount, digits), credited: fromMinorUnits(credited, 2), bonus: fromMinorUnits(bonus, 2), offerPercent,
  }
}

/** A single-order precheck, not a guarantee of current provider capacity. */
export function paymentMethodAcceptsQuote(limit: PaymentMethodLimit, quote: PaymentQuote): boolean {
  return limit.available !== false && quote.valid && Number.isFinite(quote.total) && quote.total > 0
    && !(limit.single_min > 0 && quote.total < limit.single_min)
    && !(limit.single_max > 0 && quote.total > limit.single_max)
}
