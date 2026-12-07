import type { WithdrawalInput } from './api'

export interface WithdrawalReceipt {
  key: string
  digest: string | null
}

const storageKey = (userId: number) => `sub2api:portal:withdrawal:v1:${userId}`
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')

export function readWithdrawalReceipt(userId: number): WithdrawalReceipt | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey(userId)) ?? 'null') as Partial<WithdrawalReceipt> | null
    if (typeof value?.key === 'string' && /^withdrawal-[0-9a-f]{32}$/.test(value.key)
      && typeof value.digest === 'string' && /^[0-9a-f]{64}$/.test(value.digest)) {
      return { key: value.key, digest: value.digest }
    }
  } catch { /* Storage can be unavailable. Retry is still possible without leaving the page. */ }
  return null
}

export function newWithdrawalKey() {
  return `withdrawal-${hex(crypto.getRandomValues(new Uint8Array(16)))}`
}

export async function withdrawalDigest(key: string, body: WithdrawalInput) {
  if (!globalThis.crypto?.subtle) return null
  const value = new TextEncoder().encode(`${key}:${JSON.stringify(body)}`)
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', value)))
}

export function rememberWithdrawal(userId: number, { key, digest }: WithdrawalReceipt) {
  if (!digest) return
  // Save the idempotency key and a salted fingerprint, not the payout details.
  try { sessionStorage.setItem(storageKey(userId), JSON.stringify({ key, digest })) }
  catch { /* In-page retry does not depend on storage. */ }
}

export function forgetWithdrawal(userId: number, key: string) {
  try { if (readWithdrawalReceipt(userId)?.key === key) sessionStorage.removeItem(storageKey(userId)) }
  catch { /* Storage is optional. */ }
}
