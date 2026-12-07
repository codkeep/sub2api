import { apiClient, API_BASE_URL, type PanelRequestConfig, type SessionTokens } from './request'
import type { AffiliateDetail, ApiKey, AuthResponse, Channel, DashboardStats, LoginRequest, LoginResponse, MonitorView, Pagination, PaymentOrder, PublicSettings, RedeemHistoryItem, RegisterRequest, SubscriptionPlan, UsageLog, User, UserSubscription, WithdrawalRecord } from '@/types'

export type RunMode = 'standard' | 'simple'
export type CurrentUser = User & { run_mode?: RunMode }
export type ActionCaptchaProof = Pick<LoginRequest, 'turnstile_token' | 'tencent_captcha_ticket' | 'tencent_captcha_randstr'>
export type OAuthProvider = 'github' | 'google' | 'linuxdo' | 'dingtalk' | 'wechat' | 'oidc'
export interface OAuthStartRequest { provider: OAuthProvider; params: Record<string, string> }
export interface VerifyCodeRequest extends ActionCaptchaProof { email: string; pending_auth_token?: string; pending_oauth_token?: string }
export interface VerifyCodeResponse { message: string; countdown: number }
export type PendingVerifyCodeResponse = PendingOAuthResponse & Partial<VerifyCodeResponse>
export interface PendingOAuthResponse extends Partial<SessionTokens> {
  auth_result?: string
  redirect?: string
  error?: string
  requires_2fa?: boolean
  temp_token?: string
  user_email_masked?: string
  adoption_required?: boolean
  suggested_display_name?: string
  suggested_avatar_url?: string
  provider?: string
  intent?: string
  step?: string
  choice_reason?: string
  email?: string
  resolved_email?: string
  requires_email_completion?: boolean
  create_account_allowed?: boolean
  existing_account_bindable?: boolean
  invitation_required?: boolean
}
export type PageFilters = { page?: number; page_size?: number }
export interface KeyUsageTotals {
  api_key_id: number
  today_actual_cost: number
  total_actual_cost: number
}

