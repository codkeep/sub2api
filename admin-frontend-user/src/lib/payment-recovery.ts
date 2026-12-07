import type { PaymentOrderCreation } from '../services/api.ts'

const storageKey = 'portal:pending-payment'
export type RecoveryResult = Pick<PaymentOrderCreation, 'order_id' | 'payment_type' | 'expires_at' | 'qr_code' | 'pay_url' | 'alipay_mobile_precreate_deep_link'>

export function paymentDeadline(value?: string) {
  const time = value ? Date.parse(value) : NaN
  return Number.isFinite(time) ? time : undefined
}

export function paymentSecondsLeft(value?: string, now = Date.now()) {
  const deadline = paymentDeadline(value)
  return deadline === undefined ? undefined : Math.max(0, Math.ceil((deadline - now) / 1000))
}

export function paymentOrderId(value: string | null) {
  const id = value && /^[1-9]\d*$/.test(value) ? Number(value) : 0
  return Number.isSafeInteger(id) ? id : 0
}

export function recoverySnapshot(userId: number, method: string, result: PaymentOrderCreation, now = Date.now()) {
  // Only retain a QR / hosted payment handoff until its server deadline. Auth claims,
  // signed resume tokens, JSAPI payloads and SDK client secrets remain in memory.
  if (result.status?.toUpperCase() !== 'PENDING' || !Number.isSafeInteger(result.order_id) || result.order_id <= 0
    || !paymentSecondsLeft(result.expires_at, now) || result.client_secret || result.oauth || result.jsapi || result.jsapi_payload
    || (result.result_type && result.result_type !== 'order_created') || (!result.qr_code && !result.pay_url)) return
  return { userId, method, result: { order_id: result.order_id, payment_type: result.payment_type,
    expires_at: result.expires_at, qr_code: result.qr_code, pay_url: result.pay_url,
    alipay_mobile_precreate_deep_link: result.alipay_mobile_precreate_deep_link === true } satisfies RecoveryResult }
}

export function readPaymentRecovery(userId: number | null, id?: number): ReturnType<typeof recoverySnapshot> {
  if (!userId) return
  try {
    const raw = sessionStorage.getItem(storageKey)
    if (!raw) return
    const entry = JSON.parse(raw) as ReturnType<typeof recoverySnapshot>
    if (entry?.userId === userId && entry.result && (id == null || entry.result.order_id === id) && paymentSecondsLeft(entry.result.expires_at)) return entry
  } catch { /* Storage is optional (private browsing, quota or corrupted data). */ }
}

export function savePaymentRecovery(userId: number | null, method: string, result: PaymentOrderCreation) {
  if (!userId) return
  try {
    const entry = recoverySnapshot(userId, method, result)
    if (entry) sessionStorage.setItem(storageKey, JSON.stringify(entry))
    else if (result.order_id > 0) sessionStorage.removeItem(storageKey)
  } catch { /* Checkout can still use the current in-memory session. */ }
}

export function clearPaymentRecovery(id?: number) {
  try {
    if (id != null) {
      const raw = sessionStorage.getItem(storageKey)
      if (!raw || JSON.parse(raw)?.result?.order_id !== id) return
    }
    sessionStorage.removeItem(storageKey)
  } catch { /* Storage is optional. */ }
}
