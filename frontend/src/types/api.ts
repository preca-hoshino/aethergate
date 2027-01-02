export type ProtocolType = 'vless_reality' | 'hysteria2' | 'tuic' | 'anytls' | 'shadowsocks'

export interface AuthUser {
  id: string
  oidc_subject: string
  email: string | null
  avatar_url: string | null
  display_name: string
  role: 'admin' | 'user'
  panel_status: 'active' | 'disabled'
  proxy_enabled: boolean
  proxy_username: string
  proxy_uuid: string
  proxy_password: string
  sub_token: string
  csrf_token: string
  created_at: string
}

export interface AuthProvidersResponse {
  oidc_enabled: boolean
  provider_name: string
  login_url: string
}

export interface NodeSummary {
  id: string
  parent_node_id: string | null
  name: string
  host: string
  region: string
  location: string
  status: 'online' | 'offline' | 'degraded'
  tags: string[]
  config_revision: number
  user_revision: number
  cadence_mode: 'eco' | 'realtime'
  cpu_pct: number
  mem_pct: number
  active_connections: number
  active_users: number
  active_devices: number
  uptime_secs: number
  last_seen_at: string | null
  inbound_count: number
  month_uplink_bytes: number
  month_downlink_bytes: number
  price_per_gb: number
  fixed_fee_monthly: number
}

export interface NodeSessionRow {
  user_id: string
  display_name: string
  email: string | null
  avatar_url: string | null
  proxy_username: string
  client_ip: string
  connection_count: number
  first_seen_at: string
  last_seen_at: string
}

export interface BatchNodesResponse {
  affected_count: number
  notified_nodes: number
}

export interface TlsProfile {
  mode: string
  server_name: string
  cert_path: string
  key_path: string
  pqc_enabled?: boolean
  curve_preferences?: string[]
}

export interface NodeInboundSpec {
  id: string
  protocol: ProtocolType
  tag: string
  enabled: boolean
  listen: string
  listen_port: number
  port_hopping_range: string | null
  outbound_tag?: string | null
  protocol_config: Record<string, unknown>
  sort_order: number
}

export interface NodeDetail {
  id: string
  parent_node_id: string | null
  name: string
  host: string
  region: string
  location: string
  status: string
  hmac_secret: string
  tags: string[]
  config_revision: number
  user_revision: number
  tls_profile: TlsProfile
  outbounds: Array<Record<string, unknown>>
  dns_route: Record<string, unknown>
  inbounds: NodeInboundSpec[]
  price_per_gb: number
  fixed_fee_monthly: number
}

export interface NodeGroupMemberSummary {
  id: string
  parent_node_id: string | null
  name: string
  region: string
  location: string
  status: 'online' | 'offline' | 'degraded'
}

export interface NodeGroup {
  id: string
  name: string
  description: string
  member_count: number
  granted_user_count: number
  members: NodeGroupMemberSummary[]
  created_at: string
}

export interface UserSummary {
  id: string
  display_name: string
  email: string | null
  avatar_url: string | null
  role: 'admin' | 'user'
  account_type: 'user' | 'relay'
  panel_status: 'active' | 'disabled'
  proxy_enabled: boolean
  proxy_username: string
  granted_node_count: number
  active_devices: number
  active_connections: number
  max_devices: number | null
  max_connections: number | null
  month_uplink_bytes: number
  month_downlink_bytes: number
  created_at: string
}

export interface UserDetail {
  id: string
  display_name: string
  email: string | null
  avatar_url: string | null
  role: 'admin' | 'user'
  account_type: 'user' | 'relay'
  panel_status: 'active' | 'disabled'
  proxy_enabled: boolean
  proxy_username: string
  proxy_uuid: string
  sub_token: string
  max_devices: number | null
  max_connections: number | null
  node_ids: string[]
  group_ids: string[]
}

export interface UserSessionRow {
  node_id: string
  node_name: string
  node_region: string
  node_location: string
  client_ip: string
  connection_count: number
  first_seen_at: string
  last_seen_at: string
}

export interface BatchUsersResponse {
  affected_count: number
  notified_nodes: number
}

