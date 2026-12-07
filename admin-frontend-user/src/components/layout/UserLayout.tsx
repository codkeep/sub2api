import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react'
import { Link, Navigate, Outlet, useLocation } from 'react-router-dom'

import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { PortalModal } from '@/components/common/PortalDialog'
import { Button } from '@/components/ui/button'
import { useBatchImageAccess } from '@/services/batch-image-access'
import { useAppStore } from '@/stores/app-store'
import { useAuthStore } from '@/stores/auth-store'
import AccountMenu from './AccountMenu'
import AppHeader from './AppHeader'
import AppSidebar from './AppSidebar'
import { PortalLoadingScreen, PortalPanelLoading } from './PortalLoading'
import { usePortalPreferences, useSiteBrand } from './portal'
import { SiteLogo } from './SiteLogo'

const AccountSettings = lazy(() => import('@/pages/user/ProfilePage').then((module) => ({ default: module.AccountSettings })))

export function RequireAuth() {
  const status = useAuthStore((state) => state.status)
  const user = useAuthStore((state) => state.user)
  const { settings } = useSiteBrand()
  const { pathname, search, hash } = useLocation()
  if (status === 'initializing') {
    return <PortalLoadingScreen phase="session" />
  }
  if (status !== 'authenticated') {
    return <Navigate to={`/login?${new URLSearchParams({ redirect: `${pathname}${search}${hash}` })}`} replace />
  }
  if (settings?.backend_mode_enabled && user?.role !== 'admin') return <Navigate to="/login" replace />
  return <Outlet />
}

function WorkspaceBrand({ collapsed = false }: { collapsed?: boolean }) {
  const { name, logo } = useSiteBrand()
  return <Link to="/dashboard" title={name} aria-label={name} className="flex min-w-0 items-center gap-2 rounded-sm font-semibold tracking-tight focus-visible:outline focus-visible:outline-2">
    <SiteLogo src={logo} size={22} className="size-[1.375rem] rounded-[5px]" />
    {!collapsed && <span className="truncate">{name}</span>}
  </Link>
}

export default function UserLayout() {
  const { text } = usePortalPreferences()
  const { allowed: canUseBatchImage } = useBatchImageAccess()
  const collapsed = useAppStore((state) => state.sidebar.collapsed)
  const setCollapsed = useAppStore((state) => state.setSidebarCollapsed)
  const drawerTrigger = useRef<HTMLButtonElement>(null)
  const settingsTrigger = useRef<HTMLButtonElement | null>(null)
  const [drawerPath, setDrawerPath] = useState<string | null>(null)
  const [settingsPath, setSettingsPath] = useState<string | null>(null)
  const { pathname } = useLocation()
  const drawerOpen = drawerPath === pathname
  const settingsOpened = settingsPath === pathname
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)')
    const closeOnDesktop = (event: MediaQueryListEvent) => { if (event.matches) setDrawerPath(null) }
    desktop.addEventListener('change', closeOnDesktop)
    return () => desktop.removeEventListener('change', closeOnDesktop)
  }, [])

  function openSettings(trigger: HTMLButtonElement | null, fromDrawer = false) {
    settingsTrigger.current = fromDrawer ? drawerTrigger.current : trigger
    setDrawerPath(null)
    setSettingsPath(pathname)
  }

  return (
    <div className="portal-shell min-h-dvh" data-collapsed={collapsed}>
      <a href="#main-content" className="sr-only z-50 focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground">{text('userLayout.skipToContent')}</a>
      <aside className="portal-rail sticky top-0 z-20 hidden h-dvh min-w-0 flex-col lg:flex">
        <div className={`flex min-h-12 min-w-0 items-center gap-1 px-3 ${collapsed ? 'flex-wrap justify-center px-1 pt-2' : 'justify-between'}`}>
          <WorkspaceBrand collapsed={collapsed} />
          <Button variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground" aria-label={collapsed ? text('userLayout.expandSidebar') : text('userLayout.collapseSidebar')} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}</Button>
        </div>
        <AppSidebar collapsed={collapsed} canUseBatchImage={canUseBatchImage} />
        <AccountMenu collapsed={collapsed} onSettings={(trigger) => openSettings(trigger)} />
      </aside>
      <Dialog open={drawerOpen} onOpenChange={(open) => setDrawerPath(open ? pathname : null)}>
        <DialogContent className="portal-drawer" aria-describedby={undefined} onCloseAutoFocus={(event) => { if (settingsOpened) event.preventDefault() }}>
          <div className="flex h-full min-h-0 flex-col">
            <div className="flex items-center justify-between gap-3 px-3 py-2">
              <DialogTitle className="sr-only">{text('userLayout.userNavigation')}</DialogTitle>
              <WorkspaceBrand />
              <DialogClose asChild><Button type="button" variant="ghost" size="icon" aria-label={text('userLayout.closeSidebar')}><X aria-hidden="true" /></Button></DialogClose>
            </div>
            <AppSidebar canUseBatchImage={canUseBatchImage} onNavigate={() => setDrawerPath(null)} />
            <AccountMenu onSettings={(trigger) => openSettings(trigger, true)} onNavigate={() => setDrawerPath(null)} />
          </div>
        </DialogContent>
        <div className="portal-workspace min-w-0">
          <AppHeader menuTrigger={drawerTrigger} />
          <main id="main-content" tabIndex={-1} className="portal-main"><Suspense fallback={<PortalPanelLoading />}><Outlet /></Suspense></main>
        </div>
      </Dialog>
      {settingsOpened && <PortalModal className="portal-account-settings" aria-describedby={undefined} onClose={() => setSettingsPath(null)} returnFocus={() => settingsTrigger.current}>
        {(close) => <>
          <DialogTitle className="sr-only">{text('userLayout.accountSettings')}</DialogTitle>
          <Suspense fallback={<PortalPanelLoading compact />}><AccountSettings onClose={close} /></Suspense>
        </>}
      </PortalModal>}
    </div>
  )
}
