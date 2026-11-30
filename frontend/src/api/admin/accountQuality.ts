import { apiClient } from '@/api/client'

export type QualityStatus = 'queued' | 'running' | 'completed' | 'failed' | 'skipped'
export interface QualityTemplate {
  id: string
  name: string
  prompt: string
}
export interface QualitySettings {
  revision: number
  enabled: boolean
  daily_at: string
  zone: string
  model: string
  active_template: string
  templates: QualityTemplate[]
  keep_count: number
  next_at: string | null
}
export interface QualityAccount {
  id: number
  name: string
  priority: number
  eligible: boolean
  demoted_until: string | null
  latest_id: number
  latest_status: QualityStatus | ''
  latest_at: string | null
}
export interface QualityResult {
  id: number
  account_id: number
  status: QualityStatus
  source: 'manual' | 'scheduled'
  template: string
  model: string
  queued_at: string
  started_at: string | null
  finished_at: string | null
  code?: string
  note?: string
  output?: string
  prompt?: string
}
const root = '/admin/account-quality'
export const accountQuality = {
  settings: async () => (await apiClient.get<QualitySettings>(`${root}/settings`)).data,
  save: async (value: QualitySettings) =>
    (await apiClient.put<QualitySettings>(`${root}/settings`, value)).data,
  accounts: async (page: number, search: string, all: boolean) =>
    (
      await apiClient.get<{ items: QualityAccount[]; total: number; pages: number }>(
        `${root}/accounts`,
        { params: { page, search, all } },
      )
    ).data,
  run: (id: number) => apiClient.post(`${root}/accounts/${id}/run`),
  demote: (id: number, minutes: number) => apiClient.put(`${root}/accounts/${id}/demotion`, { minutes }),
  history: async (id: number) =>
    (await apiClient.get<QualityResult[]>(`${root}/accounts/${id}/history`)).data,
  result: async (id: number, job: number) =>
    (await apiClient.get<QualityResult>(`${root}/accounts/${id}/history/${job}`)).data,
}
