import { useState } from 'react'
import { Copy, Plug, RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { WorkspacePage } from '@/components/layout/WorkspacePage'
import { PageState, errorText } from '@/components/common/PageState'
import { PortalDialog } from '@/components/common/PortalDialog'
import { usePortalPreferences } from '@/components/layout/portal'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { mcpAPI, type McpGrant } from '@/services/api'
import { usePanelMutation, usePanelQuery, usePublicSettingsQuery } from '@/services/query-hooks'
import { dateTime, QueryResult, Section } from './shared'

function statusOf(grant: McpGrant) {
  if (grant.revoked_at) return 'revoked'
  if (grant.invalidated) return 'invalidated'
  return new Date(grant.expires_at).getTime() > Date.now() ? 'active' : 'expired'
}

export function McpPage() {
  const { text } = usePortalPreferences()
  const settings = usePublicSettingsQuery()
  const enabled = settings.data?.mcp_enabled === true
  const config = usePanelQuery('mcp', ['config'], mcpAPI.config, { enabled })
  const grants = usePanelQuery('mcp', ['grants'], mcpAPI.grants, { enabled })
  const [target, setTarget] = useState<McpGrant | null>(null)
  const revoke = usePanelMutation(mcpAPI.revokeGrant, ['mcp'])
  const labels = {
    active: text('mcp.active'), expired: text('mcp.expired'),
    invalidated: text('mcp.invalidated'), revoked: text('mcp.revoked'),
  }
  function close() { setTarget(null); revoke.reset() }
  async function copy(resource: string) {
    try { await navigator.clipboard.writeText(resource); toast.success(text('mcp.serverUrlCopied')) }
    catch { toast.error(text('mcp.clipboardUnavailableCopyTheUrlManually')) }
  }

  return <WorkspacePage title={text('mcp.mcpConnections')} className="space-y-6">
    {!settings.data ? <QueryResult query={settings}>{() => null}</QueryResult> : !enabled ? <PageState empty={text('mcp.mcpIsNotEnabledForThis')} /> : <>
      <Section title={text('mcp.connectAnAiAssistant')}>
        <p className="flex items-start gap-2 text-sm text-muted-foreground"><Plug className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{text('mcp.useARemoteMcpClientThat')}</p>
        <QueryResult query={config}>{({ resource }) => <div className="space-y-1.5">
          <label htmlFor="mcp-endpoint" className="text-sm font-medium">{text('mcp.serverUrl')}</label>
          <div className="flex flex-col gap-2 sm:flex-row"><Input id="mcp-endpoint" className="min-w-0 font-mono text-xs" readOnly value={resource} onFocus={(event) => event.currentTarget.select()} /><Button variant="outline" className="shrink-0" disabled={!resource} onClick={() => void copy(resource)}><Copy aria-hidden="true" />{text('mcp.copyUrl')}</Button></div>
        </div>}</QueryResult>
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-muted-foreground">
          <li>{text('mcp.addARemoteMcpServerIn')}</li>
          <li>{text('mcp.chooseConnectOrSignInThen')}</li>
          <li>{text('mcp.chooseReadOnlyOrReadWrite')}</li>
        </ol>
      </Section>
      <Section title={text('mcp.authorizedApps')}
        actions={<Button variant="outline" size="sm" disabled={grants.isFetching || revoke.isPending} onClick={() => void grants.refetch()}><RefreshCw aria-hidden="true" />{text('mcp.refreshGrants')}</Button>}>
        <p className="text-sm text-muted-foreground">{text('mcp.revokingAccessDisconnectsTheAppTo')}</p>
        <QueryResult query={grants}>{(rows) => {
          const personal = (rows ?? []).filter((row) => row.scope === 'user')
          if (!personal.length) return <PageState empty={text('mcp.noAppsHaveBeenAuthorizedYet')} />
          return <ul className="divide-y rounded-lg border">{personal.map((grant) => {
            const status = statusOf(grant)
            return <li key={grant.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3.5">
              <div className="min-w-0 flex-1 basis-56 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2"><ShieldCheck className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span className="break-all text-sm font-semibold">{grant.client_name}</span><Badge variant="outline">{grant.read_only ? text('mcp.readOnly') : text('mcp.readAndWrite')}</Badge><Badge variant="secondary">{labels[status]}</Badge></div>
                <p className="truncate font-mono text-xs text-muted-foreground" title={grant.client_id}>{grant.client_id}</p>
                <dl className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
                  <div><dt className="inline">{text('mcp.granted')}</dt><dd className="inline">{dateTime(grant.created_at)}</dd></div>
                  <div><dt className="inline">{text('mcp.expires')}</dt><dd className="inline">{dateTime(grant.expires_at)}</dd></div>
                  <div><dt className="inline">{text('mcp.lastUsed')}</dt><dd className="inline">{grant.last_used_at ? dateTime(grant.last_used_at) : text('mcp.never')}</dd></div>
                </dl>
              </div>
              {status === 'active' && <Button variant="outline" size="sm" onClick={() => setTarget(grant)}>{text('mcp.revokeAccess')}</Button>}
            </li>
          })}</ul>
        }}</QueryResult>
      </Section>
    </>}
    {target && <PortalDialog title={text('mcp.revokeAppAccess')} busy={revoke.isPending} onClose={close}>
      <p className="break-words text-sm text-muted-foreground">{text('mcp.willLoseAccessYouCanAuthorize', { name: target.client_name })}</p>
      {revoke.error && <p role="alert" className="mt-3 text-sm text-destructive">{errorText(revoke.error)}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={revoke.isPending} onClick={close}>{text('common.cancel')}</Button><Button variant="destructive" disabled={revoke.isPending} onClick={() => {
        if (revoke.isPending) return
        revoke.mutate(target.id, { onSuccess: () => { close(); toast.success(text('mcp.accessRevoked')) } })
      }}>{revoke.isPending ? text('mcp.revoking') : text('mcp.revokeAccess')}</Button></div>
    </PortalDialog>}
  </WorkspacePage>
}
export default McpPage