export interface AnalyticsOverview {
  stat_month: string
  total_uplink_bytes: number
  total_downlink_bytes: number
  online_nodes: number
  total_nodes: number
  active_proxy_users: number
  pending_approval_users: number
  live_connections: number
}

export interface UserMonthlyTraffic {
  user_id: string
  display_name: string
  email: string | null
  avatar_url: string | null
  proxy_username: string
  is_deleted: boolean
  uplink_bytes: number
  downlink_bytes: number
  peak_uplink_bps: number
  peak_downlink_bps: number
  fixed_fee: number
  total_cost: number
  currency: string
}

export interface AboutInfo {
  version: string
  commit: string
  commit_full: string
  license: string
  repository_url: string
  icon_url: string
  icon_svg_url: string
}

export interface PublicFooterInfo {
  copyright_owner: string
  footer_html: string
  commit: string
  commit_full: string
  repository_url: string
}

export interface NodeMonthlyTraffic {
  node_id: string
  node_name: string
  region: string
  location: string
  status: string
  uplink_bytes: number
  downlink_bytes: number
  peak_uplink_bps: number
  peak_downlink_bps: number
}

export interface UserNodeMatrixRow {
  user_id: string
  display_name: string
  proxy_username: string
  is_deleted: boolean
  node_id: string
  node_name: string
  uplink_bytes: number
  downlink_bytes: number
  peak_uplink_bps: number
  peak_downlink_bps: number
}

export interface ProtocolMonthlyRow {
  protocol: ProtocolType
  uplink_bytes: number
  downlink_bytes: number
}

export interface TimeSeriesBucket {
  bucket: string
  uplink_bytes: number
  downlink_bytes: number
}

export type DataBoardScope = 'admin' | 'self'

export interface DataBoardUser {
  user_id: string
  display_name: string
  email: string | null
  avatar_url: string | null
  proxy_username: string
  is_deleted: boolean
  total_uplink_bytes: number
  total_downlink_bytes: number
  peak_uplink_bps: number
  peak_downlink_bps: number
  fixed_fee: number
}

export interface DataBoardNode {
  node_id: string
  node_name: string
  region: string
  location: string
  status: string
  total_uplink_bytes: number
  total_downlink_bytes: number
  peak_uplink_bps: number
  peak_downlink_bps: number
  price_per_gb: number
  fixed_fee_monthly: number
}

export interface DataBoardPoint {
  bucket: string
  user_id: string
  node_id: string
  uplink_bytes: number
  downlink_bytes: number
  peak_uplink_bps: number
  peak_downlink_bps: number
  peak_total_bps: number
}

export interface DataBoardTimeSeries {
  scope: DataBoardScope
  stat_month: string
  start_at: string
  end_at: string
  proxy_enabled: boolean
  currency: string
  users: DataBoardUser[]
  nodes: DataBoardNode[]
  points: DataBoardPoint[]
}

export interface AuditLogRow {
  id: string
  actor_user_id: string | null
  actor_name: string | null
  action: string
  target_type: string
  target_id: string | null
  detail: Record<string, unknown>
  created_at: string
}

export interface PortalNodeUsage {
  node_id: string
  node_name: string
  region: string
  location: string
  status: string
  parent_node_id: string | null
  parent_node_name: string | null
  uplink_bytes: number
  downlink_bytes: number
  peak_uplink_bps: number
  peak_downlink_bps: number
  active_devices: number
  active_connections: number
  price_per_gb: number
  billing_machine_id: string
  
  amortized_fixed_fee: number
}

export interface PortalSummary {
  stat_month: string
  account_type: 'user' | 'relay'
  proxy_enabled: boolean
  proxy_username: string
  max_devices: number | null
  max_connections: number | null
  active_devices: number
  active_connections: number
  uplink_bytes: number
  downlink_bytes: number
  peak_uplink_bps: number
  peak_downlink_bps: number
  subscription_url: string
  currency: string
  traffic_cost: number
  fixed_fee: number
  total_cost: number
  machine_fees: PortalMachineFee[]
  node_usage: PortalNodeUsage[]
}

