import { useState, type ReactNode } from 'react'
import { ArrowRight, ArrowUpRight, BookOpen, Boxes, Cable, Gift, Image, KeyRound, ReceiptText, Terminal, Wallet, X } from 'lucide-react'
import { Link } from 'react-router-dom'
import { PortalDialog } from '@/components/common/PortalDialog'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { Button } from '@/components/ui/button'
import { BILLING_ORDERS_PATH } from '@/lib/billing-paths'
import { formatLocale } from '@/i18n'
import { formatUsd } from '@/lib/number-format'
import { usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { useBatchImageAccess } from '@/services/batch-image-access'
import { api, getPanel } from '@/services/api'
import { useCurrentUserQuery, usePanelQuery } from '@/services/query-hooks'
import type { ApiKey, KeyGroup } from '@/types'
import { useAuthStore } from '@/stores/auth-store'
import { DashboardActivity } from './DashboardActivity'
import { DashboardMetrics, DashboardPlatforms, type PlatformQuotas } from './DashboardMetrics'
import { amount, count, QueryResult } from './shared'
import { KeyEditor } from './KeyEditors'
import { KeySetupDialog } from './KeySetupDialog'

type KeyShortcut = { type: 'create' } | { type: 'setup'; key?: ApiKey }

export default function DashboardPage() {
  const { text, locale } = usePortalPreferences()
  const { settings, docUrl } = useSiteBrand()
  const simple = useAuthStore((state) => state.runMode) === 'simple'
  const [dismissedBalance, setDismissedBalance] = useState(false)
  const [keyShortcut, setKeyShortcut] = useState<KeyShortcut | null>(null)
  const user = useCurrentUserQuery()
  const stats = usePanelQuery('dashboard', [], api.dashboardStats)
  const quotas = usePanelQuery('platform-quotas', [], (signal) => getPanel<PlatformQuotas>('/user/platform-quotas', { signal }), { enabled: !simple })
  const mcp = usePanelQuery('mcp', ['grants'], api.mcp.grants, { enabled: settings?.mcp_enabled === true })
  const { allowed: batchEnabled } = useBatchImageAccess()
  const canPay = !simple && settings?.payment_enabled === true && !settings.payment_balance_disabled
  const modelPath = settings?.model_plaza_enabled ? '/models' : '/available-channels'
  const modelsVisible = Boolean(settings?.model_plaza_enabled || settings?.available_channels_enabled)
  const shortcuts = [
    { title: text('dashboard.connectAnAgent'), note: text('dashboard.manageConnectedAppsWithMcp'), path: '/settings/mcp', icon: Cable, shown: !!settings?.mcp_enabled },
    { title: text('dashboard.compareModels'), note: text('dashboard.browseModelAccessAndPricing'), path: modelPath, icon: Boxes, shown: modelsVisible },
  ].filter(({ shown }) => shown)
  const tools = [
    { title: text('dashboard.batchImages'), note: text('dashboard.submitAndManageImageJobs'), path: '/batch-image', icon: Image, shown: batchEnabled },
    { title: text('dashboard.keyUsage'), note: text('dashboard.lookUpUsageAndRemainingCredits'), path: '/key-usage', icon: KeyRound, shown: true },
    { title: text('dashboard.referrals'), note: text('dashboard.manageReferralsAndRewards'), path: '/affiliate', icon: Gift, shown: !!settings?.affiliate_enabled },
    { title: text('dashboard.orders'), note: text('dashboard.reviewOrdersAndPaymentHistory'), path: BILLING_ORDERS_PATH, icon: ReceiptText, shown: !simple && !!settings?.payment_enabled },
  ].filter(({ shown }) => shown)

  return <WorkspacePage title={text('dashboard.home')} className="space-y-6">
    {canPay && !dismissedBalance && typeof user.data?.balance === 'number' && user.data.balance <= 0 && <div className="portal-callout flex flex-wrap items-center gap-3 rounded-xl px-4 py-3">
      <Wallet className="size-[1.125rem] shrink-0 text-muted-foreground" aria-hidden="true" /><div className="min-w-[10rem] flex-1"><p className="font-semibold">{text('dashboard.yourBalanceIs0')}</p><p className="mt-0.5 text-xs text-muted-foreground">{text('dashboard.addFundsToMakePayAs')}</p></div><Button asChild size="sm"><Link to="/purchase/add-funds">{text('dashboard.addFunds')}</Link></Button><Button type="button" variant="ghost" size="icon" className="size-7 text-muted-foreground" onClick={() => setDismissedBalance(true)} aria-label={text('dashboard.dismissBalanceNotice')}><X /></Button>
    </div>}
    <div className="grid gap-3 sm:grid-cols-3">
      {!simple && <Metric label={text('dashboard.balance')} value={amount(user.data?.balance)} action={canPay && <Button asChild size="sm"><Link to="/purchase/add-funds">{text('dashboard.addFunds')}</Link></Button>} />}
      <Metric label={text('dashboard.spendToday')} value={formatUsd(stats.data?.today_actual_cost, formatLocale(locale), 4)} action={<Button asChild size="sm" variant="secondary"><Link to="/usage">{text('dashboard.usage')}</Link></Button>} />
      {settings?.mcp_enabled ? <Metric label="MCP" value={mcp.data == null ? '—' : text('dashboard.apps', { count: count(mcp.data.length) })} action={<Button asChild size="sm" variant="secondary"><Link to="/settings/mcp">{text('dashboard.connect')}</Link></Button>} /> : <Metric label={text('dashboard.activeApiKeys')} value={count(stats.data?.active_api_keys)} action={<Button asChild size="sm" variant="secondary"><Link to="/keys">{text('dashboard.manage')}</Link></Button>} />}
    </div>
    <div className="space-y-2.5"><DirectoryHeading title={text('dashboard.tools')} note={text('dashboard.usefulToolsForManagingYourWorkspace')} /><div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{tools.map(({ title, note, path, icon: Icon }) => <Link key={path} to={path} className="rounded-xl bg-card p-4 hover:bg-secondary"><Icon className="mb-4 size-5 text-brand" aria-hidden="true" /><p className="text-sm font-semibold">{title}</p><p className="mt-1 text-xs text-muted-foreground">{note}</p></Link>)}</div></div>
    <div className="space-y-2.5"><DirectoryHeading title={text('dashboard.getStarted')} note={text('dashboard.guidesAndShortcutsForBuildingWith')} action={<div className="flex flex-wrap items-center gap-2">
      {docUrl && <Button variant="secondary" size="sm" asChild><a href={docUrl} target="_blank" rel="noreferrer"><BookOpen />{text('dashboard.docs')} <ArrowUpRight /></a></Button>}
      <Button type="button" size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setKeyShortcut({ type: 'create' })}><KeyRound aria-hidden="true" />{text('dashboard.getApiKey')}</Button>
    </div>} /><div className="grid gap-3 sm:grid-cols-3">
        <button type="button" aria-haspopup="dialog" onClick={() => setKeyShortcut({ type: 'setup' })} className="rounded-xl bg-card p-4 text-left hover:bg-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"><div className="mb-3 flex items-center justify-between text-muted-foreground"><Terminal className="size-4" aria-hidden="true" /><ArrowRight className="size-3.5" aria-hidden="true" /></div><p className="font-semibold">{text('dashboard.quickstart')}</p><p className="mt-1 text-xs text-muted-foreground">{text('dashboard.getYourApiKeyBaseUrl')}</p></button>
        {shortcuts.map(({ title, note, path, icon: Icon }) => <Link key={path} to={path} className="rounded-xl bg-card p-4 hover:bg-secondary"><div className="mb-3 flex items-center justify-between text-muted-foreground"><Icon className="size-4" aria-hidden="true" /><ArrowRight className="size-3.5" aria-hidden="true" /></div><p className="font-semibold">{title}</p><p className="mt-1 text-xs text-muted-foreground">{note}</p></Link>)}</div></div>
    <section className="space-y-3 border-t pt-5" aria-label={text('dashboard.usageAtAGlance')}>
      <DirectoryHeading title={text('dashboard.usageAtAGlance')} note={text('dashboard.reviewRequestsSpendAndModelUsage')} />
      <QueryResult query={stats}>{(data) => <DashboardMetrics data={data} frozenBalance={simple ? undefined : user.data?.frozen_balance} text={text} locale={formatLocale(locale)} />}</QueryResult>
      {!simple && <>
        {quotas.error && <QueryResult query={quotas}>{() => null}</QueryResult>}
        <DashboardPlatforms stats={stats.data} quotas={quotas.data?.platform_quotas ?? []} text={text} locale={formatLocale(locale)} />
      </>}
      <DashboardActivity text={text} locale={locale} coreFetching={user.isFetching || stats.isFetching || (!simple && quotas.isFetching)} refreshCore={() => {
        void user.refetch()
        void stats.refetch()
        if (!simple) void quotas.refetch()
      }} />
    </section>
    {keyShortcut && <DashboardKeyDialog target={keyShortcut} onChange={setKeyShortcut} />}
  </WorkspacePage>
}

