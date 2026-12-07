import { createContext, useContext } from 'react'
import { useLocation, useNavigate, type Location } from 'react-router-dom'
import { BILLING_ORDERS_PATH, BILLING_PATH } from '@/lib/billing-paths'

export const PAYMENT_PATHS = ['/payment/qrcode', '/payment/stripe', '/payment/stripe-popup', '/payment/airwallex', '/payment/result'] as const
export const BILLING_RECHARGE_TRIGGER_ID = 'billing-recharge-trigger'
const portalPaths = new Set(['/dashboard', '/keys', '/usage', '/models', '/available-channels', '/monitor', '/batch-image', '/docs/batch-image', '/subscriptions', BILLING_PATH, '/purchase/add-funds', BILLING_ORDERS_PATH, '/orders', '/redeem', '/affiliate', '/profile', '/settings/mcp'])

export function isPaymentPath(pathname: string) {
  return PAYMENT_PATHS.some((path) => path === pathname.toLowerCase().replace(/\/+$/, ''))
}

function canBeBackground(pathname: string) {
  const normalized = pathname.toLowerCase().replace(/\/+$/, '')
  return portalPaths.has(normalized) || /^\/custom\/[^/]+$/.test(normalized)
}

export function paymentBackground(location: Location): Location | undefined {
  const entry: unknown = location.state?.paymentBackground
  if (!entry || typeof entry !== 'object') return undefined
  const { pathname, search, hash, key } = entry as Partial<Location>
  if (typeof pathname !== 'string' || !canBeBackground(pathname)
    || typeof search !== 'string' || typeof hash !== 'string' || typeof key !== 'string') return undefined
  const target = pathname.toLowerCase().replace(/\/+$/, '') === '/orders' ? BILLING_ORDERS_PATH : pathname
  return { pathname: target, search, hash, key, state: null }
}

// The history entry stores only the originating page, never order or provider data.
export function paymentLinkState(location: Location) {
  const from = paymentBackground(location) ?? (canBeBackground(location.pathname) ? location : undefined)
  if (!from) return undefined
  const { pathname, search, hash, key } = from
  return { paymentBackground: { pathname, search, hash, key } }
}

export const PaymentDialogContext = createContext<(() => void) | null>(null)
export const usePaymentDialogClose = () => useContext(PaymentDialogContext)

export function usePaymentNavigate() {
  const navigate = useNavigate()
  const location = useLocation()
  return (to: string) => navigate(to, { replace: isPaymentPath(location.pathname), state: paymentLinkState(location) })
}
