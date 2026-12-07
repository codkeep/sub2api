import { Suspense } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { TabsLink, TabsNavigation, TabsRouteContent } from '@/components/ui/tabs'
import { BILLING_ORDERS_PATH, BILLING_PATH } from '@/lib/billing-paths'
import { usePublicSettingsQuery } from '@/services/query-hooks'
import { PortalPanelLoading } from './PortalLoading'
import { usePortalPreferences } from './portal'

export function BillingLayout() {
  const { text } = usePortalPreferences()
  const { pathname } = useLocation()
  const settings = usePublicSettingsQuery()
  const showOrders = !settings.isPending && !settings.isPlaceholderData && settings.data?.payment_enabled !== false

  return <WorkspacePage title={text('purchase.billing')} className="space-y-5">
    {showOrders && <TabsNavigation aria-label={text('purchase.billing')}>
      <TabsLink to={BILLING_PATH} end>{text('purchase.billingOverview')}</TabsLink>
      <TabsLink to={BILLING_ORDERS_PATH} end>{text('orders.myOrders')}</TabsLink>
    </TabsNavigation>}
    <Suspense fallback={<PortalPanelLoading compact />}>
      <TabsRouteContent key={pathname}><Outlet /></TabsRouteContent>
    </Suspense>
  </WorkspacePage>
}
