import { useState } from 'react'
import { ArrowUpRight, Globe2, Menu, Moon, Sun } from 'lucide-react'
import { Link, Outlet, useLocation } from 'react-router-dom'

import { Button } from '@/components/ui/button'
import { useAuthStore } from '@/stores/auth-store'
import { usePortalPreferences, useSiteBrand } from './portal'
import { SiteLogo } from './SiteLogo'

export function BrandLink({ to = '/home' }: { to?: string }) {
  const { logo, name } = useSiteBrand()
  return (
    <Link to={to} className="flex min-w-0 items-center gap-3.5 rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
      <SiteLogo src={logo} size={36} className="size-9 rounded-md" />
      <span className="truncate text-base font-semibold tracking-tight">{name}</span>
    </Link>
  )
}

export function PreferenceControls() {
  const { dark, locale, setLocale, text, toggleTheme } = usePortalPreferences()
  const nextLocale = locale === 'zh' ? 'en' : 'zh'
  const languageLabel = text(nextLocale === 'zh' ? 'publicNav.switchToChinese' : 'publicNav.switchToEnglish')
  return (
    <div className="flex items-center gap-0.5">
      <Button variant="ghost" size="icon" onClick={() => setLocale(nextLocale)} aria-label={languageLabel} title={languageLabel}>
        <Globe2 aria-hidden="true" />
      </Button>
      <Button variant="ghost" size="icon" onClick={toggleTheme} aria-label={dark ? text('publicNav.lightAppearance') : text('publicNav.darkAppearance')}>
        {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
      </Button>
    </div>
  )
}

function PublicHeader() {
  const { docUrl, settings } = useSiteBrand()
  const { text } = usePortalPreferences()
  const [open, setOpen] = useState(false)
  const status = useAuthStore((state) => state.status)
  const authenticated = status === 'authenticated'
  const showPlaza = settings?.model_plaza_enabled && (authenticated || !settings.model_plaza_require_auth)
  const navItems = (
    <>
      <Link to="/home#platform" onClick={() => setOpen(false)} className="hover:text-foreground">{text('publicNav.platform')}</Link>
      {showPlaza && <Link to="/model-plaza" onClick={() => setOpen(false)} className="hover:text-foreground">{text('publicNav.modelDirectory')}</Link>}
      <Link to="/key-usage" onClick={() => setOpen(false)} className="hover:text-foreground">{text('publicNav.keyUsage')}</Link>
      {docUrl && <a href={docUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:text-foreground">{text('publicNav.documentation')}<ArrowUpRight className="size-3" aria-hidden="true" /></a>}
    </>
  )
  return (
    <header className="border-b bg-card">
      <div className="mx-auto flex min-h-[4.5rem] max-w-[78rem] items-center justify-between gap-2 px-4 sm:px-8 lg:gap-8">
        <BrandLink />
        <nav aria-label={text('publicNav.mainNavigation')} className="hidden items-center gap-6 text-sm font-medium text-muted-foreground lg:flex">{navItems}</nav>
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <PreferenceControls />
          {authenticated ? (
            <Button asChild className="hidden sm:inline-flex"><Link to="/dashboard">{text('publicNav.openConsole')}</Link></Button>
          ) : (
            <>
              <Button asChild variant="ghost" className="hidden sm:inline-flex"><Link to="/login">{text('publicNav.signIn')}</Link></Button>
              {settings?.registration_enabled && <Button asChild className="hidden sm:inline-flex"><Link to="/register">{text('publicNav.createAccount')}</Link></Button>}
            </>
          )}
          <Button variant="ghost" size="icon" className="lg:hidden" aria-expanded={open} aria-controls="mobile-public-nav" aria-label={text('publicNav.navigationMenu')} onClick={() => setOpen(!open)}><Menu aria-hidden="true" /></Button>
        </div>
      </div>
      {open && (
        <nav id="mobile-public-nav" aria-label={text('publicNav.mobileNavigation')} className="grid gap-4 border-t px-5 py-5 text-sm font-medium text-muted-foreground lg:hidden">
          {navItems}
          <Link to={authenticated ? '/dashboard' : '/login'} onClick={() => setOpen(false)}>{authenticated ? text('publicNav.openConsole') : text('publicNav.signIn')}</Link>
          {!authenticated && settings?.registration_enabled && <Link to="/register" onClick={() => setOpen(false)}>{text('publicNav.createAccount')}</Link>}
        </nav>
      )}
    </header>
  )
}

export function PublicFooter({ compact = false }: { compact?: boolean }) {
  const { name, docUrl, settings } = useSiteBrand()
  const { text } = usePortalPreferences()
  return (
    <footer className="border-t bg-card">
      <div className="mx-auto flex max-w-[78rem] flex-col justify-between gap-4 px-5 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:px-8">
        <p className="break-words">© {new Date().getFullYear()} {name}</p>
        {!compact && (
          <div className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-3">
            {settings?.contact_info && <span className="break-all">{settings.contact_info}</span>}
            {docUrl && <a href={docUrl} target="_blank" rel="noopener noreferrer" className="hover:text-foreground">{text('publicNav.documentation')}</a>}
            {settings?.login_agreement_documents?.map((doc) => (
              <Link key={doc.id} to={`/legal/${encodeURIComponent(doc.id)}`} className="hover:text-foreground">{doc.title}</Link>
            ))}
            <a href="https://github.com/Wei-Shaw/sub2api" target="_blank" rel="noopener noreferrer" className="hover:text-foreground">GitHub</a>
          </div>
        )}
      </div>
    </footer>
  )
}

export default function PublicLayout() {
  const { settings } = useSiteBrand()
  const { text } = usePortalPreferences()
  const { pathname } = useLocation()
  // The landing page and the site-configured override provide their own layout.
  const homeOwnsLayout = /^\/home\/*$/i.test(pathname) && (!settings?.compact_home_enabled || Boolean(settings.home_content?.trim()))
  if (homeOwnsLayout) return <Outlet />

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main-content" className="sr-only z-50 focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground">{text('publicNav.skipToContent')}</a>
      <PublicHeader />
      <main id="main-content" className="flex-1" tabIndex={-1}><Outlet /></main>
      <PublicFooter compact={settings?.compact_home_enabled === true} />
    </div>
  )
}
