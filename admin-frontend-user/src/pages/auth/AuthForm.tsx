import { useId, type ReactNode } from 'react'
import { ArrowRight, LoaderCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'

export function AuthForm({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  const titleId = useId()
  return (
    <section aria-labelledby={titleId} className="auth-form-section">
      <header className="auth-form-heading">
        <h1 id={titleId}>{title}</h1>
        <p>{description}</p>
      </header>
      {children}
    </section>
  )
}

export function AuthField({ id, label, action, description, invalid, children }: {
  id: string
  label: string
  action?: ReactNode
  description?: string
  invalid?: boolean
  children: ReactNode
}) {
  return (
    <div className="auth-field">
      <div className="auth-field-label">
        <label htmlFor={id}>{label}</label>
        {action}
      </div>
      {children}
      {description && (
        <p id={`${id}-description`} role={invalid ? 'alert' : undefined} className={invalid ? 'text-destructive' : 'text-muted-foreground'}>
          {description}
        </p>
      )}
    </div>
  )
}

export function AuthSubmitButton({ pending, disabled, children }: { pending: boolean; disabled: boolean; children: string }) {
  return (
    <Button size="lg" className="auth-primary" type="submit" disabled={disabled} aria-busy={pending || undefined}>
      {children}
      {pending ? <LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" /> : <ArrowRight aria-hidden="true" />}
    </Button>
  )
}

export function AuthSwitchLink({ to, prompt, children }: { to: string; prompt: string; children: string }) {
  return <p className="auth-switch-link">{prompt}{' '}<Link to={to} className="auth-text-link">{children}</Link></p>
}