export type KeyFilters = PageFilters & { search?: string; status?: string; group_id?: number | string; sort_by?: string; sort_order?: 'asc' | 'desc' }
export type UsageFilters = PageFilters & {
  start_date?: string; end_date?: string; timezone?: string; api_key_id?: number; group_id?: number; model?: string;
  request_type?: string; stream?: boolean; native_compaction_v2?: boolean | null; billing_type?: number | null;
  billing_mode?: string; sort_by?: string; sort_order?: 'asc' | 'desc'
}
export type OrderFilters = PageFilters & { status?: string; order_type?: string; payment_type?: string }
export interface UserAnnouncement { id: number; title: string; content: string; notify_mode: 'silent' | 'popup'; read_at: string | null; created_at: string; updated_at: string }
export interface ListMonitorResponse { items: MonitorView[] }
export type MessageResult = { message: string }
export type PaymentCancellation = { message: 'cancelled' | 'already_paid' }
export interface CreateKeyRequest {
  name: string
  group_id?: number | null
  custom_key?: string
  ip_whitelist?: string[]
  ip_blacklist?: string[]
  quota?: number
  expires_in_days?: number
  rate_limit_5h?: number
  rate_limit_1d?: number
  rate_limit_7d?: number
}
export type UpdateKeyRequest = Omit<Partial<CreateKeyRequest>, 'custom_key' | 'expires_in_days'> & {
  status?: 'active' | 'inactive'
  expires_at?: string | null
  reset_quota?: boolean
  reset_rate_limit_usage?: boolean
}
export interface UsageAggregate {
  total_requests: number
  total_input_tokens: number
  total_output_tokens: number
  total_tokens: number
  total_cache_tokens: number
  total_cache_read_tokens: number
  total_cache_creation_tokens: number
  total_cost: number
  total_actual_cost: number
  average_duration_ms: number
  endpoints?: Array<{ endpoint: string; requests: number; total_tokens: number; cost: number; actual_cost: number }>
}
export type UsageDashboardFilters = Omit<UsageFilters, keyof PageFilters | 'sort_by' | 'sort_order'> & {
  granularity?: 'day' | 'hour'
  include_trend?: boolean
  include_model_stats?: boolean
  include_group_stats?: boolean
}
export interface UsageRollup {
  requests: number
  total_tokens: number
  cost: number
  actual_cost: number
}
export interface UsageTokenRollup extends UsageRollup {
  input_tokens: number
  output_tokens: number
  cache_creation_tokens: number
  cache_read_tokens: number
}
export interface DashboardSnapshot {
  generated_at: string
  start_date: string
  end_date: string
  granularity: string
  trend?: Array<UsageTokenRollup & { date: string }>
  models?: Array<UsageTokenRollup & { model: string }>
  groups?: Array<UsageRollup & { group_id: number; group_name: string }>
}
export type UsageErrorFilters = Pick<UsageFilters, 'page' | 'page_size' | 'start_date' | 'end_date' | 'api_key_id' | 'model' | 'timezone' | 'sort_by' | 'sort_order'> & { category?: string; status_code?: number }
export interface UsageError {
  id: number
  created_at: string
  model: string
  inbound_endpoint: string
  status_code: number
  category: string
  platform: string
  message: string
  key_name: string
  key_deleted: boolean
  client_ip?: string
  group_name?: string
  request_type?: number
  stream?: boolean
  user_agent?: string
}
export type UsageErrorDetail = UsageError & { error_body?: string | null }
export interface UsageWindowProgress {
  limit_usd: number
  used_usd: number
  remaining_usd: number
  percentage: number
  window_start: string
  resets_at: string
  resets_in_seconds: number
}
export interface SubscriptionProgressEntry {
  subscription: UserSubscription
  progress: {
    id: number
    group_name: string
    expires_at: string
    expires_in_days: number
    daily?: UsageWindowProgress
    weekly?: UsageWindowProgress
    monthly?: UsageWindowProgress
  }
}
export interface SubscriptionSummary {
  active_count: number
  total_used_usd: number
  subscriptions: Array<{
    id: number
    group_id: number
    group_name?: string
    status: string
    expires_at?: string
    daily_used_usd?: number
    weekly_used_usd?: number
    monthly_used_usd?: number
    daily_limit_usd?: number
    weekly_limit_usd?: number
    monthly_limit_usd?: number
  }>
}

