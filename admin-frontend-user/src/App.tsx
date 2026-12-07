import { lazy, Suspense, useEffect } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'

import PublicLayout from '@/components/layout/PublicLayout'
import AuthLayout from '@/components/layout/AuthLayout'
import { BillingLayout } from '@/components/layout/BillingLayout'
import { PaymentDialog } from '@/components/layout/PaymentDialog'
import { BILLING_RECHARGE_TRIGGER_ID, isPaymentPath, paymentBackground } from '@/components/layout/payment-navigation'
import { useAuthStore } from '@/stores/auth-store'
import { BILLING_ORDERS_PATH, BILLING_PATH } from '@/lib/billing-paths'
import { observeFocusModality } from '@/lib/focus-modality'
import { rememberSiteName } from '@/lib/site-brand'
import { PortalLoadingScreen, PortalPanelLoading } from '@/components/layout/PortalLoading'
import UserLayout, { RequireAuth } from '@/components/layout/UserLayout'
import { DEFAULT_SITE_LOGO, usePortalPreferences, useSiteBrand } from '@/components/layout/portal'

const HomePage = lazy(() => import('@/pages/HomePage'))
const LoginPage = lazy(() => import('@/pages/auth/LoginPage'))
const RegisterPage = lazy(() => import('@/pages/auth/RegisterPage'))
const PasswordRecoveryPage = lazy(() => import('@/pages/auth/PasswordRecoveryPage'))
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage'))
const DashboardPage = lazy(() => import('@/pages/user/DashboardPage'))
const CustomPage = lazy(() => import('@/pages/user/CustomPage'))
const OAuthCallbackPage = lazy(() => import('@/pages/auth/OAuthCallbackPage'))
const WechatPaymentCallbackPage = lazy(() => import('@/pages/auth/WechatPaymentCallbackPage'))
const MarkdownDocument = lazy(() => import('@/components/common/MarkdownDocument'))
const BatchImagePage = lazy(() => import('@/pages/user/BatchImagePage'))
const KeysPage = lazy(() => import('@/pages/user/KeysPage'))
const UsagePage = lazy(() => import('@/pages/user/UsagePage'))
const ChannelsPage = lazy(() => import('@/pages/user/ChannelsPage'))
const MonitorPage = lazy(() => import('@/pages/user/MonitorPage'))
const SubscriptionsPage = lazy(() => import('@/pages/user/SubscriptionsPage'))
const BillingPage = lazy(() => import('@/pages/user/PurchasePage').then((module) => ({ default: module.BillingPage })))
const PaymentCheckoutPage = lazy(() => import('@/pages/user/PaymentCheckoutPage'))
const PurchasePage = lazy(() => import('@/pages/user/PurchasePage'))
const OrdersPage = lazy(() => import('@/pages/user/OrdersPage'))
const RedeemPage = lazy(() => import('@/pages/user/RedeemPage'))
const AffiliatePage = lazy(() => import('@/pages/user/AffiliatePage'))
const ProfilePage = lazy(() => import('@/pages/user/ProfilePage'))
const McpPage = lazy(() => import('@/pages/user/McpPage'))
const KeyUsagePage = lazy(() => import('@/pages/user/KeyUsagePage'))
const ModelPlazaPage = lazy(() => import('@/pages/user/ModelPlazaPage'))
const PaymentResultPage = lazy(() => import('@/pages/user/PaymentResultPage'))
const McpAuthorizePage = lazy(() => import('@/pages/auth/McpAuthorizePage'))
function ScrollToLocation({ pathname, hash }: { pathname: string; hash: string }) {
  useEffect(() => {
    if (!hash) {
      window.scrollTo(0, 0)
      return
    }
    let id: string
    try {
      id = decodeURIComponent(hash.slice(1))
    } catch {
      return
    }
    const frame = window.requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView())
    return () => window.cancelAnimationFrame(frame)
  }, [pathname, hash])
  return null
}

function LegacyOrdersRedirect() {
  const { search, hash } = useLocation()
  return <Navigate to={{ pathname: BILLING_ORDERS_PATH, search, hash }} replace />
}

function LegalDocumentPage() {
  const { documentId } = useParams<{ documentId: string }>()
  const { text } = usePortalPreferences()
  const { settings, name } = useSiteBrand()
  const documents = settings?.login_agreement_documents ?? []
  const content = documents.find((document) => document.id === documentId)
  return (
    <article className="mx-auto max-w-3xl px-5 py-16 sm:px-8">
      <h1 className="text-3xl font-semibold tracking-tight">{content?.title || text('app.legalDocument')}</h1>
      <div className="mt-6 rounded-lg border bg-card p-6">
        {content?.content_md ? <MarkdownDocument source={content.content_md} /> : <p className="text-muted-foreground">{text('app.hasNotConfiguredThisDocumentYet', { name })}</p>}
      </div>
    </article>
  )
}

