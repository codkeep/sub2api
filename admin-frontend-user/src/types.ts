import type { IdentityBinding } from '@/lib/account-identity'

export interface PublicSettings {
  server_utc_offset?: string
  site_name: string
  site_logo: string
  site_subtitle: string
  doc_url: string
  home_content: string
  compact_home_enabled: boolean
  model_plaza_enabled: boolean
  model_plaza_require_auth: boolean
  registration_email_suffix_whitelist?: string[]
  registration_email_domain_quota_enabled?: boolean
  login_agreement_enabled?: boolean
  login_agreement_mode?: 'modal' | 'checkbox' | string
  login_agreement_updated_at?: string
  login_agreement_revision?: string
  login_agreement_documents?: Array<{ id: string; title: string; content_md: string }>
  channel_monitor_default_interval_seconds?: number
  channel_monitor_hide_throughput?: boolean
  channel_monitor_show_quota?: boolean
  channel_monitor_hide_user_ranking?: boolean
  registration_enabled: boolean
  email_verify_enabled: boolean
  password_reset_enabled: boolean
  invitation_code_enabled: boolean
  promo_code_enabled: boolean
  payment_enabled: boolean
  payment_balance_disabled: boolean
  subscription_enabled: boolean
  affiliate_enabled: boolean
  available_channels_enabled: boolean
  channel_monitor_enabled: boolean
  channel_monitor_mode?: 'v1' | 'v2'
  allow_user_view_error_requests?: boolean
  mcp_enabled?: boolean
  passkey_enabled?: boolean
  turnstile_enabled: boolean
  turnstile_site_key: string
  tencent_captcha_enabled?: boolean
  tencent_captcha_app_id?: string
  aliyun_captcha_enabled?: boolean
  aliyun_captcha_scene_id?: string
  github_oauth_enabled: boolean
  google_oauth_enabled: boolean
  linuxdo_oauth_enabled: boolean
  dingtalk_oauth_enabled?: boolean
  wechat_oauth_enabled: boolean
  oidc_oauth_enabled: boolean
  oidc_oauth_provider_name: string
  contact_info: string
  api_base_url?: string
  aliyun_captcha_prefix?: string
  aliyun_captcha_region?: string
  tencent_captcha_region?: string
  force_email_on_third_party_signup?: boolean
  wechat_oauth_open_enabled?: boolean
  wechat_oauth_mp_enabled?: boolean
  wechat_oauth_mobile_enabled?: boolean
  balance_low_notify_enabled?: boolean
  balance_low_notify_threshold?: number
  table_default_page_size?: number
  table_page_size_options?: number[]
  custom_endpoints: Array<{ name: string; endpoint: string; description: string }>
  custom_menu_items: Array<{ id: string; label: string; icon_svg: string; url: string; page_slug?: string; visibility: 'user' | 'admin'; sort_order: number }>
  backend_mode_enabled: boolean
  version: string
  subscription_unit_name?: string
  subscription_units?: Array<{ id: string; name: string; units_per_usd: number }>
}

export type ProfileSource = string | { provider?: string; source?: string; provider_label?: string }

export interface User {
  id: number
  username: string
  email: string
  avatar_url?: string | null
  email_bound?: boolean
  auth_bindings?: Record<string, IdentityBinding>
  identity_bindings?: Record<string, IdentityBinding>
  avatar_source?: ProfileSource | null
  username_source?: ProfileSource | null
  display_name_source?: ProfileSource | null
  nickname_source?: ProfileSource | null
  profile_sources?: Partial<Record<'avatar' | 'username' | 'display_name' | 'nickname', ProfileSource | null>>
  role: 'admin' | 'user'
  balance: number
  frozen_balance?: number
  concurrency: number
  status: 'active' | 'disabled'
  subscriptions?: UserSubscription[]
  balance_notify_enabled: boolean
  balance_notify_threshold: number | null
  balance_notify_extra_emails: NotifyEmailEntry[]
  created_at: string
  updated_at: string
}

export interface SubscriptionGroup {
  name: string
  description?: string
  platform?: string
  pricing_unit?: string
  subscription_type?: string
  subscription_usage_display?: string
  daily_limit_usd?: number | null
  weekly_limit_usd?: number | null
  monthly_limit_usd?: number | null
  rate_multiplier?: number
  peak_rate_enabled?: boolean
  peak_start?: string
  peak_end?: string
  peak_rate_multiplier?: number
}

export interface UserSubscription {
  id: number
  user_id: number
  group_id: number
  group_name?: string
  group?: SubscriptionGroup
  status: string
  starts_at?: string | null
  expires_at: string | null
  daily_window_start?: string | null
  weekly_window_start?: string | null
  monthly_window_start?: string | null
  daily_limit_usd?: number | null
  weekly_limit_usd?: number | null
  monthly_limit_usd?: number | null
  daily_usage_usd?: number
  weekly_usage_usd?: number
  monthly_usage_usd?: number
}

