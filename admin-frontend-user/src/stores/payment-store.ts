import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { clearPaymentRecovery } from '@/lib/payment-recovery'
import type { PaymentOrderCreation } from '@/services/api'

type CheckoutDraft = { amount: number | null; method: string | null }
type ActiveOrder = { method: string; result: PaymentOrderCreation }
type WechatResume = { token?: string; openid?: string; amount?: string; planId?: string }
type PaymentState = {
  draft: CheckoutDraft
  order: ActiveOrder | null
  wechatResume: WechatResume | null
  setDraft: (patch: Partial<CheckoutDraft>) => void
  setOrder: (order: ActiveOrder | null) => void
  setWechatResume: (resume: WechatResume | null) => void
  reset: () => void
}
const emptyDraft = (): CheckoutDraft => ({ amount: null, method: null })
// Provider secrets and resume tokens live only in memory. Clear the checkout and tab handoff on auth epoch changes.
export const usePaymentStore = create<PaymentState>()(immer((set) => ({
  draft: emptyDraft(), order: null, wechatResume: null,
  setDraft(patch) { set((state) => { Object.assign(state.draft, patch) }) },
  setOrder(order) { set({ order }) },
  setWechatResume(wechatResume) { set({ wechatResume }) },
  reset() { clearPaymentRecovery(); set({ draft: emptyDraft(), order: null, wechatResume: null }) },
})))
