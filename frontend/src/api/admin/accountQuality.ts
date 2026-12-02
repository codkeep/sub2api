import type { AccountPlatform, AccountType } from '@/types'
import { apiClient } from '@/api/client'

export type QualityStatus = 'queued' | 'running' | 'completed' | 'failed' | 'skipped'
export type QualityPeriod = 'daily' | 'hourly' | 'minutely'
export type QualityDisplayMode = 'auto' | 'svg' | 'image' | 'text'
export type QualityImageKind = 'svg' | 'image'
export type QualityOutputKind = QualityImageKind | 'text'
export type QualityTone = 'pass' | 'warning' | 'fail'
export interface QualityRule {
  label: string
  tone: QualityTone
  match: 'any' | 'all'
  keywords: string[]
}
export interface QualityResultFormat {
  display?: QualityDisplayMode
  fallback?: QualityTone | 'demote' | ''
  rules?: QualityRule[]
}
export interface QualityVerdict {
  tone?: QualityTone
  label?: string
  matched_keywords?: string[]
  fallback?: boolean
  demote?: boolean
}
export interface QualitySampleResult {
  kind: QualityOutputKind | ''
  image?: string
  text_preview?: string
  verdict: QualityVerdict
}
export interface QualityTemplate {
  id: string
  revision: number
  name: string
  prompt: string
  result_format?: QualityResultFormat
}
export interface QualityTaskInput {
  revision: number
  name: string
  template_id: string
  model: string
  reasoning_effort: string
  enabled: boolean
  period: QualityPeriod
  every: number
  daily_at: string
  zone: string
  keep_count: number
  api_key_id: number
  api_group_id: number
  account_ids: number[]
}
export interface QualityTask extends Omit<QualityTaskInput, 'account_ids'> {
  id: number
  api_key_valid: boolean
  api_key_hidden: boolean
  api_key_name: string
  api_group_name: string
  next_at: string | null
  follow_eligible: boolean
  template_name: string
  account_count: number
  active: boolean
  latest: QualityRun
  preview_id: number
  preview_kind?: QualityOutputKind
  preview_text?: string
  preview_finished_at: string | null
}
export interface QualityAccount {
  id: number
  name: string
  platform: AccountPlatform | null
  type: AccountType | null
  status: string
  status_until: string | null
  schedulable: boolean
  auth_mode?: string
  plan_type?: string
  subscription_expires_at?: string
  concurrency: number
  eligible: boolean
  available: boolean
  demoted_until: string | null
}
export type QualityModelSource = Pick<QualityAccount, 'id' | 'name' | 'platform' | 'type'>