export interface PaymentMethodLimit {
  payment_type?: string
  currency?: string
  display_name?: string
  daily_limit: number
  single_min: number
  single_max: number
  fee_rate: number
  available?: boolean
}
export interface PaymentLimits {
  methods: Record<string, PaymentMethodLimit>
  global_min: number
  global_max: number
}
export interface PaymentConfig {
  payment_enabled: boolean
  min_amount: number
  max_amount: number
  daily_limit: number
  max_pending_orders: number
  order_timeout_minutes: number
  balance_disabled: boolean
  balance_recharge_multiplier: number
  subscription_usd_to_cny_rate: number
  enabled_payment_types: string[]
  help_image_url: string
  help_text: string
  stripe_publishable_key: string
}
export interface CheckoutInfo extends PaymentLimits {
  min_amount?: number
  max_amount?: number
  plans: SubscriptionPlan[]
  balance_disabled: boolean
  balance_recharge_multiplier: number
  subscription_usd_to_cny_rate: number
  recharge_fee_rate: number
  recharge_bonus_tiers?: Array<{ min_amount: number; bonus_percent: number }>
  recharge_bonus_mode?: string
  recharge_bonus_notice?: string
  help_text: string
  help_image_url: string
  stripe_publishable_key: string
  alipay_force_qrcode?: boolean
  alipay_mobile_precreate_deep_link?: boolean
}
export interface CreatePaymentOrder {
  amount: number
  payment_type: string
  order_type: PaymentOrder['order_type']
  plan_id?: number
  return_url?: string
  is_mobile?: boolean
  payment_source?: string
  openid?: string
  wechat_resume_token?: string
}
export interface PaymentOrderCreation {
  order_id: number
  amount: number
  pay_amount: number
  fee_rate: number
  bonus_amount: number
  status: string
  result_type?: 'order_created' | 'oauth_required' | 'jsapi_ready'
  payment_type: string
  out_trade_no?: string
  pay_url?: string
  qr_code?: string
  client_secret?: string
  intent_id?: string
  currency?: string
  country_code?: string
  payment_env?: string
  expires_at: string
  payment_mode?: string
  resume_token?: string
  alipay_mobile_precreate_deep_link?: boolean
  oauth?: { authorize_url?: string; appid?: string; openid?: string; scope?: string; state?: string; redirect_url?: string }
  jsapi?: WechatPaymentParameters
  jsapi_payload?: WechatPaymentParameters
}
export interface WechatPaymentParameters {
  appId?: string
  timeStamp?: string
  nonceStr?: string
  package?: string
  signType?: string
  paySign?: string
}
export type PaymentResumeResult = Omit<PaymentOrder, 'provider_instance_id'> & {
  currency: string
  bonus_amount: number
  refund_requested_at?: string
  refund_requested_by?: string
  refund_request_reason?: string
}
export type PublicPaymentVerification = Pick<PaymentOrder, 'out_trade_no' | 'status' | 'created_at' | 'expires_at' | 'paid_at' | 'completed_at'> & { paid: boolean }
export interface WithdrawalInput { amount: number; payout_method: string; payout_account: string; payout_name: string; user_note?: string }
export interface ChannelMonitorDetail {
  id: number
  name: string
  provider: string
  group_name: string
  models: Array<{ model: string; latest_status: string; latest_latency_ms: number | null; availability_7d: number; availability_15d: number; availability_30d: number; avg_latency_7d_ms: number | null }>
}
export type MonitorRange = '90m' | '24h' | '7d' | '30d'
export type MonitorGroupBy = 'platform' | 'platform_group' | 'platform_model' | 'platform_group_model'
export interface MonitorFilter { range: MonitorRange; platform?: string | string[]; group_id?: number | number[]; model?: string | string[] }
export interface MonitorDimensions {
  platforms: Array<{ value: string; label: string; request_count: number }>
  groups: Array<{ id: number; name: string; platform?: string; request_count: number }>
  models: Array<{ value: string; label: string; platform?: string; request_count: number }>
}
export interface MonitorCoverage {
  requested_start: string
  requested_end?: string
  coverage_start: string
  data_through: string
  computed_at: string
  aggregation_lag_seconds: number
  coverage_complete: boolean
  bucket_seconds: number
  bootstrap?: { active: boolean; progress_percent: number; covered_from?: string; target_start?: string } | null
}
export interface MonitorLatency {
  sample_count: number
  p50_ms: number | null
  p90_ms?: number | null
  p95_ms: number | null
  avg_ms: number | null
}
export interface MonitorMetrics {
  request_count: number
  success_requests: number
  error_requests: number
  token_count?: number
  rpm?: number
  tpm?: number
  error_rate: number
  cache_rate: number
  ttft: MonitorLatency
  duration: MonitorLatency
}
export type MonitorHealthState = 'unknown' | 'healthy' | 'warning' | 'critical'
export interface MonitorHealth {
  overall: MonitorHealthState
  error_rate?: MonitorHealthState
  ttft?: MonitorHealthState
  cache?: MonitorHealthState
  score?: number | null
  error_rate_score?: number | null
  ttft_score?: number | null
  cache_score?: number | null
  minimum_sample: number
}
export interface MonitorSnapshot {
  config: { refresh_interval_seconds: number; enabled: boolean; version: number }
  coverage: MonitorCoverage
  metrics: MonitorMetrics
  health: MonitorHealth
  trend: Array<{ bucket_start: string; metrics: MonitorMetrics; health: MonitorHealth }>
}
export interface MonitorModelRow { platform: string; model: string; metrics: MonitorMetrics; health: MonitorHealth }
export interface MonitorMatrixRow {
  platform: string
  group_id?: number
  group_name?: string
  model?: string
  metrics: MonitorMetrics
  health: MonitorHealth
  buckets: MonitorSnapshot['trend']
}
export interface MonitorErrorRow { category: string; count: number; rate: number; ignored?: boolean }
export interface MonitorUserRow { user_id?: number; rank: number; display_label: string; is_self: boolean; can_drilldown: boolean; metrics: MonitorMetrics }
export type MonitorAggregate<T> = { coverage: MonitorCoverage; items: T[] }
export interface McpGrant {
  id: string
  client_id: string
  client_name: string
  scope: 'user' | 'admin'
  read_only: boolean
  created_at: string
  expires_at: string
  last_used_at: string | null
  revoked_at: string | null
  invalidated: boolean
}
export interface McpAuthorization {
  response_type: string
  client_id: string
  redirect_uri: string
  scope?: string
  state?: string
  code_challenge: string
  code_challenge_method: string
  resource: string
}
export interface McpConsent { client_id: string; client_name: string; redirect_uri: string; resource: string; scope: 'mcp' }
export interface McpDecision { authorization: McpAuthorization; approved: boolean; scope: McpGrant['scope']; read_only: boolean }

