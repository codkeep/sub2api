import { ArrowRight, ArrowUpRight, Braces, ChartNoAxesCombined, CircleDot, GitBranch, KeyRound, Layers3, Route, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router-dom'

import { Button } from '@/components/ui/button'
import { SiteLogo } from '@/components/layout/SiteLogo'
import { safeWebUrl, usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { api } from '@/services/api'
import { usePanelQuery } from '@/services/query-hooks'
import { useAuthStore } from '@/stores/auth-store'
import styles from './HomePage.module.scss'

function RoutingConsole() {
  const { text } = usePortalPreferences()
  return (
    <figure className={styles.console} aria-label={text('home.apiRoutingExample')}>
      <div className={`${styles.consoleDivider} flex items-center justify-between gap-4 border-b px-5 py-4 sm:px-6`}>
        <div className="flex items-center gap-2.5 text-sm font-medium"><Braces className={`${styles.consoleAccent} size-4`} aria-hidden="true" />{text('home.apiAccess')}</div>
        <span className="text-xs text-muted-foreground">{text('home.exampleFlow')}</span>
      </div>
      <div className="grid gap-5 px-5 py-6 sm:px-6">
        <div className={`${styles.consoleRequest} rounded-lg p-4`}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-sm">
            <span className={styles.consoleAccent}>POST</span><code className="break-all">/v1/messages</code>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">{text('home.authenticateWithYourApiKey')}</p>
        </div>
        <div className={styles.routeFlow}>
          <div className={styles.routeNode}><CircleDot className="size-4" aria-hidden="true" /><span>{text('home.authentication')}</span></div>
          <div className={styles.routeNode}><GitBranch className="size-4" aria-hidden="true" /><span>{text('home.modelRouting')}</span></div>
          <div className={styles.routeNode}><ChartNoAxesCombined className="size-4" aria-hidden="true" /><span>{text('home.usageTracking')}</span></div>
        </div>
        <div className={`${styles.consoleDivider} grid grid-cols-2 gap-4 border-t pt-4 text-xs text-muted-foreground`}>
          <div><span className="mb-1 block">{text('home.routingCriteria')}</span><span className="font-medium text-foreground">{text('home.groupAndModelAccess')}</span></div>
          <div><span className="mb-1 block">{text('home.reportingDimensions')}</span><span className="font-medium text-foreground">{text('home.requestsUsageCost')}</span></div>
        </div>
      </div>
    </figure>
  )
}

export default function HomePage() {
  const { settings, name, logo, docUrl } = useSiteBrand()
  const { text } = usePortalPreferences()
  const authenticated = useAuthStore((state) => state.status === 'authenticated')
  const primaryRoute = authenticated ? '/dashboard' : settings?.registration_enabled ? '/register' : '/login'
  const primaryLabel = authenticated ? text('home.openConsole') : settings?.registration_enabled ? text('home.createAccount') : text('home.signIn')
  const showPlaza = settings?.model_plaza_enabled && (authenticated || !settings.model_plaza_require_auth)
  const channelLink = authenticated && settings?.available_channels_enabled === true
  const customContent = settings?.home_content?.trim()
  const channels = usePanelQuery('channels', [], api.availableChannels, {
    enabled: channelLink && !customContent && !settings?.compact_home_enabled,
    staleTime: 5 * 60_000,
  })
  const availableChannels = channelLink ? (channels.data?.slice(0, 4) ?? []) : []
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
        <Button asChild size="lg"><Link to={authenticated ? '/dashboard' : '/login'}>{authenticated ? primaryLabel : text('home.signIn2')}<ArrowRight aria-hidden="true" /></Link></Button>
      </section>
    )
  }

  const capabilities = [
    { icon: Layers3, title: text('home.unifiedModelAccess'), description: text('home.reachModelsPermittedByYourGroup') },
    { icon: Route, title: text('home.policyBasedRouting'), description: text('home.dispatchRequestsUsingConfiguredGroupsAnd') },
    { icon: ChartNoAxesCombined, title: text('home.usageAndCostVisibility'), description: text('home.reviewUsageByModelApiKey') },
  ]
  const providers = ['Claude', 'GPT', 'Gemini', 'Antigravity']
  const purchaseLink = authenticated && settings?.payment_enabled

  return (
    <>
      <section aria-labelledby="home-heading" className="border-b bg-card">
        <div className={`${styles.shell} grid items-center gap-10 py-14 md:py-20 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)] lg:gap-14 lg:py-24`}>
          <div className="min-w-0">
            <h1 id="home-heading" className={styles.headline}>{text('home.oneGatewayForYourAiModels')}</h1>
            <p className="mt-5 max-w-lg whitespace-pre-line break-words text-base leading-7 text-muted-foreground sm:text-lg sm:leading-8">
              {settings?.site_subtitle?.trim() || text('home.connectToModelsThroughAUnified')}
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button asChild size="lg"><Link to={primaryRoute}>{primaryLabel}<ArrowRight aria-hidden="true" /></Link></Button>
              {docUrl ? <Button asChild size="lg" variant="outline"><a href={docUrl} target="_blank" rel="noopener noreferrer">{text('home.readTheDocs')}<ArrowUpRight aria-hidden="true" /></a></Button>
                : <Button asChild size="lg" variant="outline"><a href="#platform">{text('home.exploreThePlatform')}</a></Button>}
            </div>
          </div>
          <RoutingConsole />
        </div>
      </section>

      <section id="platform" aria-labelledby="platform-title" className="scroll-mt-8 border-b">
        <div className={`${styles.shell} py-14 sm:py-20`}>
          <h2 id="platform-title" className={styles.sectionTitle}>{text('home.fromIntegrationToUsageManagement')}</h2>
          <div className="mt-7 grid overflow-hidden rounded-lg border bg-card md:grid-cols-3">
            {capabilities.map(({ icon: Icon, title, description }) => (
              <article key={title} className="border-b p-6 last:border-b-0 md:border-b-0 md:border-r md:last:border-r-0 lg:p-8">
                <Icon className="size-5 text-accent-foreground" aria-hidden="true" />
                <h3 className="mt-4 font-semibold">{title}</h3>
                <p className="mt-2 max-w-sm text-sm leading-6 text-muted-foreground">{description}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section aria-labelledby="models-title" className="bg-card">
        <div className={`${styles.shell} grid gap-8 py-14 sm:py-20 lg:grid-cols-[minmax(0,.7fr)_minmax(0,1fr)] lg:items-start lg:gap-16`}>
          <div>
            <h2 id="models-title" className={styles.sectionTitle}>{text('home.modelsAndChannels')}</h2>
            <p className="mt-3 max-w-sm text-sm leading-6 text-muted-foreground">{text('home.theGatewaySupportsTheseModelFamilies')}</p>
            {(showPlaza || channelLink || purchaseLink) && <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2">
              {showPlaza && <Link to="/model-plaza" className={styles.textLink}>{text('home.browseModelsAndPricing')}<ArrowRight className="size-4" aria-hidden="true" /></Link>}
              {channelLink && <Link to="/available-channels" className={styles.textLink}>{text('home.viewAvailableChannels')}<ArrowRight className="size-4" aria-hidden="true" /></Link>}
              {purchaseLink && <Link to="/purchase" className={styles.textLink}>{text('home.viewPurchaseOptions')}<ArrowRight className="size-4" aria-hidden="true" /></Link>}
            </div>}
          </div>
          <div className="space-y-4">
            <ul className="grid grid-cols-2 overflow-hidden rounded-lg border bg-background" aria-label={text('home.modelFamilies')}>
              {providers.map((provider) => <li key={provider} className="flex min-w-0 items-center gap-3 border-b p-4 text-sm font-medium odd:border-r [&:nth-last-child(-n+2)]:border-b-0 sm:p-6"><Braces className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="break-all sm:break-normal">{provider}</span></li>)}
            </ul>
            {availableChannels.length > 0 && (
              <ul aria-label={text('home.yourAvailableChannels')} className="divide-y rounded-lg border bg-card">
                {availableChannels.map((channel) => (
                  <li key={channel.name} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3 text-sm">
                    <span className="min-w-0 break-words font-medium">{channel.name}</span>
                    <span className="min-w-0 break-words text-muted-foreground">{channel.platforms.map((platform) => platform.platform).join(' / ')}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      <section className={styles.cta} aria-labelledby="start-title">
        <div className={`${styles.shell} flex flex-col gap-6 py-10 sm:py-14 md:flex-row md:items-center md:justify-between`}>
          <div>
            <h2 id="start-title" className="text-2xl font-semibold tracking-tight">{text('home.connectToTheAiApi')}</h2>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-2"><KeyRound className="size-4" aria-hidden="true" />{text('home.createAKey')}</span>
              <span className="inline-flex items-center gap-2"><ShieldCheck className="size-4" aria-hidden="true" />{text('home.chooseAGroup')}</span>
              <span className="inline-flex items-center gap-2"><ChartNoAxesCombined className="size-4" aria-hidden="true" />{text('home.reviewUsage')}</span>
            </div>
          </div>
          <Button asChild size="lg" className="self-start md:self-auto"><Link to={primaryRoute}>{primaryLabel}<ArrowRight aria-hidden="true" /></Link></Button>
        </div>
      </section>
    </>
  )
}
