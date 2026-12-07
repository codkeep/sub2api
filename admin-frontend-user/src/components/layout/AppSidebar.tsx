import { Activity, ChartNoAxesCombined, CreditCard, Gift, Image, KeyRound, Boxes, House, Link2, Network, Ticket, Wallet, type LucideIcon } from 'lucide-react'
import { NavLink } from 'react-router-dom'

import { BILLING_PATH } from '@/lib/billing-paths'
import { useAuthStore } from '@/stores/auth-store'
import { usePortalPreferences, useSiteBrand } from './portal'

export const portalItems = [
  { path: '/dashboard', messageKey: 'sidebar.link.dashboard', icon: House, section: 'workspace' },
  { path: '/keys', messageKey: 'sidebar.link.keys', icon: KeyRound, section: 'workspace' },
  { path: '/usage', messageKey: 'sidebar.link.usage', icon: ChartNoAxesCombined, section: 'workspace', hideSimple: true },
  { path: '/models', messageKey: 'sidebar.link.models', icon: Boxes, section: 'workspace', flag: 'model_plaza_enabled' },
  { path: '/available-channels', messageKey: 'sidebar.link.availableChannels', icon: Network, section: 'workspace', hideSimple: true, flag: 'available_channels_enabled' },
  { path: '/monitor', messageKey: 'sidebar.link.monitor', icon: Activity, section: 'workspace', flag: 'channel_monitor_enabled' },
  { path: '/batch-image', messageKey: 'sidebar.link.batchImage', icon: Image, section: 'workspace', hideSimple: true, capability: 'batch-image' },
  { path: '/subscriptions', messageKey: 'sidebar.link.subscriptions', icon: CreditCard, section: 'billing', hideSimple: true, flag: 'subscription_enabled' },
  { path: BILLING_PATH, messageKey: 'sidebar.link.purchase', icon: Wallet, section: 'billing', hideSimple: true, flag: 'payment_enabled' },
  { path: '/redeem', messageKey: 'sidebar.link.redeem', icon: Ticket, section: 'billing', hideSimple: true },
  { path: '/affiliate', messageKey: 'sidebar.link.affiliate', icon: Gift, section: 'billing', hideSimple: true, flag: 'affiliate_enabled' },
  { path: '/settings/mcp', messageKey: 'sidebar.link.settingsMcp', icon: Link2, section: 'account', flag: 'mcp_enabled' },
] as const

export function AppSidebar({ collapsed = false, onNavigate, canUseBatchImage = false }: { collapsed?: boolean; onNavigate?: () => void; canUseBatchImage?: boolean }) {
  const { text } = usePortalPreferences()
  const { settings } = useSiteBrand()
  const runMode = useAuthStore((state) => state.runMode)
  const sections = [
    { id: 'workspace', label: text('sidebar.workspace') },
    { id: 'billing', label: text('sidebar.billingBenefits') },
    { id: 'account', label: text('sidebar.account') },
  ] as const
  const customItems = (settings?.custom_menu_items ?? []).filter((item) => item.visibility === 'user').sort((a, b) => a.sort_order - b.sort_order)

  function item(path: string, label: string, Icon: LucideIcon) {
    return (
      <NavLink key={path} to={path} onClick={onNavigate} title={label} aria-label={collapsed ? label : undefined} className="portal-nav-link">
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        {!collapsed && <span className="truncate">{label}</span>}
      </NavLink>
    )
  }

  return (
    <nav aria-label={text('sidebar.userNavigation')} className="portal-nav grid min-h-0 content-start overflow-y-auto overscroll-contain px-2.5" data-icon-only={collapsed}>
      {sections.map((section) => {
        const links = portalItems.filter((entry) => {
          if (entry.section !== section.id) return false
          if ('hideSimple' in entry && runMode === 'simple') return false
          if ('capability' in entry && !canUseBatchImage) return false
          if ('flag' in entry) {
            const value = settings?.[entry.flag]
            return entry.flag === 'subscription_enabled' || entry.flag === 'channel_monitor_enabled' || entry.flag === 'payment_enabled' ? value !== false : value === true
          }
          return true
        })
        if (links.length === 0 && (section.id !== 'account' || customItems.length === 0)) return null
        return (
          <div key={section.id} role="group" aria-label={section.label} className="portal-nav-group grid">
            {!collapsed && <p className="portal-nav-caption" aria-hidden="true">{section.label}</p>}
            {links.map(({ path, messageKey, icon }) => item(path, text(messageKey), icon))}
            {section.id === 'account' && customItems.map((entry) => item(`/custom/${encodeURIComponent(entry.id)}`, entry.label, Link2))}
          </div>
        )
      })}
    </nav>
  )
}

export default AppSidebar
