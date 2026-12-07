import { useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorMessage, safeReturnPath, usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { authAPI } from '@/services/auth'
import { useAuthStore } from '@/stores/auth-store'
import type { RegisterRequest } from '@/types'
import { AuthCaptcha, captchaRequired } from './AuthCaptcha'
import { AgreementField, FormNotice, PasswordInput } from './AuthFields'
import { AuthField, AuthForm, AuthSubmitButton, AuthSwitchLink } from './AuthForm'
import AuthOptions from './AuthOptions'

type Proof = Pick<RegisterRequest, 'turnstile_token' | 'tencent_captcha_ticket' | 'tencent_captcha_randstr'>
type RegistrationDraft = { payload: RegisterRequest; expiresAt: number }
let verificationDraft: RegistrationDraft | null = null
let draftTimer: number | undefined
const minPasswordLength = 6

function clearDraft() {
  window.clearTimeout(draftTimer)
  verificationDraft = null
}

function saveDraft(payload: RegisterRequest) {
  clearDraft()
  const duration = 15 * 60 * 1000
  verificationDraft = { payload, expiresAt: Date.now() + duration }
  draftTimer = window.setTimeout(clearDraft, duration)
}

export default function RegisterPage() {
  const { settings } = useSiteBrand()
  const { text } = usePortalPreferences()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const status = useAuthStore((state) => state.status)
  const establish = useAuthStore((state) => state.establishSession)
  const [proof, setProof] = useState<Proof | null>(null)
  const [widgetKey, setWidgetKey] = useState(0)
  const [accepted, setAccepted] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [passwordMismatch, setPasswordMismatch] = useState(false)
  const [notice, setNotice] = useState('')
  const [resendAt, setResendAt] = useState(0)
  const [time, setTime] = useState(Date.now)
  const isVerify = pathname === '/email-verify'
  const redirect = safeReturnPath(params.get('redirect'))
  const invitedBy = (params.get('aff') || params.get('aff_code') || '').trim()
  const redirectQuery = new URLSearchParams({ redirect, ...(invitedBy ? { aff: invitedBy } : {}) })
  const loginTo = `/login?${redirectQuery}`
  const seconds = Math.max(0, Math.ceil((resendAt - time) / 1000))

  useEffect(() => {
    if (!resendAt) return
    const interval = window.setInterval(() => setTime(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [resendAt])

  if (status === 'authenticated' && !settings?.backend_mode_enabled) return <Navigate to={redirect} replace />
  if (isVerify && !verificationDraft) return <Navigate to={`/register?${redirectQuery}`} replace />
  const registrationClosed = settings && (!settings.registration_enabled || settings.backend_mode_enabled)
  const disabled = pending || status === 'initializing' || !settings?.registration_enabled || Boolean(settings.backend_mode_enabled)
  const locked = disabled || Boolean(settings?.login_agreement_enabled && !accepted) || (captchaRequired(settings) && !proof)

  function resetProof() {
    setProof(null)
    setWidgetKey((current) => current + 1)
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked || !settings) return
    const form = new FormData(event.currentTarget)
    const email = String(form.get('email') || '').trim()
    const password = String(form.get('password') || '')
    if (password !== form.get('confirm_password')) {
      setError('')
      setPasswordMismatch(true)
      const confirmation = event.currentTarget.elements.namedItem('confirm_password')
      if (confirmation instanceof HTMLInputElement) confirmation.focus()
      return
    }
    const domain = email.split('@').at(-1)?.toLowerCase() ?? ''
    const suffixes = (settings.registration_email_suffix_whitelist ?? []).map((entry) => entry.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
    const matchesSuffix = suffixes.some((suffix) => {
      if (!suffix.startsWith('*.')) return domain === suffix
      const base = suffix.slice(2)
      return domain === base || domain.endsWith(`.${base}`)
    })
    if (suffixes.length && !settings.registration_email_domain_quota_enabled && !matchesSuffix) {
      setError(text('auth.register.registrationIsUnavailableForThisEmail'))
      return
    }
    const invitation = String(form.get('invitation_code') || '').trim()
    const promo = String(form.get('promo_code') || '').trim()
    const affiliate = settings.affiliate_enabled ? String(form.get('aff_code') || invitedBy).trim() : ''
    setPending(true)
    setError('')
    try {
      if (invitation && !(await authAPI.validateInvitationCode(invitation)).valid) throw new Error(text('auth.register.theInvitationCodeIsInvalid'))
      if (promo && !(await authAPI.validatePromoCode(promo)).valid) throw new Error(text('auth.register.thePromotionCodeIsInvalid'))
      const payload = { email, password, ...proof, invitation_code: invitation || undefined, promo_code: promo || undefined, aff_code: affiliate || undefined }
      if (settings.email_verify_enabled) {
        const result = await authAPI.sendVerifyCode({ email, ...proof })
        const now = Date.now()
        saveDraft(payload)
        setResendAt(now + result.countdown * 1000)
        setTime(now)
        setNotice('')
        void navigate(`/email-verify?${redirectQuery}`)
      } else {
        establish(await authAPI.register(payload))
        void navigate(redirect, { replace: true })
      }
    } catch (reason) {
      setError(errorMessage(reason, text('auth.register.registrationCouldNotBeCompletedTry')))
    } finally {
      setPending(false)
      resetProof()
    }
  }

  async function verify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || !verificationDraft) return
    const code = String(new FormData(event.currentTarget).get('verify_code') || '').trim()
    setPending(true)
    setError('')
    try {
      if (verificationDraft.expiresAt <= Date.now()) throw new Error(text('auth.register.theRegistrationSessionExpiredStartAgain'))
      establish(await authAPI.register({ ...verificationDraft.payload, verify_code: code }))
      clearDraft()
      void navigate(redirect, { replace: true })
    } catch (reason) {
      setError(errorMessage(reason, text('auth.register.theVerificationCodeCouldNotBe')))
    } finally {
      setPending(false)
    }
  }

  async function resend() {
    if (!verificationDraft || seconds || pending || (captchaRequired(settings) && !proof)) return
    setPending(true)
    setError('')
    try {
      const result = await authAPI.sendVerifyCode({ email: verificationDraft.payload.email, ...proof })
      const now = Date.now()
      if (proof) saveDraft({ ...verificationDraft.payload, ...proof })
      setResendAt(now + result.countdown * 1000)
      setTime(now)
      setNotice(text('auth.register.aNewVerificationCodeWasSent'))
    } catch (reason) {
      setError(errorMessage(reason, text('auth.register.theVerificationCodeCouldNotBe2')))
    } finally {
      setPending(false)
      resetProof()
    }
  }

  if (!isVerify && registrationClosed) {
    return (
      <AuthForm title={text('auth.register.registrationClosedTitle')} description={text('auth.register.registrationClosedDescription')}>
        <div className="auth-form-body">
          <Button asChild className="auth-primary"><Link to={loginTo}>{text('auth.register.signIn')}</Link></Button>
        </div>
      </AuthForm>
    )
  }

  const showReferral = settings?.affiliate_enabled && !settings.invitation_code_enabled
  return (
    <AuthForm
      title={isVerify ? text('auth.register.verifyYourEmail') : text('auth.register.createYourAccount')}
      description={isVerify && verificationDraft
        ? text('auth.register.verificationSentTo', { email: verificationDraft.payload.email })
        : text('auth.register.createAnAccountToAccessThe')}
    >
      <form key={isVerify ? 'verify' : 'register'} onSubmit={isVerify ? verify : register} className="auth-form-body">
        {error && <FormNotice error>{error}</FormNotice>}
        {isVerify && notice && <FormNotice>{notice}</FormNotice>}
        {registrationClosed && <FormNotice>{text('auth.register.registrationIsCurrentlyClosed')}</FormNotice>}
        {isVerify ? (
          <>
            <AuthField id="register-code" label={text('auth.register.emailVerificationCode')}>
              <Input id="register-code" name="verify_code" autoComplete="one-time-code" inputMode="numeric" maxLength={6} pattern="[0-9]{6}" required className="auth-code-input" />
            </AuthField>
            <AuthSubmitButton pending={pending} disabled={disabled}>
              {pending ? text('auth.register.working') : text('auth.register.verifyAndCreateAccount')}
            </AuthSubmitButton>
            {settings && !seconds && <AuthCaptcha key={widgetKey} settings={settings} onProof={setProof} />}
            <Button variant="outline" className="auth-secondary" disabled={disabled || Boolean(seconds) || (captchaRequired(settings) && !proof)} onClick={() => void resend()}>{seconds ? text('auth.register.resendInS', { seconds }) : text('auth.register.resendVerificationCode')}</Button>
            <Button asChild variant="ghost" className="auth-secondary"><Link to={`/register?${redirectQuery}`} onClick={() => { clearDraft(); setNotice(''); setError('') }}>{text('auth.register.backToRegistration')}</Link></Button>
          </>
        ) : (
          <>
            <AuthField id="register-email" label={text('auth.register.emailAddress')}>
              <Input id="register-email" name="email" type="email" autoComplete="email" spellCheck={false} autoCapitalize="none" placeholder="name@example.com" required />
            </AuthField>
            <AuthField id="register-password" label={text('auth.register.password')} description={text('auth.register.minimumPasswordLength', { min: minPasswordLength })}>
              <PasswordInput id="register-password" name="password" autoComplete="new-password" minLength={minPasswordLength} required aria-describedby="register-password-description" onChange={() => setPasswordMismatch(false)} />
            </AuthField>
            <AuthField id="register-confirm" label={text('auth.register.confirmPassword')} invalid={passwordMismatch} description={passwordMismatch ? text('auth.register.thePasswordsDoNotMatch') : undefined}>
              <PasswordInput id="register-confirm" name="confirm_password" autoComplete="new-password" minLength={minPasswordLength} required aria-invalid={passwordMismatch || undefined} aria-describedby={passwordMismatch ? 'register-confirm-description' : undefined} onChange={() => setPasswordMismatch(false)} />
            </AuthField>
            {settings?.invitation_code_enabled && (
              <AuthField id="register-invitation" label={text('auth.register.invitationCode')}>
                <Input id="register-invitation" name="invitation_code" required />
              </AuthField>
            )}
            {(showReferral || settings?.promo_code_enabled) && (
              <div className="auth-code-fields">
                {showReferral && (
                  <AuthField id="register-affiliate" label={text('auth.register.referralCodeOptional')}>
                    <Input id="register-affiliate" name="aff_code" defaultValue={invitedBy} />
                  </AuthField>
                )}
                {settings?.promo_code_enabled && (
                  <AuthField id="register-promo" label={text('auth.register.promotionCodeOptional')}>
                    <Input id="register-promo" name="promo_code" />
                  </AuthField>
                )}
              </div>
            )}
            {settings?.login_agreement_enabled && <AgreementField settings={settings} checked={accepted} onChange={setAccepted} />}
            {settings && <AuthCaptcha key={widgetKey} settings={settings} onProof={setProof} />}
            <AuthSubmitButton pending={pending} disabled={locked}>
              {pending ? text('auth.register.working') : settings?.email_verify_enabled ? text('auth.register.sendVerificationCode') : text('auth.register.createAccount')}
            </AuthSubmitButton>
          </>
        )}
      </form>
      {!isVerify && settings && <AuthOptions settings={settings} redirect={redirect} proof={proof} affiliate={invitedBy} locked={locked} onResetProof={resetProof} onSuccess={() => { void navigate(redirect, { replace: true }) }} />}
      {!isVerify && <AuthSwitchLink to={loginTo} prompt={text('auth.register.alreadyHaveAnAccount')}>{text('auth.register.signIn')}</AuthSwitchLink>}
    </AuthForm>
  )
}
