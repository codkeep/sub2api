import test from 'node:test'
import assert from 'node:assert/strict'
import { paymentOrderId, paymentSecondsLeft, recoverySnapshot, savePaymentRecovery, readPaymentRecovery, clearPaymentRecovery } from '../src/lib/payment-recovery.ts'

const now = Date.parse('2026-12-07T10:00:00Z')
const expires_at = '2026-12-07T10:30:00Z'
const pending = { order_id: 24, status: 'PENDING', payment_type: 'alipay', expires_at, qr_code: 'fixture://qr' }

test('countdown follows the server deadline with no invented fallback or negative time', () => {
  assert.equal(paymentSecondsLeft(expires_at, now), 1800)
  assert.equal(paymentSecondsLeft(expires_at, now + 1799999), 1)
  assert.equal(paymentSecondsLeft(expires_at, now + 1800000), 0)
  assert.equal(paymentSecondsLeft(expires_at, now + 9000000), 0)
  assert.equal(paymentSecondsLeft('not-a-date', now), undefined)
})

test('only valid numeric order IDs are accepted in checkout URLs', () => {
  assert.equal(paymentOrderId('24'), 24)
  for (const bad of [null, '0', '-1', '3.5', '1e3', '9007199254740992']) assert.equal(paymentOrderId(bad), 0)
})

test('recoverable checkout retains only a pending QR or hosted handoff, never credentials', () => {
  const snapshot = recoverySnapshot(8, 'alipay', { ...pending, resume_token: 'private-token', out_trade_no: 'trade' }, now)
  assert.equal(snapshot.result.qr_code, pending.qr_code)
  assert.doesNotMatch(JSON.stringify(snapshot), /private-token|trade/)
  for (const change of [ { status: 'PAID' }, { status: 'COMPLETED' }, { expires_at: new Date(now).toISOString() },
    { client_secret: 'private' }, { result_type: 'oauth_required' }, { jsapi: {} }, { qr_code: undefined } ]) {
    assert.equal(recoverySnapshot(8, 'alipay', { ...pending, ...change }, now), undefined)
  }
})

test('payment recovery is limited to the original authenticated user, order and tab', (context) => {
  const cache = new Map()
  context.mock.method(Date, 'now', () => now)
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: { getItem: (key) => cache.get(key), setItem: (key, value) => cache.set(key, value), removeItem: (key) => cache.delete(key) } })
  context.after(() => Reflect.deleteProperty(globalThis, 'sessionStorage'))
  savePaymentRecovery(8, 'alipay', pending)
  assert.equal(readPaymentRecovery(8, 24)?.result.qr_code, pending.qr_code)
  assert.equal(readPaymentRecovery(8, 25), undefined)
  assert.equal(readPaymentRecovery(9, 24), undefined)
  clearPaymentRecovery(25)
  assert.equal(readPaymentRecovery(8, 24)?.result.order_id, 24)
  clearPaymentRecovery(24)
  assert.equal(readPaymentRecovery(8, 24), undefined)
})