function DashboardKeyDialog({ target, onChange }: { target: KeyShortcut; onChange: (value: KeyShortcut | null) => void }) {
  const { text } = usePortalPreferences()
  const groups = usePanelQuery('groups', ['available'], api.availableGroups<KeyGroup[]>, { enabled: target.type === 'create', staleTime: 60_000 })
  const onClose = () => onChange(null)
  if (target.type === 'setup') return <KeySetupDialog initialKey={target.key} onClose={onClose} onCreate={() => onChange({ type: 'create' })} />
  if (!groups.data) return <PortalDialog title={text('dashboard.createApiKey')} onClose={onClose}>
    <QueryResult query={groups}>{() => null}</QueryResult>
    {groups.isError && <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => void groups.refetch()} disabled={groups.isFetching}>{text('common.retry')}</Button>}
  </PortalDialog>
  return <KeyEditor groups={Array.isArray(groups.data) ? groups.data : []} onClose={onClose} onSaved={(key) => onChange({ type: 'setup', key })} />
}

function Metric({ label, value, action }: { label: string; value: string; action?: ReactNode }) {
  return <article className="portal-panel-surface flex min-h-[5.75rem] flex-wrap items-end justify-between gap-2 rounded-xl p-4"><div><p className="mb-1 text-xs text-muted-foreground">{label}</p><p className="text-xl font-semibold tabular-nums tracking-tight">{value}</p></div>{action}</article>
}

function DirectoryHeading({ title, note, action }: { title: string; note?: string; action?: ReactNode }) {
  return <div className="flex flex-wrap items-end justify-between gap-2"><div><h2 className="text-base font-semibold tracking-tight">{title}</h2>{note && <p className="mt-0.5 text-xs text-muted-foreground">{note}</p>}</div>{action}</div>
}