export interface NotifyEmailEntry {
  email: string
  disabled: boolean
  verified: boolean
}

export interface AuthResponse {
  access_token: string
  refresh_token?: string
  expires_in?: number
  token_type: string
  user: User & { run_mode?: 'standard' | 'simple' }
}

export interface LoginRequest {
  email: string
  password: string
  turnstile_token?: string
  tencent_captcha_ticket?: string
  tencent_captcha_randstr?: string
}

export interface LoginTwoFactorResponse {
  requires_2fa: true
  temp_token: string
  user_email_masked?: string
}

export type LoginResponse = AuthResponse | LoginTwoFactorResponse

export interface RegisterRequest {
  email: string
  password: string
  verify_code?: string
  turnstile_token?: string
  tencent_captcha_ticket?: string
  tencent_captcha_randstr?: string
  promo_code?: string
  invitation_code?: string
  aff_code?: string
}

export interface Pagination<T> {
  items: T[]
  total: number
  page: number
  page_size: number
  pages: number
}

export interface KeyGroup {
  id: number
  name: string
  description?: string
  platform?: string
  subscription_type?: string
  allow_batch_image_generation?: boolean
  claude_code_only?: boolean
  allow_messages_dispatch?: boolean
  rate_multiplier?: number
  peak_rate_enabled?: boolean
  peak_start?: string
  peak_end?: string
  peak_rate_multiplier?: number
}

export type ApiKeyStatus = 'active' | 'inactive' | 'disabled' | 'quota_exhausted' | 'expired'

export interface ApiKey {
  id: number
  key: string
  name: string
  status: ApiKeyStatus
  group_id?: number | null
  group?: KeyGroup
  ip_whitelist?: string[] | null
  ip_blacklist?: string[] | null
  quota: number
  quota_used: number
  expires_at?: string | null
  rate_limit_5h?: number
  rate_limit_1d?: number
  rate_limit_7d?: number
  usage_5h?: number
  usage_1d?: number
  usage_7d?: number
  reset_5h_at?: string | null
  reset_1d_at?: string | null
  reset_7d_at?: string | null
  current_concurrency?: number
  last_used_at?: string | null
  last_used_ip?: string | null
  created_at: string
  updated_at: string
}

export interface UsageLog {
  id: number
  api_key_id: number
  api_key?: { id: number; name: string }
  group_id: number | null
  group?: Pick<SubscriptionGroup, 'name' | 'platform' | 'pricing_unit' | 'subscription_type'> & { id: number }
  model: string
  response_model?: string | null
  reasoning_effort?: string | null
  service_tier?: string | null
  inbound_endpoint?: string | null
  ip_address?: string | null
  user_agent?: string | null
  request_type?: string | null
  stream?: boolean
  openai_ws_mode?: boolean
  native_compaction_v2?: boolean
  billing_type: number
  billing_mode?: string | null
  image_count?: number
  image_size?: string | null
  image_input_size?: string | null
  image_output_size?: string | null
  image_input_tokens?: number
  image_output_tokens?: number
  image_input_cost?: number
  image_output_cost?: number
  image_size_source?: string | null
  image_size_breakdown?: Record<string, number> | null
  media_type?: string | null
  input_tokens: number
  output_tokens: number
  cache_read_tokens: number
  cache_creation_tokens: number
  cache_creation_5m_tokens?: number
  cache_creation_1h_tokens?: number
  cache_creation_30m_tokens?: number
  cache_creation_12h_tokens?: number
  cache_ttl_overridden?: boolean
  input_cost: number
  output_cost: number
  cache_read_cost: number
  cache_creation_cost: number
  total_cost: number
  actual_cost: number
  rate_multiplier: number
  long_context_billing_applied?: boolean
  created_at: string
  duration_ms?: number | null
  first_token_ms?: number | null
}

export interface PlatformDashboardStats {
  platform: string
  total_requests: number
  total_tokens: number
  total_actual_cost: number
  today_requests: number
  today_tokens: number
  today_actual_cost: number
}

export interface DashboardStats {
  total_input_tokens: number
  total_output_tokens: number
  total_cache_creation_tokens: number
  total_cache_read_tokens: number
  today_input_tokens: number
  today_output_tokens: number
  today_cache_creation_tokens: number
  today_cache_read_tokens: number
  today_cost: number
  by_platform?: PlatformDashboardStats[]
  total_api_keys: number
  active_api_keys: number
  total_requests: number
  total_tokens: number
  total_cost: number
  total_actual_cost: number
  today_requests: number
  today_tokens: number
  today_actual_cost: number
  average_duration_ms: number
  rpm: number
  tpm: number
}

