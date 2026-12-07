import { groupOptionRenderer } from '@/components/common/GroupLabel'
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { toast } from 'sonner'
import { usePortalPreferences } from '@/components/layout/portal'
import { errorText } from '@/components/common/PageState'
import { formatLocale } from '@/i18n'
import { Button } from '@/components/ui/button'
import { DateTimePicker } from '@/components/ui/date-picker'
import { Input } from '@/components/ui/input'
import { postPanel } from '@/services/api'
import { usePanelMutation } from '@/services/query-hooks'
import type { ApiKey, KeyGroup } from '@/types'
import { KeyDialog } from './KeyDialog'
import { groupsForKey, keyWriteDomains, localDateInput, splitIPs, updateKey, updateKeyBatch, type KeyWrite } from './key-management'
import { formatKeyLimitAmounts } from './key-format'
import { count, Field, Select } from './shared'

const limits = [
  ['quota', 'keys.editors.field.quota', 'quota_used'],
  ['rate_limit_5h', 'keys.editors.field.rateLimit_5h', 'usage_5h'],
  ['rate_limit_1d', 'keys.editors.field.rateLimit_1d', 'usage_1d'],
  ['rate_limit_7d', 'keys.editors.field.rateLimit_7d', 'usage_7d'],
] as const
const ipFields = [['ip_whitelist', 'keys.editors.field.ipWhitelist'], ['ip_blacklist', 'keys.editors.field.ipBlacklist']] as const
const textarea = 'min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring'

function groupOptions(groups: KeyGroup[]) {
  return groups.map((group) => <option key={group.id} value={group.id}>{group.name}{group.platform ? ` · ${group.platform}` : ''}</option>)
}

