import { useState, type ComponentPropsWithoutRef } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { usePortalPreferences } from '@/components/layout/portal'
import type { PublicSettings } from '@/types'

export function PasswordInput({ className, ...props }: ComponentPropsWithoutRef<'input'>) {
  const { text } = usePortalPreferences()
  const [visible, setVisible] = useState(false)
  const toggleLabel = text(visible ? 'auth.fields.hidePassword' : 'auth.fields.showPassword')
  return (
    <div className="relative">
      <Input {...props} type={visible ? 'text' : 'password'} className={cn('auth-password-input h-11 pr-10', className)} />
      <Button size="icon" variant="ghost" className="auth-password-toggle absolute inset-y-0 right-0 h-11" aria-label={toggleLabel} title={toggleLabel} aria-controls={props.id} onClick={() => setVisible((current) => !current)}>
        {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
      </Button>
    </div>
  )
}

export function FormNotice({ error, children }: { error?: boolean; children: string }) {
  return <p role={error ? 'alert' : 'status'} className={`auth-form-notice break-words rounded-md border p-3 text-sm leading-6 ${error ? 'border-destructive/30 bg-destructive/5 text-destructive' : 'bg-background text-muted-foreground'}`}>{children}</p>
}

export function AgreementField({ settings, checked, onChange }: { settings: PublicSettings; checked: boolean; onChange: (accepted: boolean) => void }) {
  const { text } = usePortalPreferences()
  const docs = settings.login_agreement_documents ?? []
  return (
    <div className="grid gap-2.5 rounded-md border bg-background p-3 text-sm">
      <label className="flex items-start gap-2 font-medium">
        <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} className="mt-0.5 size-4 accent-brand" />
        {text('auth.fields.iHaveReadAndAcceptThe')}
      </label>
      {docs.map((doc) => (
        <details key={doc.id} className="rounded-sm border px-3 py-2 text-muted-foreground">
          <summary className="cursor-pointer text-foreground">{doc.title}</summary>
          <div className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap break-words text-sm leading-6" tabIndex={0}>{doc.content_md}</div>
        </details>
      ))}
    </div>
  )
}
