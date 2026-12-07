import { ArrowLeft, LoaderCircle } from 'lucide-react'
import { Link, Outlet } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { AuthEntryStory } from './AuthEntryStory'
import { BrandLink, PreferenceControls } from './PublicLayout'
import { usePortalPreferences, useSiteBrand } from './portal'
import '@/styles/auth-entry.css'

export default function AuthLayout({ variant = 'utility' }: { variant?: 'entry' | 'utility' }) {
  const { text } = usePortalPreferences()
  const { settingsPending, settingsError, reloadSettings } = useSiteBrand()
  const homeLabel = text('auth.layout.backToHome')
  const entry = variant === 'entry'
  const settingsStatus = settingsPending ? (
    <p className="mb-5 flex items-center gap-2 text-sm text-muted-foreground" role="status">
      {entry && <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden="true" />}
      {text('auth.layout.loadingSiteSettings')}
    </p>
  ) : settingsError ? (
    <div className={`mb-5 flex flex-wrap items-center justify-between gap-3 rounded-md p-3 text-sm ${entry ? 'bg-muted' : 'border border-destructive/30'}`}>
      <p role="alert">{text('auth.layout.siteSettingsCouldNotBeLoaded')}</p>
      <Button size="sm" variant="outline" onClick={() => void reloadSettings()}>{text('common.retry')}</Button>
    </div>
  ) : null

  if (entry) return (
    <div className="auth-entry">
      <header className="auth-entry-header">
        <BrandLink />
        <div className="auth-entry-actions">
          <Button asChild variant="ghost" className="auth-entry-home">
            <Link to="/home" aria-label={homeLabel} title={homeLabel}>
              <ArrowLeft aria-hidden="true" /><span>{homeLabel}</span>
            </Link>
          </Button>
          <PreferenceControls />
        </div>
      </header>
      <div className="auth-entry-grid">
        <main className="auth-entry-main">
          <div className="auth-entry-content">
            {settingsStatus}
            <Outlet />
          </div>
        </main>
        <AuthEntryStory />
      </div>
    </div>
  )

  return <div className="min-h-dvh bg-background">
    <header className="relative mx-auto flex min-h-[4.25rem] max-w-[62rem] items-center justify-center px-4 sm:px-6">
      <BrandLink />
      <div className="absolute right-2 top-1/2 -translate-y-1/2 sm:right-6"><PreferenceControls /></div>
    </header>
    <main className="mx-auto w-full max-w-[34rem] px-5 pb-12 pt-6 sm:px-8 sm:pt-12">
      <Link to="/home" className="mb-6 inline-flex items-center gap-1.5 rounded-sm text-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"><ArrowLeft className="size-3.5" aria-hidden="true" />{homeLabel}</Link>
      {settingsStatus}
      <Outlet />
    </main>
  </div>
}
