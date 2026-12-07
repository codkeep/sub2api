export type IdentityBinding = boolean | {
  bound?: boolean
  can_bind?: boolean
  can_unbind?: boolean
  display_name?: string
  subject_hint?: string
  bound_count?: number
  note?: string
  bind_start_path?: string
  provider_subject?: string
  provider_key?: string
  issuer?: string
}

type AccountEmail = {
  email?: string | null
  email_bound?: boolean
  auth_bindings?: Record<string, IdentityBinding>
  identity_bindings?: Record<string, IdentityBinding>
}

export function hasBoundEmail(user: AccountEmail | null | undefined) {
  if (typeof user?.email_bound === 'boolean') return user.email_bound
  const binding = user?.auth_bindings?.email ?? user?.identity_bindings?.email
  if (typeof binding === 'boolean') return binding
  return binding?.bound ?? Boolean(binding?.provider_subject || binding?.issuer || binding?.provider_key)
}

export function primaryAccountEmail(user: AccountEmail | null | undefined) {
  const email = user?.email?.trim() ?? ''
  return email.toLowerCase().endsWith('.invalid') && !hasBoundEmail(user) ? '' : email
}

export function safeInlineAvatar(value: string | null | undefined) {
  return value?.trim().match(/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i)?.[0]
}
