import { useEffect, useState } from 'react'
import { Copy, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { errorText } from '@/components/common/PageState'
import { usePortalPreferences } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { getPanel, postPanel } from '@/services/api'
import { usePanelMutation, usePanelQuery, useTotpStatusQuery } from '@/services/query-hooks'
import { dateTime, Field, QueryResult, Section } from './shared'

type TotpSetup = { secret: string; qr_code_url: string; setup_token: string }
type VerifyMethod = { method: 'email' | 'password' }
type Proof = { email_code: string } | { password: string }
const domains = ['totp', 'profile', 'current-user']

function Enrollment({ setup, busy, onSubmit, onBack }: { setup: TotpSetup; busy: boolean; onSubmit: (code: string) => void; onBack: () => void }) {
  const { text } = usePortalPreferences()
  const [qr, setQr] = useState<{ source: string; data: string }>()
  const uri = setup.qr_code_url
  useEffect(() => {
    if (!uri?.startsWith('otpauth://totp/')) return
    let active = true
    // Encode locally. Never render the otpauth URI as a remote image URL.
    void import('qrcode').then((module) => module.toDataURL(uri, { width: 288, margin: 3, errorCorrectionLevel: 'M' })).then((data) => { if (active) setQr({ source: uri, data }) }).catch(() => { if (active) setQr({ source: uri, data: '' }) })
    return () => { active = false }
  }, [uri])
  const image = qr?.source === uri ? qr?.data : undefined
  async function copySecret() {
    try { await navigator.clipboard.writeText(setup.secret); toast.success(text('profile.totp.secretCopied')) }
    catch { toast.error(text('profile.totp.clipboardUnavailableSelectTheSecretTo')) }
  }
  return <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); onSubmit(String(new FormData(event.currentTarget).get('totp') ?? '').trim()) }}>
    <div className="space-y-1"><h3 className="text-sm font-semibold">{text('profile.totp.addToYourAuthenticator')}</h3><p className="text-sm text-muted-foreground">{text('profile.totp.scanTheQrCodeOrAdd')}</p></div>
    <div className="grid items-start gap-4 sm:grid-cols-[auto_minmax(0,1fr)]">
      {image && <img width={144} height={144} src={image} className="rounded-lg border bg-white" alt={text('profile.totp.authenticatorSetupQrCode')} />}
      <div className="min-w-0 space-y-2"><p className="text-xs font-medium text-muted-foreground">{text('profile.totp.manualSetupKeyDoNotShare')}</p><code className="block select-all break-all rounded-md border bg-background p-2.5 font-mono text-xs">{setup.secret}</code><Button variant="outline" size="sm" onClick={() => void copySecret()}><Copy aria-hidden="true" />{text('profile.totp.copySecret')}</Button>{uri?.startsWith('otpauth://totp/') && image === '' && <p role="status" className="text-xs text-muted-foreground">{text('profile.totp.qrCodeUnavailableUseTheManual')}</p>}</div>
    </div>
    <div className="max-w-xs"><Field label={text('profile.totp.authenticatorCode')}><Input name="totp" autoComplete="one-time-code" required pattern="[0-9]{6}" maxLength={6} inputMode="numeric" /></Field></div>
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy}>{text('profile.totp.verifyAndEnable')}</Button><Button variant="outline" disabled={busy} onClick={onBack}>{text('profile.totp.cancelSetup')}</Button></div>
  </form>
}

