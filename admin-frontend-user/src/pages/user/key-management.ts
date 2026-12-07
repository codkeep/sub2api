import { apiClient } from '@/services/request'
import { useAuthStore } from '@/stores/auth-store'
import type { ApiKey, KeyGroup } from '@/types'

export type KeyWrite = Partial<{
  name: string
  group_id: number
  custom_key: string
  status: 'active' | 'inactive'
  quota: number
  rate_limit_5h: number
  rate_limit_1d: number
  rate_limit_7d: number
  ip_whitelist: string[]
  ip_blacklist: string[]
  expires_at: string
  expires_in_days: number
  reset_quota: boolean
  reset_rate_limit_usage: boolean
}>

export const keyWriteDomains = ['keys', 'dashboard', 'batch-image'] as const
export const splitIPs = (value: FormDataEntryValue | null) => String(value ?? '').split(/[\s,]+/).filter(Boolean)
export const updateKey = async (id: number, body: KeyWrite) => (await apiClient.put<ApiKey>(`/keys/${id}`, body)).data

export async function updateKeyBatch(ids: number[], body: KeyWrite) {
  const { epoch, user } = useAuthStore.getState()
  const failures: { id: number; error: unknown }[] = []
  const succeeded: number[] = []
  const unique = Array.from(new Set(ids))
  for (let offset = 0; offset < unique.length; offset += 5) {
    const state = useAuthStore.getState()
    if (state.status !== 'authenticated' || state.epoch !== epoch || state.user?.id !== user?.id) throw new Error('Authentication session changed.')
    const batch = unique.slice(offset, offset + 5)
    const results = await Promise.allSettled(batch.map((id) => updateKey(id, body)))
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') succeeded.push(batch[index])
      else failures.push({ id: batch[index], error: result.reason })
    })
  }
  return { succeeded, failures }
}

export function groupsForKey(groups: KeyGroup[], key?: ApiKey): KeyGroup[] {
  const id = key?.group_id
  return id && !groups.some((group) => group.id === id)
    ? [key.group ?? { id, name: `#${id}` }, ...groups]
    : groups
}

export function localDateInput(value?: string | null) {
  if (!value) return ''
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

export function keyWindows(key: ApiKey) {
  return [
    { name: '5h', used: key.usage_5h, limit: key.rate_limit_5h, reset: key.reset_5h_at },
    { name: '1d', used: key.usage_1d, limit: key.rate_limit_1d, reset: key.reset_1d_at },
    { name: '7d', used: key.usage_7d, limit: key.rate_limit_7d, reset: key.reset_7d_at },
  ]
}
