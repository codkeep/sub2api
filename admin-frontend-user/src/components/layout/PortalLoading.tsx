import { Skeleton } from '@/components/ui/skeleton'

import { SiteLogo } from './SiteLogo'
import { DEFAULT_SITE_LOGO, usePortalPreferences, useSiteBrand } from './portal'

export function PortalLoadingScreen({ phase }: { phase?: 'session' }) {
  const { text } = usePortalPreferences()
  const { name } = useSiteBrand()
  const label = phase === 'session' ? text('loading.restoringYourSession')
    : text('loading.loadingThePortal')

  return <main className="portal-loading-screen">
    <div className="portal-loading-content">
      <span className="portal-loading-mark"><SiteLogo src={DEFAULT_SITE_LOGO} size={38} /></span>
      <p className="portal-loading-name">{name}</p>
      <p className="portal-loading-status" role="status">{label}</p>
      <span className="portal-loading-line" aria-hidden="true" />
    </div>
  </main>
}

export function PortalPanelLoading({ compact = false }: { compact?: boolean }) {
  const { text } = usePortalPreferences()
  return <div className={compact ? 'space-y-4 p-6' : 'space-y-5'}>
    <span className="sr-only" role="status">{text('loading.loadingContent')}</span>
    <div aria-hidden="true" className="space-y-2.5">
      <Skeleton className="h-6 w-36" />
      <Skeleton className="h-3 w-1/2 max-w-64" />
    </div>
    <div aria-hidden="true" className="divide-y rounded-xl border bg-card">
      {(compact ? [0, 1] : [0, 1, 2]).map((row) => <div key={row} className="grid grid-cols-[minmax(0,1fr)_4rem] items-center gap-4 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_4rem]">
        <Skeleton className="h-3 w-3/4 max-w-44" />
        <Skeleton className="hidden h-3 w-2/3 max-w-32 sm:block" />
        <Skeleton className="h-3 w-12 justify-self-end" />
      </div>)}
    </div>
  </div>
}