export async function getPanel<T>(path: string, config?: PanelRequestConfig): Promise<T> {
  return (await apiClient.get<T>(path, config)).data
}

export async function postPanel<T>(path: string, body?: unknown, config?: PanelRequestConfig): Promise<T> {
  return (await apiClient.post<T>(path, body, config)).data
}

export function getCustomPage(slug: string, signal?: AbortSignal) {
  return getPanel<string>(`/pages/${encodeURIComponent(slug)}`, { signal, responseType: 'text', transformResponse: (value) => value })
}

export const authAPI = {
  login: (body: LoginRequest) => postPanel<LoginResponse>('/auth/login', body),
  login2FA: (body: { temp_token: string; totp_code: string }) => postPanel<AuthResponse>('/auth/login/2fa', body),
  register: (body: RegisterRequest) => postPanel<AuthResponse>('/auth/register', body),
  getCurrentUser: (signal?: AbortSignal) => getPanel<CurrentUser>('/auth/me', { signal }),
  getPublicSettings: (signal?: AbortSignal) => getPanel<PublicSettings>('/settings/public', { signal }),
  logout: (refreshToken?: string | null) => postPanel<void>('/auth/logout', refreshToken ? { refresh_token: refreshToken } : undefined),
  revokeAllSessions: () => postPanel<{ message: string }>('/auth/revoke-all-sessions'),
  prepareOAuthBindAccessTokenCookie: () => postPanel<void>('/auth/oauth/bind-token'),
  sendVerifyCode: (body: VerifyCodeRequest) => postPanel<VerifyCodeResponse>('/auth/send-verify-code', body),
  sendPendingOAuthVerifyCode: (body: VerifyCodeRequest) => postPanel<PendingVerifyCodeResponse>('/auth/oauth/pending/send-verify-code', body),
  validatePromoCode: (code: string) => postPanel<{ valid: boolean; bonus_amount?: number; error_code?: string; message?: string }>('/auth/validate-promo-code', { code }),
  validateInvitationCode: (code: string) => postPanel<{ valid: boolean; error_code?: string }>('/auth/validate-invitation-code', { code }),
  forgotPassword: (body: { email: string } & ActionCaptchaProof) => postPanel<{ message: string }>('/auth/forgot-password', body),
  resetPassword: (body: { email: string; token: string; new_password: string }) => postPanel<{ message: string }>('/auth/reset-password', body),
  exchangePendingOAuthCompletion: (body: Record<string, unknown> = {}) => postPanel<PendingOAuthResponse>('/auth/oauth/pending/exchange', body),
  completeOAuthRegistration: (provider: OAuthProvider, body: Record<string, unknown>) => postPanel<PendingOAuthResponse>(`/auth/oauth/${provider}/complete-registration`, body),
  bindPendingOAuthLogin: (body: Record<string, unknown>) => postPanel<PendingOAuthResponse>('/auth/oauth/pending/bind-login', body),
  createPendingOAuthAccount: (body: Record<string, unknown>) => postPanel<PendingOAuthResponse>('/auth/oauth/pending/create-account', body),
  startOAuthLogin(request: OAuthStartRequest, proof?: ActionCaptchaProof): Promise<{ authorize_url: string }> {
    const route = `/auth/oauth/${request.provider}/start`
    if (proof) return postPanel(route, proof, { params: request.params })
    return Promise.resolve({ authorize_url: `${API_BASE_URL}${route}?${new URLSearchParams(request.params)}` })
  },
  async loginWithPasskey(proof?: ActionCaptchaProof): Promise<AuthResponse> {
    if (!globalThis.PublicKeyCredential || !globalThis.navigator?.credentials) throw new Error('This browser does not support passkeys.')
    const begin = await postPanel<{ session_token: string; options: { publicKey: PublicKeyCredentialRequestOptionsJSON } }>('/auth/passkey/login/begin', proof)
    const raw = begin.options.publicKey
    const publicKey = typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function'
      ? PublicKeyCredential.parseRequestOptionsFromJSON(raw)
      : legacyRequestOptions(raw)
    const credential = await navigator.credentials.get({ publicKey })
    if (!(credential instanceof PublicKeyCredential) || !(credential.response instanceof AuthenticatorAssertionResponse)) throw new Error('Passkey sign-in cancelled.')
    const response = credential.response
    return postPanel('/auth/passkey/login/finish', {
      session_token: begin.session_token,
      credential: {
        id: credential.id, rawId: toBase64Url(credential.rawId), type: credential.type,
        authenticatorAttachment: credential.authenticatorAttachment,
        clientExtensionResults: credential.getClientExtensionResults(),
        response: {
          authenticatorData: toBase64Url(response.authenticatorData), clientDataJSON: toBase64Url(response.clientDataJSON),
          signature: toBase64Url(response.signature), userHandle: response.userHandle && toBase64Url(response.userHandle),
        },
      },
    })
  },
}