export interface PaymentOrder {
  id: number
  amount: number
  pay_amount: number
  currency?: string
  fee_rate: number
  bonus_amount?: number
  payment_type: string
  out_trade_no: string
  status: string
  order_type: 'balance' | 'subscription'
  created_at: string
  expires_at: string
  paid_at?: string
  completed_at?: string
  refund_amount: number
  refund_reason?: string
  refund_requested_at?: string
  refund_request_reason?: string
  plan_id?: number
  provider_instance_id?: string
  can_resume_payment?: boolean
  /** The authenticated order detail includes the original handoff while payable. */
  qr_code?: string
  pay_url?: string
}

export interface SubscriptionPlan {
  id: number
  group_id: number
  group_name?: string
  group_platform?: string
  rate_multiplier?: number
  peak_rate_enabled?: boolean
  peak_start?: string
  peak_end?: string
  peak_rate_multiplier?: number
  pricing_unit?: string
  daily_limit_usd?: number | null
  weekly_limit_usd?: number | null
  monthly_limit_usd?: number | null
  supported_model_scopes?: string[] | null
  name: string
  description: string
  price: number
  original_price?: number
  currency?: string
  validity_days: number
  validity_unit: string
  features: string[]
  for_sale: boolean
  sort_order: number
}

export interface RedeemHistoryItem {
  id: number
  code: string
  type: string
  value: number
  status: string
  used_at: string | null
  created_at: string
  notes?: string
  group_id?: number | null
  validity_days?: number
  group?: Pick<SubscriptionGroup, 'name' | 'platform' | 'subscription_type'> & { id: number }
}

export interface AffiliateDetail {
  user_id: number
  aff_code: string
  aff_count: number
  aff_quota: number
  aff_frozen_quota: number
  aff_history_quota: number
  effective_rebate_rate_percent: number
  invitees: Array<{ user_id: number; email: string; username: string; created_at?: string; total_rebate: number }>
}

export interface WithdrawalRecord {
  id: number
  amount: number
  payout_method: string
  payout_account: string
  payout_name: string
  user_note: string
  minimum_amount: number
  status: 'pending' | 'processing' | 'paid' | 'rejected'
  admin_note: string
  payment_reference: string
  processed_at?: string | null
  created_at: string
  updated_at: string
}

export interface ChannelGroup {
  id: number
  name: string
  platform: string
  pricing_unit?: string
  subscription_type: string
  rate_multiplier: number
  is_exclusive: boolean
  peak_rate_enabled?: boolean
  peak_start?: string
  peak_end?: string
  peak_rate_multiplier?: number
}

interface ChannelTokenPricing {
  input_price?: number | null
  output_price?: number | null
  cache_write_price?: number | null
  cache_write_1h_price?: number | null
  cache_write_12h_price?: number | null
  cache_read_price?: number | null
  per_request_price?: number | null
}

export interface ChannelPricingInterval extends ChannelTokenPricing {
  min_tokens: number
  max_tokens: number | null
  tier_label?: string
  input_multiplier?: number | null
  output_multiplier?: number | null
  cache_write_multiplier?: number | null
  cache_read_multiplier?: number | null
}

export interface ChannelModelPricing extends ChannelTokenPricing {
  billing_mode: string
  reasoning_effort_multipliers?: Record<string, number> | null
  image_input_price?: number | null
  image_output_price?: number | null
  intervals?: ChannelPricingInterval[] | null
}

export interface ChannelModel { name: string; platform: string; pricing?: ChannelModelPricing | null }
export interface ChannelPlatform { platform: string; groups: ChannelGroup[]; supported_models: ChannelModel[] }
export interface Channel { name: string; description: string; platforms: ChannelPlatform[] }

export interface MonitorTimelinePoint {
  status: string
  latency_ms: number | null
  ping_latency_ms: number | null
  checked_at: string
}

export interface MonitorQuotaSnapshot {
  success: boolean
  error?: string
  tiers?: Array<{ window: string; label?: string; used_percent: number; used?: number; limit?: number; reset_at?: string }>
  balance?: number | null
  balances?: Array<{ currency: string; balance: number }>
  currency?: string
  plan_level?: string
  balance_low?: boolean
  fetched_at?: string
}

export interface MonitorView {
  id: number
  name: string
  provider: string
  group_name: string
  primary_model: string
  primary_status: string
  primary_latency_ms: number | null
  primary_ping_latency_ms?: number | null
  availability_7d: number
  extra_models?: Array<{ model: string; status: string; latency_ms: number | null }>
  timeline?: MonitorTimelinePoint[]
  latest_quota?: MonitorQuotaSnapshot | null
}

export interface ApiError {
  status: number
  code?: string | number
  message: string
  reason?: string
  metadata?: Record<string, unknown>
  retry_after_seconds?: number
}
