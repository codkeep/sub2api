import { ArrowRight, ArrowUpRight, Globe2, Menu, Moon, Sun } from 'lucide-react'
import { useRef } from 'react'
import { Link } from 'react-router-dom'

import { BrandLink } from '@/components/layout/PublicLayout'
import { SiteLogo } from '@/components/layout/SiteLogo'
import { safeWebUrl, usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { MessageKey, Translate } from '@/i18n'
import { api } from '@/services/api'
import { usePanelQuery } from '@/services/query-hooks'
import { useAuthStore } from '@/stores/auth-store'
import { gatewayApiBase } from './home/gateway-api-base'
import { HomeGatewayPreview } from './home/HomeGatewayPreview'
import { HomeQuickstart } from './home/HomeQuickstart'
import { HomeFeatures, HomeModels } from './home/HomeSections'
import styles from './HomePage.module.scss'

const sectionLinks = [
  ['#platform', 'home.navFeatures'],
  ['#models', 'home.navModels'],
  ['#quickstart', 'home.navQuickstart'],
] as const satisfies readonly (readonly [string, MessageKey])[]

type Brand = ReturnType<typeof useSiteBrand>

function HomeHeader({ docUrl, consoleRoute, consoleLabel }: { docUrl?: string; consoleRoute: string; consoleLabel: string }) {
  const { text, locale, dark, setLocale, toggleTheme } = usePortalPreferences()
  const nextLocale = locale === 'zh' ? 'en' : 'zh'
  const languageLabel = text(nextLocale === 'en' ? 'publicNav.switchToEnglish' : 'publicNav.switchToChinese')
  const themeLabel = text(dark ? 'publicNav.lightAppearance' : 'publicNav.darkAppearance')
  const ThemeIcon = dark ? Sun : Moon
  const menuTrigger = useRef<HTMLButtonElement>(null)

  return (
    <header className={styles.header}>
      <div className={`${styles.wrap} ${styles.headerInner}`}>
        <BrandLink />
        <nav className={styles.headerNav} aria-label={text('publicNav.mainNavigation')}>
          {sectionLinks.map(([href, label]) => <a key={href} href={href}>{text(label)}</a>)}
        </nav>
        <div className={styles.headerActions}>
          <Button variant="ghost" size="sm" className={styles.preference} onClick={() => setLocale(nextLocale)} aria-label={languageLabel} title={languageLabel}>
            <Globe2 aria-hidden="true" /><span>{nextLocale === 'en' ? 'EN' : '简中'}</span>
          </Button>
          <Button variant="ghost" size="icon" className={styles.preference} onClick={toggleTheme} aria-label={themeLabel} title={themeLabel}>
            <ThemeIcon aria-hidden="true" />
          </Button>
          <Button asChild variant="secondary" className={styles.consoleButton}><Link to={consoleRoute}>{consoleLabel}<ArrowUpRight aria-hidden="true" /></Link></Button>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button ref={menuTrigger} variant="ghost" size="icon" className={`${styles.preference} ${styles.menuToggle}`} aria-label={text('publicNav.navigationMenu')}><Menu aria-hidden="true" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="portal-popover min-w-44 data-[state=closed]:pointer-events-none"
              aria-label={text('publicNav.mobileNavigation')}
              onInteractOutside={(event) => {
                // Let the trigger toggle the menu while Radix still renders the closing animation.
                const target = event.detail.originalEvent.target
                if (target instanceof Node && menuTrigger.current?.contains(target)) event.preventDefault()
              }}
            >
              {sectionLinks.map(([href, label]) => <DropdownMenuItem key={href} asChild><a href={href}>{text(label)}</a></DropdownMenuItem>)}
              <DropdownMenuItem asChild><Link to="/key-usage">{text('publicNav.keyUsage')}</Link></DropdownMenuItem>
              {docUrl && <DropdownMenuItem asChild><a href={docUrl} target="_blank" rel="noopener noreferrer">{text('publicNav.documentation')}<ArrowUpRight aria-hidden="true" /></a></DropdownMenuItem>}
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild><Link to={consoleRoute}>{consoleLabel}<ArrowUpRight aria-hidden="true" /></Link></DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </header>
  )
}

function HomeFooter({ name, docUrl, settings, text }: Pick<Brand, 'name' | 'docUrl' | 'settings'> & { text: Translate }) {
  return (
    <footer className={styles.footer}>
      <div className={`${styles.wrap} ${styles.footerInner}`}>
        <p>{text('home.copyright', { year: new Date().getFullYear(), name })}</p>
        <div className={styles.footerLinks}>
          <Link to="/key-usage">{text('publicNav.keyUsage')}</Link>
          {docUrl && <a href={docUrl} target="_blank" rel="noopener noreferrer">{text('publicNav.documentation')}<ArrowUpRight aria-hidden="true" /></a>}
          {settings?.login_agreement_documents?.map(({ id, title }) => <Link key={id} to={`/legal/${encodeURIComponent(id)}`}>{title}</Link>)}
          {settings?.contact_info && <span>{settings.contact_info}</span>}
          <a href="https://github.com/Wei-Shaw/sub2api" target="_blank" rel="noopener noreferrer">GitHub<ArrowUpRight aria-hidden="true" /></a>
        </div>
      </div>
    </footer>
  )
}

export default function HomePage() {
  const { settings, name, logo, docUrl } = useSiteBrand()
  const { text } = usePortalPreferences()
  const authenticated = useAuthStore((state) => state.status === 'authenticated'
    && (!settings?.backend_mode_enabled || state.user?.role === 'admin'))
  const consoleRoute = authenticated ? '/dashboard' : '/login'
  const consoleLabel = text(authenticated ? 'home.openConsole' : 'publicNav.signIn')
  const canRegister = !settings?.backend_mode_enabled && settings?.registration_enabled === true
  const primaryRoute = !authenticated && canRegister ? '/register' : consoleRoute
  const primaryLabel = text(authenticated ? 'home.openConsole' : canRegister ? 'home.createAccount' : 'home.signIn')
  const showPlaza = settings?.model_plaza_enabled === true && (authenticated || !settings.model_plaza_require_auth)
  const showChannels = authenticated && settings?.available_channels_enabled === true
  const customContent = settings?.home_content?.trim()
  const channels = usePanelQuery('channels', [], api.availableChannels, {
    enabled: showChannels && !customContent && !settings?.compact_home_enabled,
    staleTime: 5 * 60_000,
  })

  if (customContent) {
    const iframeSource = safeWebUrl(customContent)
    return iframeSource ? (
      <iframe title={name} src={iframeSource} referrerPolicy="no-referrer" allowFullScreen className="block h-dvh w-full border-0" />
    ) : (
      <iframe title={name} srcDoc={customContent} sandbox="" referrerPolicy="no-referrer" className="block h-dvh w-full border-0" />
    )
  }

  if (settings?.compact_home_enabled) {
    return (
      <section id="platform" className="mx-auto flex min-h-[65vh] max-w-3xl flex-col items-start justify-center gap-6 px-5 py-16 sm:px-8">
        <SiteLogo src={logo} size={64} className="size-16 rounded-lg" />
        <h1 className="break-all text-4xl font-semibold tracking-tight sm:text-5xl">{name}</h1>
        <p className="max-w-lg whitespace-pre-line break-words text-lg text-muted-foreground">{settings.site_subtitle || text('home.accessAndManageAiModelApis')}</p>
        <Button asChild size="lg"><Link to={consoleRoute}>{text(authenticated ? 'home.openConsole' : 'home.signIn')}<ArrowRight aria-hidden="true" /></Link></Button>
      </section>
    )
  }

  const apiBase = gatewayApiBase(settings?.api_base_url)
  return (
    <div className={styles.page}>
      <a className={styles.skipLink} href="#main-content">{text('publicNav.skipToContent')}</a>
      <HomeHeader docUrl={docUrl} consoleRoute={consoleRoute} consoleLabel={consoleLabel} />
      <main id="main-content" tabIndex={-1}>
        <section className={`${styles.wrap} ${styles.hero}`} aria-labelledby="home-heading">
          <div className={styles.heroCopy}>
            <p className={styles.eyebrow}>{text('home.heroEyebrow')}</p>
            <h1 id="home-heading">{text('home.heroTitle')} <span>{text('home.heroTitleDetail')}</span></h1>
            <p className={styles.heroDescription}>{settings?.site_subtitle?.trim() || text('home.heroDescription')}</p>
            <div className={styles.heroActions}>
              <Button asChild size="lg" className={styles.primaryButton}><Link to={primaryRoute}>{primaryLabel}<ArrowRight aria-hidden="true" /></Link></Button>
              <Button asChild size="lg" variant="secondary"><a href="#quickstart">{text('home.navQuickstart')}</a></Button>
            </div>
          </div>
          <HomeGatewayPreview text={text} apiBase={apiBase} />
        </section>
        <HomeFeatures text={text} />
        <HomeModels text={text} showPlaza={showPlaza} showChannels={showChannels} showPurchase={authenticated && settings?.payment_enabled === true} channels={showChannels ? channels.data?.slice(0, 4) : undefined} />
        <HomeQuickstart text={text} apiBase={apiBase} />
      </main>
      <HomeFooter name={name} docUrl={docUrl} settings={settings} text={text} />
    </div>
  )
}