function legacyRequestOptions(raw: PublicKeyCredentialRequestOptionsJSON): PublicKeyCredentialRequestOptions {
  const { allowCredentials, challenge, extensions, rpId, timeout, userVerification } = raw
  const validTransports = new Set<AuthenticatorTransport>(['ble', 'hybrid', 'internal', 'nfc', 'usb'])
  const verification = userVerification === 'required' || userVerification === 'preferred' || userVerification === 'discouraged'
    ? userVerification
    : undefined
  return {
    challenge: fromBase64Url(challenge),
    allowCredentials: allowCredentials?.filter((entry) => entry.type === 'public-key').map((entry) => ({
      type: 'public-key',
      id: fromBase64Url(entry.id),
      transports: entry.transports?.filter((transport): transport is AuthenticatorTransport => validTransports.has(transport as AuthenticatorTransport)),
    })),
    extensions: extensions ? { appid: extensions.appid, credProps: extensions.credProps } : undefined,
    rpId,
    timeout,
    userVerification: verification,
  }
}

function fromBase64Url(value: string): ArrayBuffer {
  const normal = value.replace(/-/g, '+').replace(/_/g, '/')
  const bytes = Uint8Array.from(atob(normal + '='.repeat((4 - normal.length % 4) % 4)), (char) => char.charCodeAt(0))
  return bytes.buffer
}