export default function App() {
  const { name, logo, settings, liveSiteName } = useSiteBrand()
  const { text } = usePortalPreferences()
  const location = useLocation()
  const navigate = useNavigate()
  const signedIn = useAuthStore((state) => state.status === 'authenticated'
    && (!settings?.backend_mode_enabled || state.user?.role === 'admin'))
  const path = location.pathname.toLowerCase().replace(/\/+$/, '')
  const externalPopup = path === '/payment/stripe-popup' && new URLSearchParams(location.search).has('handoff')
  const showPayment = signedIn && isPaymentPath(path) && !externalPopup
  const source = showPayment ? paymentBackground(location) : undefined
  const background = source ?? (showPayment ? { pathname: '/purchase', search: '', hash: '', state: null, key: 'payment-billing' } : location)
  const focusId = source?.pathname === '/purchase/add-funds' ? 'purchase-create-order' : source?.pathname === '/purchase' ? BILLING_RECHARGE_TRIGGER_ID : undefined
  function closePayment() {
    if (source) void navigate(-1)
    else void navigate('/purchase', { replace: true })
  }

  useEffect(observeFocusModality, [])
  useEffect(() => { rememberSiteName(liveSiteName) }, [liveSiteName])
  useEffect(() => {
    document.title = text('app.documentTitle', { name })
  }, [name, text])
  useEffect(() => {
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!favicon) return
    favicon.href = DEFAULT_SITE_LOGO
    favicon.type = 'image/svg+xml'
    if (logo === DEFAULT_SITE_LOGO) return
    const image = new Image()
    image.referrerPolicy = 'no-referrer'
    image.onload = () => { favicon.removeAttribute('type'); favicon.href = logo }
    image.src = logo
    return () => { image.onload = null }
  }, [logo])

  return (
    <>
    <Suspense fallback={<PortalLoadingScreen />}>
      <ScrollToLocation pathname={background.pathname} hash={background.hash} />
      <Routes location={background}>
        <Route path="/" element={<Navigate to="/home" replace />} />
        <Route element={<PublicLayout />}>
          <Route path="/home" element={<HomePage />} />
          <Route path="/key-usage" element={<KeyUsagePage />} />
          <Route path="/model-plaza" element={<ModelPlazaPage />} />
          <Route path="/legal/:documentId" element={<LegalDocumentPage />} />
        </Route>
        <Route path="/payment/result" element={<PaymentResultPage />} />
        <Route element={<AuthLayout />}>
          {['/auth/callback', '/auth/oauth/callback', '/auth/linuxdo/callback', '/auth/wechat/callback', '/auth/dingtalk/callback', '/auth/dingtalk/email-completion', '/auth/oidc/callback'].map((path) => <Route key={path} path={path} element={<OAuthCallbackPage key={path} />} />)}
          <Route path="/auth/wechat/payment/callback" element={<WechatPaymentCallbackPage />} />
          <Route path="/forgot-password" element={<PasswordRecoveryPage key="forgot" />} />
          <Route path="/reset-password" element={<PasswordRecoveryPage key="reset" />} />
        </Route>
        <Route element={<AuthLayout variant="entry" />}>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/email-verify" element={<RegisterPage />} />
        </Route>
        <Route element={<RequireAuth />}>
          <Route path="/payment/qrcode" element={<PaymentCheckoutPage />} />
          <Route path="/payment/stripe" element={<PaymentCheckoutPage />} />
          <Route path="/payment/stripe-popup" element={<PaymentCheckoutPage />} />
          <Route path="/payment/airwallex" element={<PaymentCheckoutPage />} />
          <Route element={<UserLayout />}>
            <Route path="/custom/:id" element={<CustomPage />} />
            <Route path="/models" element={<ModelPlazaPage workspace />} />
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/keys" element={<KeysPage />} />
            <Route path="/batch-image" element={<BatchImagePage />} />
            <Route path="/docs/batch-image" element={<BatchImagePage />} />
            <Route path="/usage" element={<UsagePage />} />
            <Route path="/available-channels" element={<ChannelsPage />} />
            <Route path="/monitor" element={<MonitorPage />} />
            <Route path="/subscriptions" element={<SubscriptionsPage />} />
            <Route path={BILLING_PATH} element={<BillingLayout />}>
              <Route index element={<BillingPage />} />
              <Route path={BILLING_ORDERS_PATH} element={<OrdersPage />} />
            </Route>
            <Route path="/purchase/add-funds" element={<PurchasePage />} />
            <Route path="/orders" element={<LegacyOrdersRedirect />} />
            <Route path="/redeem" element={<RedeemPage />} />
            <Route path="/affiliate" element={<AffiliatePage />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/settings/mcp" element={<McpPage />} />
            <Route path="/oauth/mcp/authorize" element={<McpAuthorizePage />} />
          </Route>
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
    {showPayment && <PaymentDialog title={text('app.billingAndPayment')} wide onClose={closePayment} returnFocus={focusId ? () => document.getElementById(focusId) : undefined}>
      <Suspense fallback={<PortalPanelLoading compact />}>
        <Routes>
          <Route path="/payment/result" element={<PaymentResultPage />} />
          {['qrcode', 'stripe', 'stripe-popup', 'airwallex'].map((method) => <Route key={method} path={`/payment/${method}`} element={<PaymentCheckoutPage />} />)}
        </Routes>
      </Suspense>
    </PaymentDialog>}
    </>
  )
}