export interface QualityModel {
  id: string
  display_name: string
  reasoning_efforts: string[]
}
export interface QualityCatalog {
  models: QualityModel[]
  fallback: boolean
}
export interface QualityRun {
  id: number
  source: 'manual' | 'scheduled'
  template: string
  model: string
  reasoning_effort: string
  queued_at: string | null
  started_at: string | null
  finished_at: string | null
  total_count: number
  done_count: number
  completed_count: number
  failed_count: number
}
export interface QualitySkipContext {
  code: string
  subject: 'account' | 'parent' | 'task'
  account_status?: string
  parent_status?: string
  until?: string
}
export interface QualityResult {
  id: number
  run_id: number
  account_id: number
  account_name: string
  status: QualityStatus
  source: QualityRun['source']
  template: string
  model: string
  reasoning_effort: string
  queued_at: string
  started_at: string | null
  finished_at: string | null
  code?: string
  note?: string
  skip_context?: QualitySkipContext
  output?: string
  prompt?: string
  has_svg: boolean
  preview_kind?: QualityOutputKind
  display_mode?: QualityDisplayMode
  text_preview?: string
  image?: string
  verdict?: QualityVerdict
  upstream_model?: string
  upstream_effort?: string
  request_id?: string
  elapsed_ms: number
  attempt_count: number
  retry_stop_note?: string
  attempt_history?: { attempt: number; status: 'failed' | 'completed'; note?: string; request_id?: string; recorded_at: string }[]
  account_available: boolean
  account_demoted_until: string | null
  demotion_keyword?: string
  auto_demoted_until?: string
}
export interface QualityDemotionRule {
  keyword: string
  minutes: number | null
}
export interface QualityDemotionSettings {
  revision: number
  default_minutes: number
  auto_enabled: boolean
  rules: QualityDemotionRule[]
}
export interface QualityDispatchSettings {
  revision: number
  total_concurrency: number
  task_concurrency: number
}
export interface QualityRetrySettings {
  revision: number
  enabled: boolean
  retries: number
  keywords: string[]
}
export interface QualityAPIKey {
  id: number
  name: string
  group_id: number
  group_name: string
}
interface Page<T> {
  items: T[]
  total: number
  page_size: number
}
const root = '/admin/account-quality'
const tasks = `${root}/tasks`
export const accountQuality = {
  demotionSettings: async () => (await apiClient.get<QualityDemotionSettings>(`${root}/settings`)).data,
  saveDemotionSettings: async (value: QualityDemotionSettings) =>
    (await apiClient.put<QualityDemotionSettings>(`${root}/settings`, value)).data,
  dispatchSettings: async (signal?: AbortSignal) => (await apiClient.get<QualityDispatchSettings>(`${root}/dispatch-settings`, { signal })).data,
  saveDispatchSettings: async (value: QualityDispatchSettings) =>
    (await apiClient.put<QualityDispatchSettings>(`${root}/dispatch-settings`, value)).data,
  retrySettings: async () => (await apiClient.get<QualityRetrySettings>(`${root}/retry-settings`)).data,
  saveRetrySettings: async (value: QualityRetrySettings) =>
    (await apiClient.put<QualityRetrySettings>(`${root}/retry-settings`, value)).data,
  keys: async (page: number, search: string, signal: AbortSignal) =>
    (await apiClient.get<Page<QualityAPIKey>>(`${root}/api-keys`, { params: { page, search }, signal })).data,
  keyAccounts: async (key: QualityAPIKey, signal: AbortSignal) =>
    (await apiClient.get<{ accounts: QualityAccount[]; model_sources: QualityModelSource[] }>(`${root}/api-keys/${key.id}/accounts`, { params: { group_id: key.group_id }, signal })).data,
  latest: async (id: number, page: number, pageSize: number) =>
    (await apiClient.get<Page<QualityResult>>(`${tasks}/${id}/latest`, { params: { page, page_size: pageSize } })).data,
  tasks: async (page: number) => (await apiClient.get<Page<QualityTask>>(tasks, { params: { page } })).data,
  saveTask: async (id: number | undefined, value: QualityTaskInput) =>
    id ? apiClient.put(`${tasks}/${id}`, value) : apiClient.post(tasks, value),
  deleteTask: async (id: number) => apiClient.delete(`${tasks}/${id}`),
  setEnabled: async (id: number, revision: number, enabled: boolean) =>
    apiClient.put(`${tasks}/${id}/enabled`, { revision, enabled }),
  run: async (id: number) => apiClient.post(`${tasks}/${id}/run`),
  capacity: async (ids: number[], signal: AbortSignal) =>
    (await apiClient.get<Record<string, number>>(`${root}/capacity`, { params: { ids: ids.join(',') }, signal })).data,
  taskAccounts: async (id: number, signal?: AbortSignal) => (await apiClient.get<QualityAccount[]>(`${tasks}/${id}/accounts`, { signal })).data,
  models: async (key: QualityAPIKey, id: number, signal: AbortSignal) =>
    (await apiClient.get<QualityCatalog>(`${root}/api-keys/${key.id}/accounts/${id}/models`, { params: { group_id: key.group_id }, signal })).data,
  templates: async () => (await apiClient.get<QualityTemplate[]>(`${root}/templates`)).data,
  saveTemplate: async (v: QualityTemplate) =>
    (v.id
      ? await apiClient.put<QualityTemplate>(`${root}/templates/${encodeURIComponent(v.id)}`, v)
      : await apiClient.post<QualityTemplate>(`${root}/templates`, v)).data,
  runs: async (id: number, page: number) =>
    (await apiClient.get<Page<QualityRun>>(`${tasks}/${id}/runs`, { params: { page } })).data,
  runResults: async (id: number, run: number, page: number, pageSize: number) =>
    (await apiClient.get<Page<QualityResult> & { run: QualityRun }>(`${tasks}/${id}/runs/${run}/results`, { params: { page, page_size: pageSize } })).data,
  history: async (id: number, page: number, pageSize: number, account?: number) =>
    (await apiClient.get<Page<QualityResult>>(account ? `${tasks}/${id}/accounts/${account}/history` : `${tasks}/${id}/history`, { params: { page, page_size: pageSize } })).data,
  previewTemplate: async (format: QualityResultFormat, sample: string, signal: AbortSignal) =>
    (await apiClient.post<QualitySampleResult>(`${root}/templates/preview`, { result_format: format, sample }, { signal })).data,
  preview: async (id: number, job: number, signal: AbortSignal) =>
    (await apiClient.get<{ kind?: QualityImageKind; output: string }>(`${tasks}/${id}/results/${job}/preview`, { signal })).data,
  result: async (id: number, job: number, signal?: AbortSignal) =>
    (await apiClient.get<QualityResult>(`${tasks}/${id}/results/${job}`, { signal })).data,
  demote: async (id: number, revision?: number) =>
    (await apiClient.put<{ demoted_until: string | null }>(`${root}/accounts/${id}/demotion`,
      revision === undefined ? { restore: true } : { revision })).data,
}
