import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CheckCircle2, LoaderCircle } from 'lucide-react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { PageHeader } from '@/components/common/PageHeader'
import { errorMessage, safeReturnPath, safeWebUrl, usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { authAPI, type PendingOAuthResponse, type ActionCaptchaProof, type OAuthProvider } from '@/services/api'
import { clearOAuthFlow, isOAuthProvider, readOAuthFlow } from '@/services/oauth-return'
import { API_BASE_URL } from '@/services/request'
import { useAuthStore } from '@/stores/auth-store'
import { AuthCaptcha, captchaRequired } from './AuthCaptcha'
import { FormNotice, PasswordInput } from './AuthFields'

type Stage = 'loading' | 'adopt' | 'invite' | 'email-provider' | 'choose' | 'create' | 'bind' | 'totp' | 'error'
const emailProvider = (provider: unknown): provider is 'github' | 'google' => provider === 'github' || provider === 'google'
const providerNames: Record<OAuthProvider, string> = { github: 'GitHub', google: 'Google', linuxdo: 'Linux.do', dingtalk: 'DingTalk', wechat: 'WeChat', oidc: 'OIDC' }

function matchingPath(pathname: string): OAuthProvider | undefined {
  const match = pathname.match(/^\/auth\/(linuxdo|oidc|dingtalk|wechat)\/(callback|email-completion)\/?$/)
  return isOAuthProvider(match?.[1]) ? match[1] : undefined
}

function internalTarget(value: string | undefined, fallback = '/dashboard') {
  const path = safeReturnPath(value || fallback)
  return /^\/(auth|admin|setup)(?:[/?#]|$)/i.test(path) ? fallback : path
}

function readReturn(pathname: string, search: string, hash: string) {
  const fragment = new URLSearchParams(hash.slice(1))
  const query = new URLSearchParams(search)
  const flow = readOAuthFlow()
  const provider = matchingPath(pathname) ?? flow?.provider
  return {
    flow, provider,
    error: fragment.get('error') || query.get('error') || '',
    description: fragment.get('error_description') || fragment.get('error_message') || query.get('error_description') || '',
    oauthCode: query.get('code') ?? '',
    oauthState: query.get('state') ?? '',
    bind: query.get('bind') === '1',
    email: (query.get('email') || '').trim(),
    redirect: fragment.get('redirect') || query.get('redirect') || undefined,
    access: fragment.get('access_token')?.trim(),
    refresh: fragment.get('refresh_token')?.trim(),
    expires: Number(fragment.get('expires_in')) || undefined,
    legacyPending: fragment.get('pending_oauth_token')?.trim(),
  }
}

export default function OAuthCallbackPage() {
  const { pathname, hash, search } = useLocation()
  const navigate = useNavigate()
  const { text } = usePortalPreferences()
  const { settings } = useSiteBrand()
  const status = useAuthStore((state) => state.status)
  const [initial] = useState(() => readReturn(pathname, search, hash))
  const [stage, setStage] = useState<Stage>('loading')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [provider, setProvider] = useState(initial.provider)
  const [next, setNext] = useState<PendingOAuthResponse>({})
  const pending = useRef<PendingOAuthResponse>({})
  const [email, setEmail] = useState(initial.email)
  const [invitation, setInvitation] = useState('')
  const [adoptName, setAdoptName] = useState(true)
  const [adoptAvatar, setAdoptAvatar] = useState(true)
  const [proof, setProof] = useState<ActionCaptchaProof | null>(null)
  const [captchaKey, setCaptchaKey] = useState(0)
  const [otpEmail, setOtpEmail] = useState('')
  const [countdown, setCountdown] = useState(0)
  const started = useRef(false)
  const scrubbed = useRef(false)
  const alive = useRef(false)
  const working = useRef(false)
  const fallback = text('auth.callback.authenticationCouldNotBeCompletedStart')
  const awaitingEmail = next.requires_email_completion === true || next.step === 'email_completion'
  const invitations = next.invitation_required === true || next.error === 'invitation_required' || settings?.invitation_code_enabled === true
  const needsEmailCode = settings?.email_verify_enabled === true || next.choice_reason === 'email_verification_required'
  const needsProof = captchaRequired(settings)
  const canCreate = next.create_account_allowed !== false
  const canBind = next.existing_account_bindable !== false || awaitingEmail
  const matchingProfile = next.suggested_display_name || next.suggested_avatar_url

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useEffect(() => {
    if (countdown <= 0) return
    const timer = window.setTimeout(() => setCountdown((value) => Math.max(0, value - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [countdown])

  function resetProof() { setProof(null); setCaptchaKey((value) => value + 1) }
  function returnTo(destination?: string, binding = false) {
    clearOAuthFlow()
    void navigate(internalTarget(destination, binding ? '/profile' : '/dashboard'), { replace: true })
  }

  async function consume(payload: PendingOAuthResponse) {
    if (!alive.current) return
    const current = { ...payload, redirect: payload.redirect || pending.current.redirect || initial.redirect }
    const source = isOAuthProvider(payload.provider) ? payload.provider : provider
    if (source) setProvider(source)
    pending.current = current
    setNext(current)
    if (payload.access_token) {
      await useAuthStore.getState().adoptOAuthSession({ ...payload, access_token: payload.access_token })
      if (alive.current) returnTo(current.redirect)
      return
    }
    if (payload.requires_2fa && payload.temp_token) { setStage('totp'); return }
    const knownEmail = (payload.resolved_email || payload.email || '').trim()
    if (knownEmail) setEmail(knownEmail)
    const step = (payload.step || '').toLowerCase()
    const code = (payload.error || '').toLowerCase()
    if (emailProvider(source) && ['invitation_required', 'registration_completion_required'].includes(code)) { setStage('email-provider'); return }
    if (step === 'bind_login_required' || code === 'bind_login_required') { setStage('bind'); return }
    if (step === 'email_completion') { setStage(initial.bind || payload.create_account_allowed === false ? 'bind' : 'create'); return }
    if (step === 'choose_account_action_required' || payload.existing_account_bindable || payload.create_account_allowed === true) {
      if (payload.create_account_allowed === false || (initial.bind && payload.existing_account_bindable !== false) || (payload.existing_account_bindable && !step)) setStage('bind')
      else if (payload.existing_account_bindable === false) setStage('create')
      else setStage('choose')
      return
    }
    if (!step && payload.requires_email_completion) { setStage(initial.bind || payload.create_account_allowed === false ? 'bind' : 'create'); return }
    if (code === 'invitation_required') { setStage('invite'); return }
    if (payload.adoption_required) { setStage('adopt'); return }
    // The bind exchange has no login token. Only treat a successful terminal response as
    // binding when this tab started a bind for the current user (or backend labels the intent).
    const currentUser = useAuthStore.getState().user
    const matchingBind = initial.flow?.purpose === 'bind' && initial.flow.uid === currentUser?.id
    if (!code && !step && currentUser && (payload.intent === 'bind_current_user' || (matchingBind && payload.auth_result !== 'pending_session' && !payload.intent))) {
      toast.success(text('auth.callback.externalAccountConnected'))
      returnTo(current.redirect, true)
      return
    }
    throw new Error(fallback)
  }

  useEffect(() => {
    if (!scrubbed.current && (hash || search)) {
      scrubbed.current = true
      void navigate(pathname, { replace: true })
    }
    if (started.current || status === 'initializing') return
    started.current = true
    void (async () => {
      try {
        if (initial.error && initial.error !== 'invitation_required') throw new Error(initial.description || fallback)
        if (initial.access) {
          if (initial.flow?.purpose !== 'login' || initial.flow.provider !== initial.provider) throw new Error(fallback)
          await consume({ access_token: initial.access, refresh_token: initial.refresh, expires_in: initial.expires, redirect: initial.redirect })
        } else if (initial.oauthCode && initial.oauthState && emailProvider(initial.flow?.provider) && !matchingPath(pathname)) {
          const qs = new URLSearchParams({ code: initial.oauthCode, state: initial.oauthState })
          window.location.replace(`${API_BASE_URL}/auth/oauth/${initial.flow.provider}/callback?${qs}`)
        } else if (initial.legacyPending && initial.provider && !emailProvider(initial.provider)) {
          await consume({ error: 'invitation_required', redirect: initial.redirect })
        } else {
          await consume(await authAPI.exchangePendingOAuthCompletion())
        }
      } catch (reason) {
        if (alive.current) { setError(errorMessage(reason, fallback)); setStage('error') }
      }
    })()
    // Callback input is captured once. The server exchange may consume its one-time session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, pathname, search, hash, navigate, initial])

  const action = async (run: () => Promise<void>, usesProof = false) => {
    if (working.current) return
    working.current = true
    setBusy(true)
    setError('')
    try { await run() }
    catch (reason) {
      if (!alive.current) return
      if (provider === 'dingtalk' && stage === 'create' && typeof reason === 'object' && reason !== null && 'reason' in reason && reason.reason === 'REGISTRATION_DISABLED') {
        setNext((value) => ({ ...value, create_account_allowed: false }))
        setStage('bind')
      }
      setError(errorMessage(reason, fallback))
    } finally {
      working.current = false
      if (alive.current) { setBusy(false); if (usesProof) resetProof() }
    }
  }

  const decision = { adopt_display_name: !!next.suggested_display_name && adoptName, adopt_avatar: !!next.suggested_avatar_url && adoptAvatar }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const get = (name: string) => String(form.get(name) ?? '')
    const password = get('password')
    const inviteCode = invitation.trim()
    const referral = initial.flow?.purpose === 'login' && initial.flow.provider === provider ? initial.flow.referral : undefined
    const address = email.trim()
    if ((stage === 'create' || stage === 'email-provider') && password !== get('password_confirmation')) {
      setError(text('auth.callback.thePasswordsDoNotMatch')); return
    }
    await action(async () => {
      if (stage === 'totp' && next.temp_token) {
        const response = await authAPI.login2FA({ temp_token: next.temp_token, totp_code: get('totp_code').trim() })
        useAuthStore.getState().establishSession(response)
        if (alive.current) returnTo(next.redirect)
      } else if (stage === 'adopt') {
        await consume(await authAPI.exchangePendingOAuthCompletion(decision))
      } else if ((stage === 'invite' || stage === 'email-provider') && provider) {
        await consume(await authAPI.completeOAuthRegistration(provider, {
          ...decision, password: stage === 'email-provider' ? password : undefined, invitation_code: inviteCode || undefined, aff_code: referral,
          pending_oauth_token: initial.legacyPending || undefined,
        }))
      } else if (stage === 'bind') {
        await consume(await authAPI.bindPendingOAuthLogin({ ...decision, email: address, password }))
      } else if (stage === 'create') {
        await consume(await authAPI.createPendingOAuthAccount({ ...decision, ...proof, email: address, password, verify_code: get('verify_code').trim() || undefined, invitation_code: inviteCode || undefined, aff_code: referral }))
      }
    }, stage === 'create')
  }

  function sendCode() {
    const address = email.trim()
    if (busy || countdown || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || (needsProof && !proof)) return
    void action(async () => {
      const response = await authAPI.sendPendingOAuthVerifyCode({ ...proof, email: address })
      if (response.auth_result === 'pending_session') {
        await consume(response)
      } else if (alive.current) {
        setOtpEmail(address)
        setCountdown(response.countdown || 60)
        toast.success(text('auth.callback.verificationCodeSent'))
      }
    }, true)
  }

  const title: Record<Stage, string> = {
    loading: text('auth.callback.completingSignIn'), adopt: text('auth.callback.confirmYourProfile'),
    invite: text('auth.callback.enterAnInvitationCode'), 'email-provider': text('auth.callback.setAnAccountPassword'),
    choose: text('auth.callback.chooseHowToContinue'), create: awaitingEmail ? text('auth.callback.completeYourEmailAddress') : text('auth.callback.createAnAccount'),
    bind: text('auth.callback.linkAnExistingAccount'), totp: text('auth.callback.twoStepVerification'), error: text('auth.callback.unableToCompleteAuthentication'),
  }
  const name = provider ? providerNames[provider] : text('auth.callback.yourIdentityProvider')
  const avatar = safeWebUrl(next.suggested_avatar_url)
  const passwordStage = stage === 'bind' || stage === 'create' || stage === 'email-provider'
  const confirmPassword = stage === 'create' || stage === 'email-provider'
  const bindReturn = initial.flow?.purpose === 'bind'
  const retryParams = new URLSearchParams({ redirect: internalTarget(next.redirect || initial.redirect), ...(initial.flow?.referral ? { aff: initial.flow.referral } : {}) })
  const linkToAccount = bindReturn ? '/profile' : `/login?${retryParams}`
  return <section className="space-y-5">
    <PageHeader title={title[stage]} description={stage === 'totp' ? (next.user_email_masked || text('auth.callback.verifyYourIdentityToContinue')) : text('auth.callback.continueToThePortalWith', { name })} />
    {error && <FormNotice error>{error}</FormNotice>}
    {stage === 'loading' && <p className="flex items-center gap-2 rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground" role="status"><LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />{text('auth.callback.checkingTheAuthorizationResult')}</p>}
    {stage === 'choose' && <div className="grid gap-2 sm:grid-cols-2">{canCreate && <Button onClick={() => { setStage('create'); setError('') }}>{text('auth.callback.createANewAccount')}</Button>}{canBind && <Button variant="outline" onClick={() => { setStage('bind'); setError('') }}>{text('auth.callback.useAnExistingAccount')}</Button>}</div>}
    {!['loading', 'choose', 'error'].includes(stage) && <form key={stage} onSubmit={(event) => void submit(event)} className="grid gap-4">
      {matchingProfile && ['adopt', 'create', 'bind', 'invite', 'email-provider'].includes(stage) && <fieldset className="space-y-2 rounded-lg border bg-card p-4 text-sm"><legend className="px-1 text-xs font-medium text-muted-foreground">{text('auth.callback.syncProfileDetailsOptional')}</legend>
        {next.suggested_display_name && <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand" checked={adoptName} onChange={(event) => setAdoptName(event.target.checked)} />{text('auth.callback.useDisplayName')} · {next.suggested_display_name}</label>}
        {avatar && <label className="flex items-center gap-2"><input type="checkbox" className="accent-brand" checked={adoptAvatar} onChange={(event) => setAdoptAvatar(event.target.checked)} /><img src={avatar} alt="" className="size-6 rounded-full object-cover" referrerPolicy="no-referrer" />{text('auth.callback.useProviderAvatar')}</label>}
      </fieldset>}
      {passwordStage && <>
        <div className="grid gap-1.5 text-sm font-medium"><label htmlFor="oauth-email">{text('auth.callback.accountEmail')}</label><Input id="oauth-email" type="email" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} required readOnly={stage === 'email-provider'} /></div>
        <div className="grid gap-1.5 text-sm font-medium"><label htmlFor="oauth-password">{text('auth.callback.password')}</label><PasswordInput id="oauth-password" name="password" autoComplete={confirmPassword ? 'new-password' : 'current-password'} minLength={confirmPassword ? 6 : undefined} required /></div>
        {confirmPassword && <div className="grid gap-1.5 text-sm font-medium"><label htmlFor="oauth-confirm-password">{text('auth.callback.confirmPassword')}</label><PasswordInput id="oauth-confirm-password" name="password_confirmation" autoComplete="new-password" minLength={6} required /></div>}
      </>}
      {stage === 'create' && settings && <AuthCaptcha key={captchaKey} settings={settings} onProof={setProof} />}
      {stage === 'create' && needsEmailCode && <div className="grid gap-1.5 text-sm font-medium"><label htmlFor="oauth-email-code">{text('auth.callback.emailVerificationCode')}</label><div className="flex flex-wrap gap-2"><Input id="oauth-email-code" className="min-w-28 flex-1" required name="verify_code" inputMode="numeric" autoComplete="one-time-code" /><Button variant="outline" disabled={busy || countdown > 0 || (needsProof && !proof) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())} onClick={sendCode}>{countdown ? text('auth.callback.resendInS', { seconds: countdown }) : text('auth.callback.sendCode')}</Button></div>{otpEmail === email.trim() && <small className="flex items-center gap-1.5 text-muted-foreground"><CheckCircle2 className="size-3" aria-hidden="true" />{text('auth.callback.codeSentToTheAddressAbove')}</small>}</div>}
      {(stage === 'invite' || (invitations && confirmPassword)) && <div className="grid gap-1.5 text-sm font-medium"><label htmlFor="oauth-invite">{text('auth.callback.invitationCode')}</label><Input id="oauth-invite" name="invitation_code" required autoComplete="off" value={invitation} onChange={(event) => setInvitation(event.target.value)} /></div>}
      {stage === 'totp' && <div className="grid gap-1.5 text-sm font-medium"><label htmlFor="oauth-totp">{text('auth.callback.sixDigitCode')}</label><Input id="oauth-totp" name="totp_code" required pattern="[0-9]{6}" maxLength={6} inputMode="numeric" autoComplete="one-time-code" /></div>}
      <Button type="submit" disabled={busy || (stage === 'create' && (!settings || (needsProof && !proof)))}>{busy ? text('auth.callback.submitting') : stage === 'bind' ? text('auth.callback.verifyAndLink') : text('common.continue')}</Button>
      {stage === 'create' && canBind && <Button variant="ghost" onClick={() => { setError(''); setStage('bind') }}>{text('auth.callback.useAnExistingAccountInstead')}</Button>}
      {stage === 'bind' && stepAllowsCreate(next) && <Button variant="ghost" onClick={() => { setError(''); setStage('create') }}>{text('auth.callback.createAnAccountInstead')}</Button>}
    </form>}
    {stage === 'error' && <Button variant="outline" asChild><Link to={linkToAccount} onClick={clearOAuthFlow}>{bindReturn ? text('auth.callback.backToAccountSettings') : text('auth.callback.backToSignInToAuthorize')}</Link></Button>}
  </section>
}

function stepAllowsCreate(step: PendingOAuthResponse) {
  return step.create_account_allowed !== false && (step.step === 'choose_account_action_required' || step.step === 'email_completion' || (!step.step && step.requires_email_completion))
}
