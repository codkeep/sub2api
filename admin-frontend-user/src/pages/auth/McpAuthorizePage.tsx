import { useState } from 'react'
import { CircleAlert, ShieldCheck } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import { PageHeader } from '@/components/common/PageHeader'
import { PageState, errorText } from '@/components/common/PageState'
import { safeWebUrl, usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { mcpAPI, type McpAuthorization } from '@/services/api'
import { usePanelMutation, usePanelQuery } from '@/services/query-hooks'
import { useAuthStore } from '@/stores/auth-store'
import { QueryResult, Section } from '@/pages/user/shared'

const required = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'resource'] as const

function readAuthorization(params: URLSearchParams): McpAuthorization | null {
  if ([...required, 'scope', 'state'].some((key) => params.getAll(key).length > 1) || required.some((key) => !params.get(key)?.trim())) return null
  const redirect = safeWebUrl(params.get('redirect_uri'))
  if (params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' || !redirect || redirect.includes('#')) return null
  const target = new URL(redirect)
  if (target.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) return null
  return {
    response_type: 'code',
    client_id: params.get('client_id')!,
    redirect_uri: params.get('redirect_uri')!,
    scope: params.get('scope') ?? undefined,
    state: params.get('state') ?? undefined,
    code_challenge: params.get('code_challenge')!,
    code_challenge_method: 'S256',
    resource: params.get('resource')!,
  }
}

export default function McpAuthorizePage() {
  const { text } = usePortalPreferences()
  const [params] = useSearchParams()
  const authorization = readAuthorization(params)
  return <div className="mx-auto max-w-2xl space-y-5">
    <PageHeader title={text('auth.mcp.authorizeAnMcpApp')} description={text('auth.mcp.reviewTheAppIdentityAndWhat')} />
    {authorization ? <ConsentForm key={params.toString()} authorization={authorization} /> : <>
      <PageState title={text('auth.mcp.invalidOrIncompleteAuthorization')} description={text('auth.mcp.noAccessWasGrantedStartThe')} />
      <Button variant="outline" asChild><Link to="/settings/mcp">{text('auth.mcp.manageMcpConnections')}</Link></Button>
    </>}
  </div>
}

function ConsentForm({ authorization }: { authorization: McpAuthorization }) {
  const { text } = usePortalPreferences()
  const email = useAuthStore((state) => state.user?.email)
  const [readOnly, setReadOnly] = useState(true)
  const [redirectError, setRedirectError] = useState(false)
  const [returning, setReturning] = useState(false)
  const preview = usePanelQuery('mcp-authorize', [{ ...authorization }], async (signal) => {
    const data = await mcpAPI.previewAuthorization(authorization, signal)
    if (data.client_id !== authorization.client_id || data.redirect_uri !== authorization.redirect_uri || data.resource !== authorization.resource || data.scope !== 'mcp' || typeof data.client_name !== 'string') {
      throw new Error(text('auth.mcp.theAuthorizationPreviewDoesNotMatch'))
    }
    return data
  }, { staleTime: 0, gcTime: 0, refetchOnWindowFocus: false })
  const decide = usePanelMutation((decision: { approved: boolean; readOnly: boolean }) => mcpAPI.authorize({ authorization, approved: decision.approved, scope: 'user', read_only: decision.readOnly }), ['mcp'])
  const disabled = decide.isPending || preview.isFetching || !!preview.error || redirectError || returning

  function send(approved: boolean) {
    if (disabled || !preview.data) return
    const expected = new URL(preview.data.redirect_uri)
    decide.mutate({ approved, readOnly: !approved || readOnly }, { onSuccess: ({ redirect_url }) => {
      const safe = safeWebUrl(redirect_url)
      const destination = safe && new URL(safe)
      if (!safe || !destination || destination.origin !== expected.origin || destination.pathname !== expected.pathname || safe.includes('#') || (destination.searchParams.get('state') ?? '') !== (authorization.state ?? '')) {
        setRedirectError(true)
        return
      }
      try { setReturning(true); window.location.assign(destination.href) }
      catch { setReturning(false); setRedirectError(true) }
    } })
  }

  return <>
    <QueryResult query={preview}>{(data) => <Section title={text('auth.mcp.accessRequest')}>
      <form className="space-y-5" aria-busy={decide.isPending || returning} onSubmit={(event) => { event.preventDefault(); send(true) }}>
        <dl className="grid gap-4 rounded-lg border bg-muted/30 p-4 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted-foreground">{text('auth.mcp.appNameProvidedByClient')}</dt><dd className="mt-1 break-all font-semibold">{data.client_name}</dd></div>
          <div><dt className="text-xs text-muted-foreground">{text('auth.mcp.clientId')}</dt><dd className="mt-1 break-all font-mono text-xs">{data.client_id}</dd></div>
          <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">{text('auth.mcp.returnAddress')}</dt><dd className="mt-1 break-all font-medium">{new URL(data.redirect_uri).origin}</dd><dd className="mt-1 break-all font-mono text-xs text-muted-foreground">{data.redirect_uri}</dd></div>
          <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">{text('auth.mcp.requestedService')}</dt><dd className="mt-1 break-all font-mono text-xs">{data.resource}</dd></div>
        </dl>
        <p className="portal-callout flex items-start gap-2 rounded-lg p-3 text-sm"><CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{text('auth.mcp.theAppNameIsNotVerified')}</p>
        <div className="flex gap-2 text-sm"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><div><p className="font-medium">{text('auth.mcp.personalAccountOnly')}</p><p className="mt-0.5 text-xs text-muted-foreground">{text('auth.mcp.theAppCannotAccessOtherUsers')}{email && <> · <span className="break-all">{email}</span></>}</p></div></div>
        <fieldset className="space-y-2" disabled={disabled}>
          <legend className="mb-2 text-sm font-semibold">{text('auth.mcp.appPermissions')}</legend>
          {[
            { readonly: true, label: text('auth.mcp.readOnly'), detail: text('auth.mcp.viewAccountBenefitsModelsUsageAnd') },
            { readonly: false, label: text('auth.mcp.readAndWrite'), detail: text('auth.mcp.canCreateChangeOrDeletePersonal') },
          ].map((choice) => <label className="flex items-start gap-3 rounded-lg border p-3 text-sm" key={String(choice.readonly)}><input className="mt-1" type="radio" name="mcp-permissions" checked={readOnly === choice.readonly} onChange={() => setReadOnly(choice.readonly)} /><span><span className="block font-medium">{choice.label}</span><span className="mt-0.5 block text-xs text-muted-foreground">{choice.detail}</span></span></label>)}
        </fieldset>
        {(decide.error || redirectError) && <p role="alert" className="text-sm text-destructive">{redirectError ? text('auth.mcp.theServerReturnedAnUnexpectedAddress') : errorText(decide.error)}</p>}
        <div className="flex flex-wrap justify-end gap-2 border-t pt-4"><Button type="button" variant="outline" disabled={disabled} onClick={() => send(false)}>{text('auth.mcp.deny')}</Button><Button type="submit" disabled={disabled}>{decide.isPending || returning ? text('auth.mcp.processing') : text('auth.mcp.approveAccess')}</Button></div>
      </form>
    </Section>}</QueryResult>
    {(preview.error || redirectError) && <Button variant="outline" asChild><Link to="/settings/mcp">{text('auth.mcp.manageMcpConnections')}</Link></Button>}
  </>
}