export interface PortalMachineFee {
  node_id: string
  node_name: string
  fixed_fee_monthly: number
  payer_count: number
  amortized_fee: number
}

export interface PortalSubscriptionLink {
  node_id: string
  node_name: string
  region: string
  location: string
  inbound_tag: string
  protocol: ProtocolType
  uri: string
}

export type MihomoBuiltinPolicy = 'PROXY' | 'DIRECT' | 'REJECT' | 'REJECT-DROP' | 'PASS'

export type MihomoPolicyKind = 'builtin' | 'node' | 'sub_rule'

export interface MihomoRule {
  id: number
  sort_order: number
  rule_type: string
  payload: string
  policy_kind: MihomoPolicyKind
  policy_builtin: string | null
  policy_node_id: string | null
  policy_sub_rule: string | null
  no_resolve: boolean
  src_modifier: boolean
  enabled: boolean
}

export interface MihomoRulesBundle {
  rules: MihomoRule[]
  rule_providers_yaml: string
  sub_rules_yaml: string
}

export interface MihomoRuleInput {
  id: number | null
  rule_type: string
  payload: string
  policy_kind: MihomoPolicyKind
  policy_builtin: string | null
  policy_node_id: string | null
  policy_sub_rule: string | null
  no_resolve: boolean
  src_modifier: boolean
  enabled: boolean
}

export interface ParseMihomoRulesResponse {
  rules: MihomoRuleInput[]
  warnings: Array<{
    line_number: number
    raw_line: string
    reason: string
  }>
}

export interface PreviewMihomoRulesResponse {
  user_id: string | null
  yaml: string
  entries: Array<{
    rule_id: number
    summary: string
    included: boolean
    reason: string | null
  }>
}

export type BillingStatementStatus = 'pending' | 'paid' | 'void' | 'refunded'

export interface BillingStatement {
  id: string
  stat_month: string
  currency: string
  traffic_cost: number
  fixed_fee: number
  total_cost: number
  paid_cost: number
  amount_due: number
  status: BillingStatementStatus
  due_at: string
  issued_at: string
  closed_at: string | null
  is_live: boolean
  overdue: boolean
  pending_payment: boolean
}

export interface BillingStatementItem {
  kind: 'traffic' | 'machine_fee' | 'logical_fee' | 'adjustment'
  node_id: string | null
  node_name: string
  quantity: number
  unit_price: number
  amount: number
}

export type BillingPaymentStatus = 'created' | 'pending' | 'succeeded' | 'failed' | 'expired' | 'refunded'

export interface BillingPayment {
  id: string
  out_trade_no: string
  provider: string
  amount: number
  currency: string
  status: BillingPaymentStatus
  checkout_url: string | null
  created_at: string
  paid_at: string | null
  expires_at: string
}

export interface BillingStatementDetail {
  statement: BillingStatement
  items: BillingStatementItem[]
  payments: BillingPayment[]
}

export interface BillingList {
  currency: string
  registration_month: string
  current_month: string
  outstanding_total: number
  paid_total: number
  statements: BillingStatement[]
}

export interface BillingPaymentMethod {
  id: string
  enabled: boolean
  configured: boolean
}

export interface BillingPaymentMethods {
  currency: string
  manual_enabled: boolean
  manual_instructions: string
  methods: BillingPaymentMethod[]
}

export interface BillingCheckoutResponse {
  payment: BillingPayment
  mode: 'manual' | 'redirect'
  checkout_url: string | null
  instructions: string | null
}

export interface AdminBillingStatement extends BillingStatement {
  user_id: string
  display_name: string
  email: string | null
  avatar_url: string | null
  proxy_username: string
}

export interface FastSpringSettings {
  enabled: boolean
  live: boolean
  checkout_path: string
  product_path: string
  api_username: string
  api_password_set: boolean
  webhook_secret_set: boolean
  api_base_url: string
  default_country: string
  default_locale: string
  configured: boolean
}

export interface BillingPaymentSettings {
  manual_enabled: boolean
  manual_instructions: string
  fastspring: FastSpringSettings
  webhook_url: string
}