export function KeyEditor({ current, groups, onSaved, onClose }: { current?: ApiKey; groups: KeyGroup[]; onSaved: (key: ApiKey, created: boolean) => void; onClose: () => void }) {
  const { text, locale } = usePortalPreferences()
  const formId = useId()
  const idempotency = useRef<{ signature: string; id: string } | null>(null)
  const [issue, setIssue] = useState('')
  const [expiry, setExpiry] = useState(localDateInput(current?.expires_at))
  const [never, setNever] = useState(!current?.expires_at)
  const save = usePanelMutation(({ body, requestId }: { body: KeyWrite; requestId?: string }) => current ? updateKey(current.id, body) : postPanel<ApiKey>('/keys', body, { headers: { 'Idempotency-Key': requestId } }), keyWriteDomains)
  const validGroups = groupsForKey(groups, current)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (save.isPending) return
    setIssue('')
    const data = new FormData(event.currentTarget)
    const name = String(data.get('name') ?? '').trim()
    const groupId = Number(data.get('group_id'))
    if (!name || (!current && !groupId)) { setIssue(text('keys.editors.enterANameAndChooseA')); return }
    if (!never && !Number.isFinite(Date.parse(expiry))) { setIssue(text('datePicker.expirationRequired')); return }
    const body: KeyWrite = { name }
    // Skipping the unchanged group keeps legacy keys editable, even if their old group is no longer offered.
    if (groupId && groupId !== current?.group_id) body.group_id = groupId
    const status = data.get('status')
    if (current && (status === 'active' || status === 'inactive') && status !== current.status) body.status = status
    for (const [field] of limits) body[field] = Number(data.get(field))
    for (const [field] of ipFields) body[field] = splitIPs(data.get(field))
    if (current) {
      if (never && current.expires_at) body.expires_at = ''
      else if (!never && expiry !== localDateInput(current.expires_at)) body.expires_at = new Date(expiry).toISOString()
      if (data.has('reset_quota')) body.reset_quota = true
      if (data.has('reset_rate_limit_usage')) body.reset_rate_limit_usage = true
    } else {
      const custom = String(data.get('custom_key') ?? '').trim()
      if (custom) body.custom_key = custom
      if (!never) body.expires_in_days = Math.max(1, Math.ceil((Date.parse(expiry) - Date.now()) / 86400000))
    }
    let requestId: string | undefined
    if (!current) {
      const signature = JSON.stringify(body)
      if (idempotency.current?.signature !== signature) {
        idempotency.current = { signature, id: Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('') }
      }
      requestId = idempotency.current?.id
    }
    save.mutate({ body, requestId }, { onSuccess: (key) => { toast.success(text('keys.editors.keySaved')); onSaved(key, !current) } })
  }

  return <KeyDialog title={current ? text('keys.editors.editApiKey') : text('keys.editors.createApiKey')} description={text('keys.editors.setTheAccessGroupRestrictionsAnd')} busy={save.isPending} onClose={onClose}>
    <form onSubmit={submit} className="space-y-5">
      <fieldset disabled={save.isPending} className="grid gap-4 sm:grid-cols-2">
        <Field label={text('keys.editors.name')}><Input name="name" defaultValue={current?.name} required maxLength={128} /></Field>
        <Field label={text('keys.editors.accessGroup')}><Select name="group_id" renderOption={groupOptionRenderer(validGroups)} defaultValue={current?.group_id ?? ''} required={!current}><option value="" disabled={Boolean(current?.group_id)}>{text('keys.editors.selectAGroup')}</option>{groupOptions(validGroups)}</Select></Field>
        {!current ? <div className="sm:col-span-2"><Field label={text('keys.editors.customKeyOptional')}><Input name="custom_key" type="password" pattern="[A-Za-z0-9_\-]{16,}" minLength={16} spellCheck={false} autoComplete="off" placeholder={text('keys.editors.leaveBlankToGenerateAutomatically')} /></Field><p className="mt-1 text-xs text-muted-foreground">{text('keys.editors.atLeast16CharactersLettersNumbers')}</p></div> : <Field label={text('keys.editors.status')}><Select name="status" defaultValue={current.status === 'disabled' ? 'preserve' : current.status === 'active' || current.status === 'inactive' ? current.status : 'preserve'}><option value="preserve">{text('keys.editors.keepCurrentStatus')}</option><option value="active">{text('keys.editors.active')}</option><option value="inactive">{text('keys.editors.inactive')}</option></Select></Field>}
      </fieldset>
      <fieldset disabled={save.isPending} className="space-y-3 border-t pt-4"><legend className="sr-only">{text('keys.editors.spendingLimits')}</legend><div><p className="text-sm font-semibold">{text('keys.editors.spendingLimits')}</p><p className="text-xs text-muted-foreground">{text('keys.editors.amountsInUsdUse0For')}</p></div><div className="grid grid-cols-2 gap-3">{limits.map(([field, messageKey, usedField]) => {
          const limit = current?.[field] ?? 0
          const usageId = Number.isFinite(limit) && limit > 0 ? `${formId}-${field}-usage` : undefined
          return <div key={field} className="min-w-0">
            <Field label={text('keys.editors.limitInUsd', { label: text(messageKey) })}><Input name={field} type="number" step="any" min="0" defaultValue={limit} aria-describedby={usageId} /></Field>
            {usageId && <p id={usageId} className="mt-1 text-xs tabular-nums text-muted-foreground">{text('keys.editors.usedAmount', { amounts: formatKeyLimitAmounts(current?.[usedField], limit, 4, formatLocale(locale)) })}</p>}
          </div>
        })}</div>
        {current && <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm"><label className="flex items-center gap-2"><input type="checkbox" name="reset_quota" />{text('keys.editors.resetQuotaUsage')}</label><label className="flex items-center gap-2"><input type="checkbox" name="reset_rate_limit_usage" />{text('keys.editors.resetWindowUsage')}</label></div>}
      </fieldset>
      <fieldset disabled={save.isPending} className="space-y-3 border-t pt-4"><legend className="sr-only">{text('keys.editors.securityRestrictions')}</legend><div className="grid gap-3 sm:grid-cols-2">{ipFields.map(([field, messageKey]) => <Field key={field} label={text(messageKey)}><textarea name={field} className={textarea} spellCheck={false} defaultValue={current?.[field]?.join('\n')} placeholder={text('keys.editors.oneIpOrCidrPerLine')} /></Field>)}</div>
        <div className="space-y-2"><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={never} onChange={(event) => setNever(event.target.checked)} />{text('keys.editors.neverExpires')}</label>
          {!never && <div className="space-y-2">
            <p className="text-sm font-medium">{text('keys.editors.expiration')}</p>
            <DateTimePicker label={text('keys.editors.expiration')} value={expiry} disabled={save.isPending} onValueChange={(next) => { setExpiry(next); if (issue === text('datePicker.expirationRequired')) setIssue('') }} />
            <div className="flex gap-2">{[7, 30, 90].map((days) => <Button key={days} size="sm" variant="secondary" onClick={() => { setExpiry(localDateInput(new Date(Date.now() + days * 86400000).toISOString())); if (issue === text('datePicker.expirationRequired')) setIssue('') }}>{text('keys.editors.days', { days: count(days) })}</Button>)}</div>
            {!current && <p className="text-xs text-muted-foreground">{text('keys.editors.newKeysExpireAfterAWhole')}</p>}
          </div>}
        </div>
      </fieldset>
      {(issue || save.error) && <p role="alert" className="text-sm text-destructive">{issue || errorText(save.error)}</p>}
      <div className="flex justify-end gap-2 border-t pt-4"><Button variant="outline" disabled={save.isPending} onClick={onClose}>{text('common.cancel')}</Button><Button type="submit" disabled={save.isPending}>{save.isPending ? text('keys.editors.saving') : text('keys.editors.saveKey')}</Button></div>
    </form>
  </KeyDialog>
}

