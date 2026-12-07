import { useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorMessage, safeReturnPath, usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { authAPI } from '@/services/auth'
import { useAuthStore } from '@/stores/auth-store'
import type { LoginRequest, LoginTwoFactorResponse } from '@/types'
import { AuthCaptcha, captchaRequired } from './AuthCaptcha'
import { AgreementField, FormNotice, PasswordInput } from './AuthFields'
import { AuthField, AuthForm, AuthSubmitButton, AuthSwitchLink } from './AuthForm'
import AuthOptions from './AuthOptions'

export default function LoginPage() {
  const { settings, settingsPending, name } = useSiteBrand()
  const { text } = usePortalPreferences()
  const [query] = useSearchParams()
  const navigate = useNavigate()
  const status = useAuthStore((state) => state.status)
  const user = useAuthStore((state) => state.user)
  const establishSession = useAuthStore((state) => state.establishSession)
  const [proof, setProof] = useState<Partial<LoginRequest> | null>(null)
  const [challenge, setChallenge] = useState<LoginTwoFactorResponse | null>(null)
  const [accepted, setAccepted] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [widgetKey, setWidgetKey] = useState(0)
  const redirect = safeReturnPath(query.get('redirect'))
  const referral = (query.get('aff') || query.get('aff_code') || '').trim().slice(0, 128)
  const allowed = status === 'authenticated' && (!settings?.backend_mode_enabled || user?.role === 'admin')
  const restricted = status === 'authenticated' && Boolean(settings?.backend_mode_enabled) && user?.role !== 'admin'
  if (allowed) return <Navigate to={redirect} replace />

  const locked = pending || status === 'initializing' || settingsPending || restricted
    || Boolean(settings?.login_agreement_enabled && !accepted)
    || (captchaRequired(settings) && !proof)

  function resetProof() {
    setProof(null)
    setWidgetKey((current) => current + 1)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || (!challenge && locked)) return
    const form = new FormData(event.currentTarget)
    setPending(true)
    setError('')
    try {
      if (challenge) {
        establishSession(await authAPI.login2FA({ temp_token: challenge.temp_token, totp_code: String(form.get('totp_code') || '').trim() }))
      } else {
        const response = await authAPI.login({ ...proof, email: String(form.get('email') || '').trim(), password: String(form.get('password') || '') })
        if ('requires_2fa' in response) {
          setChallenge(response)
          return
        }
        establishSession(response)
      }
      void navigate(redirect, { replace: true })
    } catch (reason) {
      setError(errorMessage(reason, text('auth.login.signInFailedCheckYourCredentials')))
    } finally {
      if (!challenge) resetProof()
      setPending(false)
    }
  }

  return (
    <AuthForm
      title={challenge ? text('auth.login.twoStepVerification') : text('auth.login.signInToYourAccount')}
      description={challenge ? text('auth.login.enterTheSixDigitCodeFrom') : text('auth.login.signInToContinue', { name })}
    >
      <form key={challenge ? '2fa' : 'password'} onSubmit={handleSubmit} className="auth-form-body">
        {restricted && <FormNotice error>{text('auth.login.thisSiteCurrentlyRestrictsAccessTo')}</FormNotice>}
        {error && <FormNotice error>{error}</FormNotice>}
        {challenge ? (
          <AuthField id="login-totp" label={text('auth.login.verificationCode')}>
            <Input id="login-totp" name="totp_code" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required className="auth-code-input" />
          </AuthField>
        ) : (
          <>
            <AuthField id="login-email" label={text('auth.login.emailAddress')}>
              <Input id="login-email" name="email" type="email" autoComplete="username" spellCheck={false} autoCapitalize="none" placeholder="name@example.com" required />
            </AuthField>
            <AuthField
              id="login-password"
              label={text('auth.login.password')}
              action={settings?.password_reset_enabled && !settings.backend_mode_enabled && (
                <Link className="auth-text-link" to="/forgot-password">{text('auth.login.forgotPassword')}</Link>
              )}
            >
              <PasswordInput id="login-password" name="password" autoComplete="current-password" required />
            </AuthField>
            {settings?.login_agreement_enabled && <AgreementField settings={settings} checked={accepted} onChange={setAccepted} />}
            {settings && <AuthCaptcha key={widgetKey} settings={settings} onProof={setProof} />}
          </>
        )}
        <AuthSubmitButton pending={pending} disabled={challenge ? pending : locked}>
          {pending ? text('auth.login.working') : challenge ? text('auth.login.verifyAndSignIn') : text('auth.login.signIn')}
        </AuthSubmitButton>
        {challenge && <Button variant="ghost" className="auth-secondary" onClick={() => { setChallenge(null); setError('') }}>{text('auth.login.backToPasswordSignIn')}</Button>}
      </form>
      {!challenge && settings && <AuthOptions settings={settings} redirect={redirect} affiliate={settings.affiliate_enabled ? referral : undefined} locked={locked} proof={proof} onResetProof={resetProof} onSuccess={() => { void navigate(redirect, { replace: true }) }} />}
      {!challenge && settings?.registration_enabled && !settings.backend_mode_enabled && (
        <AuthSwitchLink
          to={`/register?${new URLSearchParams({ redirect, ...(referral ? { aff: referral } : {}) })}`}
          prompt={text('auth.login.needAnAccount')}
        >{text('auth.login.createAccount')}</AuthSwitchLink>
      )}
    </AuthForm>
  )
}