export default function TotpSettings() {
  const { text } = usePortalPreferences()
  const [action, setAction] = useState<'setup' | 'disable' | null>(null)
  const [setup, setSetup] = useState<TotpSetup>()
  const [cooldown, setCooldown] = useState(0)
  const [resendAt, setResendAt] = useState(0)
  const status = useTotpStatusQuery()
  const method = usePanelQuery('totp', ['method'], (signal) => getPanel<VerifyMethod>('/user/totp/verification-method', { signal }), { enabled: status.data?.feature_enabled === true && action !== null && !setup })
  const send = usePanelMutation(() => postPanel('/user/totp/send-code'))
  const begin = usePanelMutation((payload: Proof) => postPanel<TotpSetup>('/user/totp/setup', payload))
  const change = usePanelMutation(({ mode, payload }: { mode: 'enable' | 'disable'; payload: Proof | { setup_token: string; totp_code: string } }) => postPanel(`/user/totp/${mode}`, payload), domains)
  const busy = send.isPending || begin.isPending || change.isPending
  const failure = change.error || begin.error || send.error
  useEffect(() => {
    if (!resendAt) return
    const timer = window.setInterval(() => {
      const next = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000))
      setCooldown(next)
      if (!next) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [resendAt])
  const clear = () => { setAction(null); setSetup(undefined); send.reset(); begin.reset(); change.reset() }
  return <Section title={text('profile.totp.twoFactorAuthentication')}><QueryResult query={status}>{(state) => !state.feature_enabled ? <p className="text-sm text-muted-foreground">{text('profile.totp.authenticatorVerificationIsDisabledForThis')}</p> : <>
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background/60 p-3.5">
      <div className="flex min-w-0 items-start gap-3"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><div><p className="text-sm font-medium">{state.enabled ? text('profile.totp.authenticatorIsEnabled') : text('profile.totp.authenticatorIsOff')}</p><p className="mt-1 text-xs text-muted-foreground">{state.enabled_at && state.enabled ? `${text('profile.totp.enabledOn')} ${dateTime(new Date(state.enabled_at * 1000).toISOString())}` : text('profile.totp.protectSignInsWithASix')}</p></div></div>
      {!action && <Button size="sm" variant={state.enabled ? 'outline' : 'default'} onClick={() => setAction(state.enabled ? 'disable' : 'setup')}>{state.enabled ? text('profile.totp.turnOffAuthenticator') : text('profile.totp.setUpAuthenticator')}</Button>}
    </div>
    {action === 'setup' && setup ? <Enrollment key={setup.setup_token} setup={setup} busy={busy} onBack={clear} onSubmit={(code) => {
      change.mutate({ mode: 'enable', payload: { setup_token: setup.setup_token, totp_code: code } }, { onSuccess: () => { clear(); toast.success(text('profile.totp.authenticatorEnabled')) } })
    }} /> : action && <QueryResult query={method}>{(verification) => <form key={`${action}:${verification.method}`} className="space-y-3" onSubmit={(event) => {
      event.preventDefault()
      const proof = String(new FormData(event.currentTarget).get('proof') ?? '')
      const payload = verification.method === 'email' ? { email_code: proof.trim() } : { password: proof }
      send.reset()
      if (action === 'disable') change.mutate({ mode: 'disable', payload }, { onSuccess: () => { clear(); toast.success(text('profile.totp.authenticatorDisabled')) } })
      else begin.mutate(payload, { onSuccess: (data) => { setSetup(data); begin.reset() } })
    }}>
      <p className="text-sm text-muted-foreground">{action === 'disable' ? text('profile.totp.futureSignInsWillNoLonger') : text('profile.totp.verifyYourAccountBeforeLinkingAn')}</p>
      <div className="flex flex-wrap items-end gap-2"><Field label={verification.method === 'email' ? text('profile.totp.emailVerificationCode') : text('profile.totp.currentPassword')}><Input name="proof" required type={verification.method === 'email' ? 'text' : 'password'} inputMode={verification.method === 'email' ? 'numeric' : undefined} autoComplete={verification.method === 'email' ? 'one-time-code' : 'current-password'} /></Field>{verification.method === 'email' && <Button variant="outline" disabled={busy || cooldown > 0} onClick={() => send.mutate(undefined, { onSuccess: () => { setCooldown(60); setResendAt(Date.now() + 60_000); toast.success(text('profile.totp.codeSent')) } })}>{cooldown ? `${cooldown}s` : text('profile.totp.sendCode')}</Button>}</div>
      <div className="flex flex-wrap gap-2"><Button type="submit" variant={action === 'disable' ? 'destructive' : 'default'} disabled={busy}>{action === 'disable' ? text('profile.totp.confirmRemoval') : text('common.continue')}</Button><Button variant="outline" disabled={busy} onClick={clear}>{text('common.cancel')}</Button></div>
    </form>}</QueryResult>}
    {failure && <p role="alert" className="text-sm text-destructive">{errorText(failure)}</p>}
  </>}</QueryResult></Section>
}
