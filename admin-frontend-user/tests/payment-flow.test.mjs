import assert from 'node:assert/strict'
import test from 'node:test'
import { URLSearchParams } from 'node:url'
import * as payment from '../src/pages/user/payment-flow.ts'

function checkout(overrides = {}) {
  return {
    methods: {}, global_min: 0, global_max: 0, plans: [], balance_disabled: false,
    balance_recharge_multiplier: 1, subscription_usd_to_cny_rate: 0, recharge_fee_rate: 0,
    help_text: '', help_image_url: '', stripe_publishable_key: '',
    ...overrides,
  }
}

test('payment links without an order identifier lead to the orders tab inside billing', () => {
  assert.equal(payment.resultPath(), '/purchase/orders')
  assert.equal(payment.providerResultPath({ order_id: 0 }), '/purchase/orders')
  assert.equal(payment.resultPath(71), '/payment/result?order_id=71')
  assert.equal(payment.providerResultPath({ order_id: 71, out_trade_no: 'fixture-order' }), '/payment/result?order_id=71&out_trade_no=fixture-order')
})

test('leaving payment keeps the selected subscription context without reopening pending checkout', () => {
  const params = new URLSearchParams('tab=subscription&group=7&order_id=12&result=1')
  assert.equal(payment.purchaseOptionsPath(params), '/purchase/add-funds?tab=subscription&group=7&resume=0')
  assert.equal(params.get('order_id'), '12')
})

test('checkout offers recharge and subscription by default, and only hides explicitly disabled modes', () => {
  assert.deepEqual(payment.availableCheckoutModes(), ['recharge', 'subscription'])
  assert.deepEqual(payment.availableCheckoutModes({ subscription_enabled: false }), ['recharge'])
  assert.deepEqual(payment.availableCheckoutModes({ payment_balance_disabled: true }), ['subscription'])
  assert.deepEqual(payment.availableCheckoutModes({ payment_balance_disabled: true, subscription_enabled: false }), [])
  assert.deepEqual(payment.availableCheckoutModes({ payment_enabled: false }, checkout()), [])
})

test('available checkout modes use the authenticated balance configuration when present', () => {
  assert.deepEqual(payment.availableCheckoutModes({ payment_balance_disabled: true }, checkout()), ['recharge', 'subscription'])
  assert.deepEqual(payment.availableCheckoutModes({ payment_balance_disabled: false }, checkout({ balance_disabled: true })), ['subscription'])
})

function limit(overrides = {}) {
  // CheckoutInfo's Go MethodLimits does not send available or real-time daily usage.
  return { currency: 'CNY', fee_rate: 0, daily_limit: 0, single_min: 0, single_max: 0, ...overrides }
}

test('method options keep custom codes and canonical records win over aliases', () => {
  const canonical = limit({ single_min: 2, available: false })
  const direct = limit({ single_min: 9, currency: 'USD' })
  const wechat = limit({ single_max: 100 })
  const stripe = limit({ fee_rate: 3 })
  const airwallex = limit({ currency: 'HKD' })
  const custom = limit({ display_name: 'LDC' })
  assert.deepEqual(payment.paymentMethodOptions({
    ' ': limit(), ldc: custom, stripe, airwallex, alipay_direct: direct, alipay: canonical,
    ' wxpay_direct ': wechat, usdt_trc20: custom, wechat_pay: custom,
  }), [
    ['alipay', canonical], ['wxpay', wechat], ['stripe', stripe], ['airwallex', airwallex],
    ['ldc', custom], ['usdt_trc20', custom], ['wechat_pay', custom],
  ])
  assert.deepEqual(payment.paymentMethodOptions({ alipay: canonical, alipay_direct: direct }), [['alipay', canonical]])
  assert.deepEqual(payment.paymentMethodOptions({ alipay_direct: direct, ' alipay ': canonical }), [['alipay', canonical]])
  assert.deepEqual(payment.paymentMethodOptions({ ' alipay ': canonical, alipay_direct: direct }), [['alipay', canonical]])
})

test('the highest recharge tier wins, even when it turns off the previous promotion', () => {
  for (const mode of ['bonus', 'discount']) {
    const config = checkout({
      recharge_bonus_mode: mode,
      recharge_bonus_tiers: [{ min_amount: 100, bonus_percent: 0 }, { min_amount: 50, bonus_percent: 10 }],
    })
    assert.ok(payment.quotePayment(config, 'CNY', 99.99).bonus > 0)
    assert.deepEqual(payment.quotePayment(config, 'CNY', 100), {
      valid: true, base: 100, fee: 0, total: 100, discount: 0, credited: 100, bonus: 0, offerPercent: 0,
    })
  }
})