type BulkField = 'group_id' | 'status' | 'expires_at' | typeof limits[number][0] | typeof ipFields[number][0]
export function KeyBulkEditor({ rows, groups, onUpdated, onClose }: { rows: Pick<ApiKey, 'id' | 'name'>[]; groups: KeyGroup[]; onUpdated: (ids: number[]) => void; onClose: () => void }) {
  const { text } = usePortalPreferences()
  const [pending, setPending] = useState(rows)
  const [enabled, setEnabled] = useState<Partial<Record<BulkField, boolean>>>({})
  const [never, setNever] = useState(false)
  const [expiry, setExpiry] = useState('')
  const [showExpiryIssue, setShowExpiryIssue] = useState(false)
  const invalidExpiry = enabled.expires_at && !never && !Number.isFinite(Date.parse(expiry))
  const [failures, setFailures] = useState<{ id: number; name: string; message: string }[]>([])
  const mutation = usePanelMutation(({ ids, body }: { ids: number[]; body: KeyWrite }) => updateKeyBatch(ids, body), keyWriteDomains)
  const field = (name: BulkField, label: string, control: ReactNode) => <fieldset key={name} className="min-w-0 space-y-2 rounded-lg border bg-card p-3" disabled={mutation.isPending}><legend className="sr-only">{label}</legend><label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={Boolean(enabled[name])} onChange={(event) => setEnabled({ ...enabled, [name]: event.target.checked })} />{label}</label><div hidden={!enabled[name]}><fieldset disabled={!enabled[name]} className="min-w-0">{control}</fieldset></div></fieldset>

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pending.length || mutation.isPending || !Object.values(enabled).some(Boolean)) return
    if (invalidExpiry) { setShowExpiryIssue(true); return }
    setShowExpiryIssue(false)
    const data = new FormData(event.currentTarget)
    const body: KeyWrite = {}
    if (enabled.group_id) body.group_id = Number(data.get('group_id'))
    if (enabled.status) body.status = data.get('status') === 'inactive' ? 'inactive' : 'active'
    if (enabled.expires_at) body.expires_at = never ? '' : new Date(expiry).toISOString()
    for (const [name] of limits) if (enabled[name]) body[name] = Number(data.get(name))
    for (const [name] of ipFields) if (enabled[name]) body[name] = splitIPs(data.get(name))
    mutation.mutate({ ids: pending.map((key) => key.id), body }, { onSuccess: (result) => {
      onUpdated(result.succeeded)
      if (result.succeeded.length) toast.success(text('keys.editors.keysUpdated', { count: count(result.succeeded.length) }))
      if (!result.failures.length) { onClose(); return }
      const byId = new Map(pending.map((key) => [key.id, key]))
      const failedIds = new Set(result.failures.map((row) => row.id))
      setFailures(result.failures.map(({ id, error }) => ({ id, name: byId.get(id)?.name ?? `#${id}`, message: errorText(error) })))
      setPending(pending.filter((key) => failedIds.has(key.id)))
    } })
  }

  return <KeyDialog title={text('keys.editors.bulkEditKeys')} description={text('keys.editors.onlyCheckedFieldsChangeEmptyIp')} busy={mutation.isPending} onClose={onClose}>
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {field('group_id', text('keys.editors.accessGroup'), <Select name="group_id" renderOption={groupOptionRenderer(groups)} aria-label={text('keys.editors.accessGroup')} required defaultValue=""><option value="" disabled>{text('keys.editors.selectAGroup')}</option>{groupOptions(groups)}</Select>)}
        {field('status', text('keys.editors.status'), <Select name="status" aria-label={text('keys.editors.status')}><option value="active">{text('keys.editors.active')}</option><option value="inactive">{text('keys.editors.inactive')}</option></Select>)}
        {limits.map(([name, messageKey]) => {
          const label = text('keys.editors.limitInUsd', { label: text(messageKey) })
          return field(name, label, <Input type="number" name={name} min="0" step="any" required aria-label={label} />)
        })}
        {ipFields.map(([name, messageKey]) => field(name, text(messageKey), <textarea name={name} aria-label={text(messageKey)} className={textarea} spellCheck={false} />))}
        {field('expires_at', text('keys.editors.expiration'), <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={never} onChange={(event) => { setNever(event.target.checked); if (event.target.checked) setExpiry('') }} />{text('keys.editors.neverExpires')}</label>
          {!never && enabled.expires_at && <DateTimePicker label={text('keys.editors.expiration')} value={expiry} disabled={mutation.isPending} onValueChange={setExpiry} />}
          {showExpiryIssue && invalidExpiry && <p role="alert" className="text-xs text-destructive">{text('datePicker.expirationRequired')}</p>}
        </div>)}
      </div>
      {failures.length > 0 && <div role="alert" className="rounded-lg border p-3 text-sm"><p className="font-medium">{text('keys.editors.theseKeysCouldNotBeSaved')}</p><ul className="mt-2 space-y-1 text-destructive">{failures.map(({ id, name, message }) => <li key={id}>{name} — {message}</li>)}</ul></div>}
      {mutation.error && <p role="alert" className="text-sm text-destructive">{errorText(mutation.error)}</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t pt-4"><Button variant="outline" disabled={mutation.isPending} onClick={onClose}>{text('common.close')}</Button><Button type="submit" disabled={mutation.isPending || !pending.length || !Object.values(enabled).some(Boolean)}>{mutation.isPending ? text('keys.editors.saving') : text('keys.editors.updateKeys', { count: count(pending.length) })}</Button></div>
    </form>
  </KeyDialog>
}