function toBase64Url(value: ArrayBuffer): string {
  const binary = Array.from(new Uint8Array(value), (byte) => String.fromCharCode(byte)).join('')
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export const paymentAPI = {
  config: (signal?: AbortSignal) => getPanel<PaymentConfig>('/payment/config', { signal }),
  checkout: (signal?: AbortSignal) => getPanel<CheckoutInfo>('/payment/checkout-info', { signal }),
  plans: (signal?: AbortSignal) => getPanel<Array<Omit<SubscriptionPlan, 'features'> & { features: string }>>('/payment/plans', { signal }),
  limits: (signal?: AbortSignal) => getPanel<PaymentLimits>('/payment/limits', { signal }),
  createOrder: (body: CreatePaymentOrder) => postPanel<PaymentOrderCreation>('/payment/orders', body),
  orders: (filters: OrderFilters, signal?: AbortSignal) => getPanel<Pagination<PaymentOrder>>('/payment/orders/my', { params: filters, signal }),
  order: (id: number, signal?: AbortSignal) => getPanel<PaymentOrder>(`/payment/orders/${id}`, { signal }),
  cancelOrder: (id: number) => postPanel<PaymentCancellation>(`/payment/orders/${id}/cancel`),
  verifyOrder: (tradeNo: string, signal?: AbortSignal) => postPanel<PaymentOrder>('/payment/orders/verify', { out_trade_no: tradeNo }, { signal }),
  verifyOrderPublic: (tradeNo: string, signal?: AbortSignal) => postPanel<PublicPaymentVerification>('/payment/public/orders/verify', { out_trade_no: tradeNo }, { signal }),
  resolveOrderPublic: (resumeToken: string, signal?: AbortSignal) => postPanel<PaymentResumeResult>('/payment/public/orders/resolve', { resume_token: resumeToken }, { signal }),
  requestRefund: (id: number, reason: string) => postPanel<MessageResult>(`/payment/orders/${id}/refund-request`, { reason }),
  refundProviders: (signal?: AbortSignal) => getPanel<{ provider_instance_ids: string[] }>('/payment/orders/refund-eligible-providers', { signal }),
}

function monitorRequest(filter: MonitorFilter, signal?: AbortSignal, groupBy?: MonitorGroupBy): PanelRequestConfig {
  return { params: { ...filter, group_by: groupBy }, paramsSerializer: { indexes: null }, signal }
}

export const monitorAPI = {
  list: (signal?: AbortSignal) => getPanel<ListMonitorResponse>('/channel-monitors', { signal }),
  detail: (id: number, signal?: AbortSignal) => getPanel<ChannelMonitorDetail>(`/channel-monitors/${id}/status`, { signal }),
  dimensions: (filter: MonitorFilter, signal?: AbortSignal) => getPanel<MonitorDimensions>('/channel-monitor-v2/dimensions', monitorRequest(filter, signal)),
  snapshot: (filter: MonitorFilter, signal?: AbortSignal) => getPanel<MonitorSnapshot>('/channel-monitor-v2/snapshot', monitorRequest(filter, signal)),
  matrix: (filter: MonitorFilter, groupBy: MonitorGroupBy, signal?: AbortSignal) => getPanel<MonitorAggregate<MonitorMatrixRow> & { group_by: MonitorGroupBy }>('/channel-monitor-v2/matrix', monitorRequest(filter, signal, groupBy)),
  models: (filter: MonitorFilter, signal?: AbortSignal) => getPanel<MonitorAggregate<MonitorModelRow>>('/channel-monitor-v2/models', monitorRequest(filter, signal)),
  errors: (filter: MonitorFilter, signal?: AbortSignal) => getPanel<MonitorAggregate<MonitorErrorRow>>('/channel-monitor-v2/errors', monitorRequest(filter, signal)),
  users: (filter: MonitorFilter, signal?: AbortSignal) => getPanel<MonitorAggregate<MonitorUserRow>>('/channel-monitor-v2/users', monitorRequest(filter, signal)),
}

export const mcpAPI = {
  config: (signal?: AbortSignal) => getPanel<{ resource: string }>('/user/mcp/config', { signal }),
  grants: (signal?: AbortSignal) => getPanel<McpGrant[]>('/user/mcp/grants', { signal }),
  async revokeGrant(id: string): Promise<void> {
    await apiClient.delete(`/user/mcp/grants/${encodeURIComponent(id)}`)
  },
  previewAuthorization: (authorization: McpAuthorization, signal?: AbortSignal) => getPanel<McpConsent>('/user/mcp/authorize', { params: authorization, signal }),
  authorize: (decision: McpDecision) => postPanel<{ redirect_url: string }>('/user/mcp/authorize', decision),
}

export const api = {
  profile: (signal?: AbortSignal) => getPanel<User>('/user/profile', { signal }),
  keys: (filters: KeyFilters, signal?: AbortSignal) => getPanel<Pagination<ApiKey>>('/keys', { params: filters, signal }),
  key: (id: number, signal?: AbortSignal) => getPanel<ApiKey>(`/keys/${id}`, { signal }),
  availableGroups: <T>(signal?: AbortSignal) => getPanel<T>('/groups/available', { signal }),
  keyUsageTotals: (ids: number[], signal?: AbortSignal) => postPanel<{ stats: Record<string, KeyUsageTotals> }>('/usage/dashboard/api-keys-usage', { api_key_ids: ids }, { signal }),
  groupRates: (signal?: AbortSignal) => getPanel<Record<number, number> | null>('/groups/rates', { signal }),
  usage: (filters: UsageFilters, signal?: AbortSignal) => getPanel<Pagination<UsageLog>>('/usage', { params: filters, signal }),
  usageStats: (filters: UsageDashboardFilters, signal?: AbortSignal) => getPanel<UsageAggregate>('/usage/stats', { params: filters, signal }),
  usageSnapshot: (filters: UsageDashboardFilters, signal?: AbortSignal) => getPanel<DashboardSnapshot>('/usage/dashboard/snapshot-v2', { params: filters, signal }),
  usageErrors: (filters: UsageErrorFilters, signal?: AbortSignal) => getPanel<Pagination<UsageError>>('/usage/errors', { params: filters, signal }),
  usageError: (id: number, signal?: AbortSignal) => getPanel<UsageErrorDetail>(`/usage/errors/${id}`, { signal }),
  dashboardStats: (signal?: AbortSignal) => getPanel<DashboardStats>('/usage/dashboard/stats', { signal }),
  dashboardTrend: (filters: UsageDashboardFilters, signal?: AbortSignal) => getPanel<Pick<DashboardSnapshot, 'trend' | 'start_date' | 'end_date' | 'granularity'>>('/usage/dashboard/trend', { params: filters, signal }),
  dashboardModels: (filters: UsageDashboardFilters, signal?: AbortSignal) => getPanel<Pick<DashboardSnapshot, 'models' | 'start_date' | 'end_date'>>('/usage/dashboard/models', { params: filters, signal }),
  availableChannels: (signal?: AbortSignal) => getPanel<Channel[]>('/channels/available', { signal }),
  channelMonitors: (signal?: AbortSignal) => getPanel<ListMonitorResponse>('/channel-monitors', { signal }),
  subscriptions: (signal?: AbortSignal) => getPanel<UserSubscription[]>('/subscriptions', { signal }),
  activeSubscriptions: (signal?: AbortSignal) => getPanel<UserSubscription[]>('/subscriptions/active', { signal }),
  subscriptionProgress: (signal?: AbortSignal) => getPanel<SubscriptionProgressEntry[]>('/subscriptions/progress', { signal }),
  subscriptionSummary: (signal?: AbortSignal) => getPanel<SubscriptionSummary>('/subscriptions/summary', { signal }),
  announcements: (signal?: AbortSignal) => getPanel<UserAnnouncement[]>('/announcements', { signal }),
  markAnnouncementRead: (id: number) => postPanel<MessageResult>(`/announcements/${id}/read`),
  orders: paymentAPI.orders,
  order: paymentAPI.order,
  payment: paymentAPI,
  monitor: monitorAPI,
  mcp: mcpAPI,
  redeem: (code: string) => postPanel<RedeemHistoryItem>('/redeem', { code }),
  redeemHistory: (filters: PageFilters, signal?: AbortSignal) => getPanel<Pagination<RedeemHistoryItem>>('/redeem/history', { params: filters, signal }),
  affiliate: (signal?: AbortSignal) => getPanel<AffiliateDetail>('/user/aff', { signal }),
  transferAffiliateQuota: () => postPanel<{ transferred_quota: number; balance: number }>('/user/aff/transfer'),
  withdrawals: (filters: PageFilters & { status?: string }, signal?: AbortSignal) => getPanel<Pagination<WithdrawalRecord>>('/user/aff/withdrawals', { params: filters, signal }),
  withdrawalPolicy: (signal?: AbortSignal) => getPanel<{ minimum_amount: number }>('/user/aff/withdrawal-policy', { signal }),
  applyWithdrawal: (body: WithdrawalInput, idempotencyKey: string) => postPanel<WithdrawalRecord>('/user/aff/withdrawals', body, { headers: { 'Idempotency-Key': idempotencyKey } }),
}