test('balance credit and bonus both round to USD cents, independently of the gateway currency', () => {
  const config = checkout({ balance_recharge_multiplier: 1.25, recharge_bonus_tiers: [{ min_amount: 10, bonus_percent: 50 }] })
  assert.deepEqual(payment.quotePayment(config, 'KWD', 10.02), {
    valid: true, base: 10.02, fee: 0, total: 10.02, discount: 0, credited: 18.8, bonus: 6.27, offerPercent: 50,
  })
  assert.equal(payment.quotePayment(config, 'KWD', 9.999).bonus, 0)
})

test('discount rounds half up; balance still credits the original amount and the fee uses the discounted base', () => {
  const config = checkout({
    balance_recharge_multiplier: 2, recharge_fee_rate: 5, recharge_bonus_mode: 'discount',
    recharge_bonus_tiers: [{ min_amount: 10, bonus_percent: 10 }],
  })
  assert.deepEqual(payment.quotePayment(config, 'CNY', 10.45), {
    valid: true, base: 9.41, fee: 0.48, total: 9.89, discount: 1.04, credited: 20.9, bonus: 2.08, offerPercent: 10,
  })
  for (const percent of [0.01, 99.99, 100]) {
    const noDiscount = checkout({ recharge_bonus_mode: 'discount', recharge_bonus_tiers: [{ min_amount: 0, bonus_percent: percent }] })
    const quote = payment.quotePayment(noDiscount, 'JPY', 1)
    assert.equal(quote.base, 1)
    assert.equal(quote.bonus, 0)
    assert.equal(quote.offerPercent, 0)
  }
})

test('channel limits use the total after discount and global fee; boundaries are inclusive', () => {
  const config = checkout({
    min_amount: 100, max_amount: 100, recharge_fee_rate: 5, recharge_bonus_mode: 'discount',
    recharge_bonus_tiers: [{ min_amount: 100, bonus_percent: 10 }],
  })
  const quote = payment.quotePayment(config, 'CNY', 100)
  assert.equal(quote.base, 90)
  assert.equal(quote.fee, 4.5)
  assert.equal(quote.total, 94.5)
  assert.equal(payment.paymentMethodAcceptsQuote(limit({ single_min: 94.5, single_max: 94.5, fee_rate: 99 }), quote), true)
  assert.equal(payment.paymentMethodAcceptsQuote(limit({ single_max: 94.49 }), quote), false)
  assert.equal(payment.paymentMethodAcceptsQuote(limit({ single_min: 94.51 }), quote), false)
  assert.equal(payment.paymentMethodAcceptsQuote(limit(), quote), true)
  assert.equal(payment.paymentMethodAcceptsQuote(limit({ available: false }), quote), false)
  assert.equal(payment.paymentMethodAcceptsQuote(limit({ daily_limit: 1 }), quote), true)
})

test('subscription conversion is opt-in and CNY-only, before currency-precision fee rounding', () => {
  const config = checkout({
    min_amount: 100, max_amount: 200, subscription_usd_to_cny_rate: 1.25, recharge_fee_rate: 1,
    balance_recharge_multiplier: 2, recharge_bonus_mode: 'discount', recharge_bonus_tiers: [{ min_amount: 0, bonus_percent: 10 }],
  })
  assert.deepEqual(payment.quotePayment(config, ' cny ', 0, 10.02), {
    valid: true, base: 12.53, fee: 0.13, total: 12.66, discount: 0, credited: 0, bonus: 0, offerPercent: 0,
  })
  assert.deepEqual(payment.quotePayment(config, 'kwd', 0, 10.021), {
    valid: true, base: 10.021, fee: 0.101, total: 10.122, discount: 0, credited: 0, bonus: 0, offerPercent: 0,
  })
  assert.equal(payment.quotePayment({ ...config, subscription_usd_to_cny_rate: 0 }, 'CNY', 0, 10.02).base, 10.02)
  assert.equal(payment.quotePayment(config, 'JPY', 0, 12).total, 13)
})

test('an over-precision payable base, zero, or a non-finite amount cannot pass channel validation', () => {
  for (const [currency, entered, planPrice] of [
    ['JPY', 0, 12.5], ['CNY', 12.001], ['KWD', 12.0001], ['CNY', 0], ['CNY', -1], ['CNY', Infinity], ['CNY', NaN],
  ]) {
    const quote = payment.quotePayment(checkout(), currency, entered, planPrice)
    assert.equal(quote.valid, false, `${currency}: ${planPrice ?? entered}`)
    assert.equal(payment.paymentMethodAcceptsQuote(limit(), quote), false)
  }
})
