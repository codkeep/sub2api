import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { errorMessage, usePortalPreferences, useSiteBrand } from '@/components/layout/portal'
import { authAPI } from '@/services/auth'
import type { LoginRequest } from '@/types'
import { AuthCaptcha, captchaRequired } from './AuthCaptcha'
import { FormNotice, PasswordInput } from './AuthFields'

type Proof = Pick<LoginRequest, 'turnstile_token' | 'tencent_captcha_ticket' | 'tencent_captcha_randstr'>

export default function PasswordRecoveryPage() {
  const { settings } = useSiteBrand()
  const { text } = usePortalPreferences()
  const { pathname } = useLocation()
  const [params] = useSearchParams()
  const [proof, setProof] = useState<Proof | null>(null)
  const [widgetKey, setWidgetKey] = useState(0)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  const reset = pathname === '/reset-password'
  const token = params.get('token') || ''
  const email = params.get('email') || ''
  const invalidLink = reset && (!email || !token)
  const locked = busy || !settings || (!reset && captchaRequired(settings) && !proof)

  if (settings && (!settings.password_reset_enabled || settings.backend_mode_enabled)) return <Navigate to="/login" replace />

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked || done || invalidLink) return
    const form = new FormData(event.currentTarget)
    const password = String(form.get('new_password') || '')
    if (reset && password !== form.get('confirm_password')) {
      setError(text('auth.recovery.thePasswordsDoNotMatch'))
      return
    }
    setBusy(true)
    setError('')
    try {
      if (reset) await authAPI.resetPassword({ email, token, new_password: password })
      else await authAPI.forgotPassword({ email: String(form.get('email') || '').trim(), ...proof })
      setDone(true)
    } catch (reason) {
      setError(errorMessage(reason, text('auth.recovery.theRequestCouldNotBeCompleted')))
    } finally {
      setBusy(false)
      setProof(null)
      setWidgetKey((current) => current + 1)
    }
  }

  return (
    <section aria-labelledby="auth-title">
      <h1 id="auth-title" className="text-3xl font-semibold tracking-tight">{reset ? text('auth.recovery.setANewPassword') : text('auth.recovery.resetYourPassword')}</h1>
      {invalidLink ? (
        <div className="mt-6 grid gap-4">
          <FormNotice error>{text('auth.recovery.theResetLinkIsIncompleteRequest')}</FormNotice>
          <Button asChild><Link to="/forgot-password">{text('auth.recovery.requestAResetLink')}</Link></Button>
        </div>
      ) : done ? (
        <div className="mt-6 grid gap-4">
          <FormNotice>{reset ? text('auth.recovery.yourPasswordWasUpdatedSignIn') : text('auth.recovery.ifTheAddressIsEligibleFor')}</FormNotice>
          <Button asChild><Link to="/login">{text('auth.recovery.backToSignIn')}</Link></Button>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-7 grid gap-4">
          {error && <FormNotice error>{error}</FormNotice>}
          {reset ? (
            <>
              <label className="grid gap-2 text-sm font-medium" htmlFor="new-password">{text('auth.recovery.newPassword')}<PasswordInput id="new-password" name="new_password" minLength={6} autoComplete="new-password" required /></label>
              <label className="grid gap-2 text-sm font-medium" htmlFor="new-password-confirm">{text('auth.recovery.confirmNewPassword')}<PasswordInput id="new-password-confirm" name="confirm_password" minLength={6} autoComplete="new-password" required /></label>
            </>
          ) : (
            <>
              <label className="grid gap-2 text-sm font-medium" htmlFor="recovery-email">{text('auth.recovery.emailAddress')}<Input id="recovery-email" name="email" type="email" autoComplete="email" required className="h-11" /></label>
              {settings && <AuthCaptcha key={widgetKey} settings={settings} onProof={setProof} />}
            </>
          )}
          <Button size="lg" type="submit" disabled={locked}>{busy ? text('auth.recovery.working') : reset ? text('auth.recovery.savePassword') : text('auth.recovery.sendResetLink')}</Button>
        </form>
      )}
    </section>
  )
}
