import { ExternalLink } from 'lucide-react'
import { useParams } from 'react-router-dom'
import MarkdownDocument from '@/components/common/MarkdownDocument'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { PageState } from '@/components/common/PageState'
import { safeWebUrl, usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { getCustomPage } from '@/services/api'
import { usePanelQuery } from '@/services/query-hooks'
import { QueryResult } from './shared'

export default function CustomPage() {
  const { id } = useParams()
  const { settings, settingsPending, settingsError, reloadSettings } = useSiteBrand()
  const { dark, locale, text } = usePortalPreferences()
  const item = settings?.custom_menu_items?.find((entry) => entry.visibility === 'user' && entry.id === id)
  const slug = item?.page_slug?.trim() || ''
  const document = usePanelQuery('custom-page', [slug], (signal) => getCustomPage(slug, signal), { enabled: Boolean(slug) })
  if (settingsPending) return <PageState loading />
  if (settingsError) return <PageState title={text('customPage.settingsFailed')} action={<Button onClick={() => void reloadSettings()}>{text('common.retry')}</Button>} />
  if (!item) return <PageState title={text('customPage.notFound')} description={text('customPage.notPublished')} />
  if (slug) return <WorkspacePage title={item.label}>
    <QueryResult query={document}>{(source) => <article className="min-w-0"><MarkdownDocument source={source} slug={slug} /></article>}</QueryResult>
  </WorkspacePage>
  const web = safeWebUrl(item.url, true)
  if (!web) return <PageState title={item.label} description={text('customPage.invalidLink')} />
  const url = new URL(web, window.location.origin)
  // Presentation hints only. Account identity and panel credentials never leave this application.
  url.searchParams.set('theme', dark ? 'dark' : 'light')
  url.searchParams.set('lang', locale)
  return <WorkspacePage title={item.label} className="space-y-3">
    <div className="flex justify-end"><Button variant="outline" size="sm" asChild><a href={url.href} target="_blank" rel="noopener noreferrer">{text('customPage.openInNewWindow')} <ExternalLink className="size-3.5" aria-hidden="true" /></a></Button></div>
    <iframe title={item.label} className="min-h-[65dvh] w-full rounded-lg border bg-card" src={url.href} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" />
  </WorkspacePage>
}
