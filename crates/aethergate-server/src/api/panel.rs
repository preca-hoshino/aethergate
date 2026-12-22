//! Panel REST API (`/api/v1/*`) for admin management, multi-protocol node builder,
//! 3D monthly traffic analytics, audit logs, and user self-service portal.

use std::collections::{HashMap, HashSet};
use std::net::IpAddr;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use base64::Engine as _;
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

use aethergate_protocol::{
    InboundProtocolConfig, NodeInboundSpec, NodeSseEvent, OutboundSpec, ProtocolType,
    SS2022_METHODS, TlsProfile, TransportLayer, encode_scoped_kick_proxy_username, ss2022_key_len,
    validate_inbound_ports,
};

use crate::auth::{AdminUser, AuthenticatedUser};
use crate::crypto::{
    decrypt_secret, encrypt_secret, generate_node_hmac_secret, generate_random_token,
    generate_reality_keypair,
};
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::subscription::{
    RenderedSubscriptionLink, load_authorized_inbounds_for_user, render_inbound_uri,
};
use crate::telemetry::{month_utc_bounds, parse_stat_month};

/// Tri-state JSON field distinguishing omitted (`Unchanged`), `null` (`Clear`), and integer (`Set`).
#[derive(Debug, Default)]
pub enum TriStateLimit {
    /// Field was omitted from the request payload.
    #[default]
    Unchanged,
    /// Field was explicitly set to `null` (clear limit).
    Clear,
    /// Field was set to a positive integer limit.
    Set(i32),
}

/// Tri-state JSON field distinguishing omitted (`Unchanged`), `null` (`Clear`), and parent UUID (`Set`).
#[derive(Debug, Default)]
pub enum TriStateParent {
    /// Field was omitted from the request payload.
    #[default]
    Unchanged,
    /// Field was explicitly set to `null` (convert to physical host).
    Clear,
    /// Field was set to a parent physical node UUID.
    Set(Uuid),
}

/// Deserializes a tri-state JSON parent UUID field.
fn deserialize_tri_state_parent<'de, D>(deserializer: D) -> Result<TriStateParent, D::Error>
where
    D: Deserializer<'de>,
{
    match Option::<Uuid>::deserialize(deserializer)? {
        Some(v) => Ok(TriStateParent::Set(v)),
        None => Ok(TriStateParent::Clear),
    }
}

/// Trims a required string field for partial updates.
fn normalize_non_empty_field(raw: &str, field: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        Err(AppError::BadRequest(format!("{field} cannot be empty")))
    } else {
        Ok(trimmed.to_owned())
    }
}

/// Notifies affected physical hosts after a node configuration or parent topology update.
async fn notify_updated_node_hosts(
    state: &AppState,
    node_id: Uuid,
    old_parent: Option<Uuid>,
    parent_changed: bool,
) -> AppResult<()> {
    let mut notify_targets = HashSet::new();
    let current_physical = resolve_physical_node_id(state, node_id).await?;
    notify_targets.insert(current_physical);
    if parent_changed && let Some(prev_parent) = old_parent {
        notify_targets.insert(prev_parent);
    }
    for target_id in notify_targets {
        let cfg_rev: i64 = sqlx::query_scalar(
            r"
            UPDATE nodes
            SET config_revision = CASE WHEN id = $2 THEN config_revision ELSE config_revision + 1 END,
                updated_at = NOW()
            WHERE id = $1
            RETURNING config_revision
            ",
        )
        .bind(target_id)
        .bind(node_id)
        .fetch_one(&state.db)
        .await?;
        state.push_node_event(
            target_id,
            NodeSseEvent::ConfigChanged {
                config_revision: cfg_rev,
            },
        );
    }
    Ok(())
}

/// Validates and canonicalizes a custom `outbounds` JSON array against [`OutboundSpec`].
fn validate_outbounds_json(raw: Value) -> AppResult<Value> {
    let specs: Vec<OutboundSpec> = serde_json::from_value(raw)
        .map_err(|e| AppError::BadRequest(format!("invalid outbounds specification: {e}")))?;
    let mut seen_tags = HashSet::new();
    for spec in &specs {
        let tag = spec.tag().trim();
        if tag.is_empty() {
            return Err(AppError::BadRequest(
                "outbound tag cannot be empty".to_owned(),
            ));
        }
        if !seen_tags.insert(tag.to_owned()) {
            return Err(AppError::BadRequest(format!(
                "duplicate outbound tag '{tag}'"
            )));
        }
    }
    serde_json::to_value(&specs)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("outbounds serialization failed: {e}")))
}

/// Validates and uppercases an ISO 3166-1 alpha-2 country/region code.
fn normalize_region_code(raw: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.len() != 2 || !trimmed.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(AppError::BadRequest(
            "region must be a 2-letter ISO country/region code (e.g. JP, HK, US)".to_owned(),
        ));
    }
    Ok(trimmed.to_ascii_uppercase())
}

/// Validates that `parent_id` refers to an existing physical host and will not create cycles.
async fn validate_node_parent_assignment(
    state: &AppState,
    node_id: Uuid,
    parent_id: Option<Uuid>,
) -> AppResult<()> {
    let Some(pid) = parent_id else {
        return Ok(());
    };
    if pid == node_id {
        return Err(AppError::BadRequest(
            "a node cannot be its own parent".to_owned(),
        ));
    }
    let parent_of_parent: Option<Option<Uuid>> =
        sqlx::query_scalar("SELECT parent_node_id FROM nodes WHERE id = $1")
            .bind(pid)
            .fetch_optional(&state.db)
            .await?;
    let Some(grandparent) = parent_of_parent else {
        return Err(AppError::BadRequest("parent node not found".to_owned()));
    };
    if grandparent.is_some() {
        return Err(AppError::BadRequest(
            "parent node must be a physical host (nested logical nodes are not allowed)".to_owned(),
        ));
    }
    let has_children: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM nodes WHERE parent_node_id = $1)")
            .bind(node_id)
            .fetch_one(&state.db)
            .await?;
    if has_children {
        return Err(AppError::BadRequest(
            "cannot assign a parent to a physical host that already has logical child nodes"
                .to_owned(),
        ));
    }
    Ok(())
}

/// Deserializes a tri-state JSON integer limit field.
fn deserialize_tri_state_limit<'de, D>(deserializer: D) -> Result<TriStateLimit, D::Error>
where
    D: Deserializer<'de>,
{
    Option::<i32>::deserialize(deserializer)
        .map(|opt| opt.map_or(TriStateLimit::Clear, TriStateLimit::Set))
}

/// Validates an optional positive integer limit (`>= 1`).
fn validate_limit_opt(value: Option<i32>, field: &str) -> AppResult<()> {
    if let Some(v) = value
        && v < 1
    {
        return Err(AppError::BadRequest(format!("{field} must be >= 1")));
    }
    Ok(())
}

/// Common `?month=YYYY-MM` query parameter for monthly statistics endpoints.
#[derive(Debug, Deserialize)]
pub struct MonthQuery {
    /// Optional calendar month (`YYYY-MM`); defaults to current month in `[stats].timezone`.
    pub month: Option<String>,
}

/// Inserts an audit log entry.
async fn record_audit_log(
    state: &AppState,
    actor_user_id: Uuid,
    action: &str,
    target_type: &str,
    target_id: Option<&str>,
    detail: Value,
) -> AppResult<()> {
    sqlx::query(
        r"
        INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, detail)
        VALUES ($1, $2, $3, $4, $5, $6)
        ",
    )
    .bind(Uuid::new_v4())
    .bind(actor_user_id)
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(detail)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Resolves a logical or physical node ID to its underlying physical host node UUID.
async fn resolve_physical_node_id(state: &AppState, node_id: Uuid) -> AppResult<Uuid> {
    let target: Option<Uuid> =
        sqlx::query_scalar("SELECT COALESCE(parent_node_id, id) FROM nodes WHERE id = $1")
            .bind(node_id)
            .fetch_optional(&state.db)
            .await?;
    target.ok_or_else(|| AppError::NotFound("node not found".to_owned()))
}

/// Maps a list of logical or physical node IDs to distinct physical host node UUIDs.
async fn resolve_physical_node_ids(state: &AppState, node_ids: &[Uuid]) -> AppResult<Vec<Uuid>> {
    let mut visited = HashSet::new();
    let mut out = Vec::new();
    for &nid in node_ids {
        let target = resolve_physical_node_id(state, nid).await?;
        if visited.insert(target) {
            out.push(target);
        }
    }
    Ok(out)
}

/// Configured inbound belonging to a requested logical node or physical host's full subtree.
#[derive(Debug, sqlx::FromRow)]
struct KickInboundRow {
    /// Database node owning the inbound.
    node_id: Uuid,
    /// Parent physical Agent, if this is a logical child.
    parent_node_id: Option<Uuid>,
    /// Inbound identifier configured on sing-box.
    tag: String,
}

/// Groups enabled inbound tags by their physical Agent, preserving logical-node boundaries.
async fn load_kick_targets(
    state: &AppState,
    requested_node_ids: &[Uuid],
    include_physical_children: bool,
) -> AppResult<HashMap<Uuid, Vec<String>>> {
    if requested_node_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let rows = sqlx::query_as::<_, KickInboundRow>(
        r"
        SELECT n.id AS node_id, n.parent_node_id, ni.tag
        FROM nodes n
        JOIN node_inbounds ni ON ni.node_id = n.id AND ni.enabled = TRUE
        WHERE n.id = ANY($1)
           OR ($2 AND n.parent_node_id IN (
                SELECT id FROM nodes WHERE id = ANY($1) AND parent_node_id IS NULL
           ))
        ORDER BY COALESCE(n.parent_node_id, n.id), n.id, ni.tag
        ",
    )
    .bind(requested_node_ids)
    .bind(include_physical_children)
    .fetch_all(&state.db)
    .await?;

    let mut targets: HashMap<Uuid, Vec<String>> = HashMap::new();
    for row in rows {
        let physical_id = row.parent_node_id.unwrap_or(row.node_id);
        let tags = targets.entry(physical_id).or_default();
        if !tags.contains(&row.tag) {
            tags.push(row.tag);
        }
    }
    Ok(targets)
}

/// Resolves selected node IDs to the exact session rows covered by their kick scope.
async fn load_kick_session_node_ids(
    state: &AppState,
    requested_node_ids: &[Uuid],
    include_physical_children: bool,
) -> AppResult<Vec<Uuid>> {
    if requested_node_ids.is_empty() {
        return Ok(Vec::new());
    }
    Ok(sqlx::query_scalar(
        r"
        SELECT id FROM nodes
        WHERE id = ANY($1)
           OR ($2 AND parent_node_id IN (
                SELECT id FROM nodes WHERE id = ANY($1) AND parent_node_id IS NULL
           ))
        ORDER BY id
        ",
    )
    .bind(requested_node_ids)
    .bind(include_physical_children)
    .fetch_all(&state.db)
    .await?)
}

/// Dispatches user kicks only to the inbounds represented by the selected node scopes.
async fn dispatch_scoped_user_kick(
    state: &AppState,
    proxy_username: &str,
    requested_node_ids: &[Uuid],
    target_ips: &[String],
    include_physical_children: bool,
) -> AppResult<usize> {
    let targets = load_kick_targets(state, requested_node_ids, include_physical_children).await?;
    let mut dispatched = 0_usize;
    for (physical_id, inbound_tags) in targets {
        if inbound_tags.is_empty() {
            continue;
        }
        let command_id = Uuid::new_v4();
        let payload = json!({
            "proxy_username": proxy_username,
            "target_ips": target_ips,
            "target_inbounds": inbound_tags,
        });
        sqlx::query(
            "INSERT INTO node_commands (id, node_id, action, payload) VALUES ($1, $2, 'kick_user', $3)",
        )
        .bind(command_id)
        .bind(physical_id)
        .bind(payload)
        .execute(&state.db)
        .await?;

        state.push_node_event(
            physical_id,
            NodeSseEvent::CommandIssued {
                command_id,
                action: "kick_user".to_owned(),
                proxy_username: Some(encode_scoped_kick_proxy_username(proxy_username)),
                target_ips: target_ips.to_vec(),
                target_inbounds: Some(inbound_tags),
                max_connections: None,
            },
        );
        dispatched = dispatched.saturating_add(1);
    }
    Ok(dispatched)
}

/// Records an incremental user delta (`upsert` or `revoke`) on a set of nodes and pushes SSE.
async fn emit_user_deltas(
    state: &AppState,
    node_ids: &[Uuid],
    op: &str,
    user_id: Uuid,
    proxy_username: &str,
) -> AppResult<()> {
    let mut visited = HashSet::new();
    for &node_id in node_ids {
        let (target_id, is_logical): (Uuid, bool) = sqlx::query_as(
            "SELECT COALESCE(parent_node_id, id), (parent_node_id IS NOT NULL) FROM nodes WHERE id = $1",
        )
        .bind(node_id)
        .fetch_optional(&state.db)
        .await?
        .unwrap_or((node_id, false));

        if !visited.insert(target_id) {
            continue;
        }

        let rev: i64 = sqlx::query_scalar(
            "UPDATE nodes SET user_revision = user_revision + 1, updated_at = NOW() WHERE id = $1 RETURNING user_revision",
        )
        .bind(target_id)
        .fetch_one(&state.db)
        .await?;

        sqlx::query(
            r"
            INSERT INTO node_user_deltas (node_id, rev, op, user_id, proxy_username)
            VALUES ($1, $2, $3, $4, $5)
            ",
        )
        .bind(target_id)
        .bind(rev)
        .bind(op)
        .bind(user_id)
        .bind(proxy_username)
        .execute(&state.db)
        .await?;

        state.push_node_event(
            target_id,
            NodeSseEvent::UserDeltaAvailable { user_revision: rev },
        );
        if is_logical {
            let cfg_rev: i64 = sqlx::query_scalar(
                "UPDATE nodes SET config_revision = config_revision + 1 WHERE id = $1 RETURNING config_revision",
            )
            .bind(target_id)
            .fetch_one(&state.db)
            .await?;
            state.push_node_event(
                target_id,
                NodeSseEvent::ConfigChanged {
                    config_revision: cfg_rev,
                },
            );
        }
    }
    Ok(())
}

/// Resolves all distinct node IDs currently reachable by a user (direct + via node groups).
async fn list_user_granted_node_ids(state: &AppState, user_id: Uuid) -> AppResult<Vec<Uuid>> {
    let ids = sqlx::query_scalar::<_, Uuid>(
        r"
        SELECT DISTINCT node_id FROM (
            SELECT node_id FROM user_node_grants WHERE user_id = $1
            UNION
            SELECT ngm.node_id
            FROM user_node_group_grants ungg
            JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
            WHERE ungg.user_id = $1
        ) AS sub
        ",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;
    Ok(ids)
}

// ---------------------------------------------------------------------------
// Nodes & 4-Protocol Builder
// ---------------------------------------------------------------------------

/// Hardcoded billing currency code (ISO 4217).
const DEFAULT_BILLING_CURRENCY: &str = "CNY";

/// Decimal gigabyte divisor (1 GB = 1,000,000,000 bytes).
const BYTES_PER_GB: f64 = 1_000_000_000.0;

/// Validates a node's per-GB price (`>= 0` and finite).
fn validate_price_per_gb(price: f64) -> AppResult<f64> {
    if !price.is_finite() || price < 0.0 {
        return Err(AppError::BadRequest(
            "price_per_gb must be a non-negative finite number".to_owned(),
        ));
    }
    Ok(price)
}

/// Computes total traffic cost from combined uplink and downlink bytes.
#[must_use]
#[allow(clippy::cast_precision_loss)]
fn calc_traffic_cost(uplink_bytes: i64, downlink_bytes: i64, price_per_gb: f64) -> f64 {
    if !price_per_gb.is_finite() || price_per_gb <= 0.0 {
        return 0.0;
    }
    let total_bytes = uplink_bytes.max(0).saturating_add(downlink_bytes.max(0));
    (total_bytes as f64 / BYTES_PER_GB) * price_per_gb
}

/// Validates a physical machine's monthly fixed fee (`>= 0` and finite).
fn validate_fixed_fee_monthly(fee: f64) -> AppResult<f64> {
    if !fee.is_finite() || fee < 0.0 {
        return Err(AppError::BadRequest(
            "fixed_fee_monthly must be a non-negative finite number".to_owned(),
        ));
    }
    Ok(fee)
}

/// Splits a machine's monthly fee across its paying (traffic > 0) authorized users.
#[must_use]
#[allow(clippy::cast_precision_loss)]
fn calc_fixed_fee_share(fee_monthly: f64, payer_count: i64) -> f64 {
    if !fee_monthly.is_finite() || fee_monthly <= 0.0 || payer_count <= 0 {
        return 0.0;
    }
    fee_monthly / payer_count as f64
}

/// Per-machine fee share shown in the user portal.
#[derive(Debug, Clone, Serialize)]
pub struct PortalMachineFeeDto {
    /// Physical machine node UUID.
    pub node_id: Uuid,
    /// Physical machine display name.
    pub node_name: String,
    /// Full monthly fee configured on the machine.
    pub fixed_fee_monthly: f64,
    /// Number of active (traffic > 0) users authorized to the machine.
    pub payer_count: i64,
    /// This user's amortized share of the machine fee.
    pub amortized_fee: f64,
}

/// Summary node row returned by `GET /api/v1/nodes`.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct NodeSummaryDto {
    /// Node UUID.
    pub id: Uuid,
    /// Optional parent physical node UUID when this is a logical egress node.
    pub parent_node_id: Option<Uuid>,
    /// Node name.
    pub name: String,
    /// Public host/IP.
    pub host: String,
    /// ISO 3166-1 alpha-2 region code.
    pub region: String,
    /// Concrete location description.
    pub location: String,
    /// Status (`online`, `offline`, `degraded`).
    pub status: String,
    /// Tags array JSON.
    pub tags: Value,
    /// Config revision.
    pub config_revision: i64,
    /// User sync revision.
    pub user_revision: i64,
    /// Current reporting cadence.
    pub cadence_mode: String,
    /// CPU utilization percentage.
    pub cpu_pct: f32,
    /// Memory utilization percentage.
    pub mem_pct: f32,
    /// Active connections.
    pub active_connections: i32,
    /// Active users.
    pub active_users: i32,
    /// Active distinct client devices (unique IPs) on this node.
    pub active_devices: i64,
    /// Uptime in seconds.
    pub uptime_secs: i64,
    /// Last heartbeat timestamp.
    pub last_seen_at: Option<DateTime<Utc>>,
    /// Number of enabled inbounds.
    pub inbound_count: i64,
    /// Current month uplink bytes.
    pub month_uplink_bytes: i64,
    /// Current month downlink bytes.
    pub month_downlink_bytes: i64,
    /// Per-GB price in billing currency.
    pub price_per_gb: f64,
    /// Fixed monthly fee in billing currency (physical machines only).
    pub fixed_fee_monthly: f64,
}

/// `GET /api/v1/nodes`
pub async fn list_nodes(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<MonthQuery>,
) -> AppResult<Json<Vec<NodeSummaryDto>>> {
    let stat_month = parse_stat_month(query.month.as_deref(), state.stats_tz)?;
    let rows = sqlx::query_as::<_, NodeSummaryDto>(
        r"
        SELECT
            n.id, n.parent_node_id, n.name, n.host, n.region, n.location, n.status, n.tags,
            n.config_revision, n.user_revision, n.cadence_mode,
            n.cpu_pct, n.mem_pct, n.active_connections, n.active_users,
            COALESCE(sess.active_devices, 0)::bigint AS active_devices,
            n.uptime_secs, n.last_seen_at,
            COALESCE(ic.cnt, 0) AS inbound_count,
            COALESCE(mt.uplink_bytes, 0) AS month_uplink_bytes,
            COALESCE(mt.downlink_bytes, 0) AS month_downlink_bytes,
            n.price_per_gb,
            n.fixed_fee_monthly
        FROM nodes n
        LEFT JOIN (
            SELECT node_id, COUNT(*)::bigint AS cnt
            FROM node_inbounds
            WHERE enabled = TRUE
            GROUP BY node_id
        ) ic ON ic.node_id = n.id
        LEFT JOIN (
            SELECT
                s.node_id,
                COUNT(DISTINCT NULLIF(s.client_ip, ''))::bigint AS active_devices
            FROM user_node_sessions s
            JOIN nodes n2 ON n2.id = s.node_id
            JOIN users u ON u.id = s.user_id
            WHERE n2.status = 'online'
              AND u.deleted_at IS NULL
              AND u.account_type = 'user'
              AND s.connection_count > 0
              AND s.last_seen_at >= NOW() - INTERVAL '90 seconds'
            GROUP BY s.node_id
        ) sess ON sess.node_id = n.id
        LEFT JOIN node_monthly_traffic mt
            ON mt.node_id = n.id AND mt.stat_month = $1
        ORDER BY n.name ASC
        ",
    )
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows))
}

/// Request payload for `POST /api/v1/nodes`.
#[derive(Debug, Deserialize)]
pub struct CreateNodeRequest {
    /// Display name.
    pub name: String,
    /// Public IP or domain.
    pub host: String,
    /// ISO 3166-1 alpha-2 region code.
    #[serde(default = "default_region")]
    pub region: String,
    /// Concrete location description.
    #[serde(default)]
    pub location: String,
    /// Optional metadata tags.
    #[serde(default)]
    pub tags: Vec<String>,
    /// Shared TLS profile (auto-initialized if omitted).
    pub tls_profile: Option<TlsProfile>,
    /// Optional parent physical node UUID for logical egress nodes.
    pub parent_node_id: Option<Uuid>,
    /// Optional custom outbounds JSON array.
    pub outbounds: Option<Value>,
    /// Optional custom DNS/route JSON object.
    pub dns_route: Option<Value>,
    /// Optional per-GB price in billing currency (defaults to `0.0`).
    pub price_per_gb: Option<f64>,
    /// Optional fixed monthly fee in billing currency (defaults to `0.0`).
    pub fixed_fee_monthly: Option<f64>,
}

/// Default ISO region code when unspecified.
fn default_region() -> String {
    "XX".to_owned()
}

/// Response returned on node creation or secret rotation.
#[derive(Debug, Serialize)]
pub struct NodeBootstrapResponse {
    /// Node UUID.
    pub node_id: Uuid,
    /// Node name.
    pub name: String,
    /// Plaintext HMAC secret for `config.agent.toml`.
    pub hmac_secret: String,
}

/// `POST /api/v1/nodes`
pub async fn create_node(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<CreateNodeRequest>,
) -> AppResult<(StatusCode, Json<NodeBootstrapResponse>)> {
    let trimmed_name = req.name.trim();
    let trimmed_host = req.host.trim();
    if trimmed_name.is_empty() || trimmed_host.is_empty() {
        return Err(AppError::BadRequest(
            "name and host are required".to_owned(),
        ));
    }
    let normalized_region = normalize_region_code(&req.region)?;
    let trimmed_location = req.location.trim();
    let price_per_gb = req
        .price_per_gb
        .map(validate_price_per_gb)
        .transpose()?
        .unwrap_or(0.0);
    let fixed_fee_monthly = req
        .fixed_fee_monthly
        .map(validate_fixed_fee_monthly)
        .transpose()?
        .unwrap_or(0.0);
    let node_id = Uuid::new_v4();
    validate_node_parent_assignment(&state, node_id, req.parent_node_id).await?;

    let hmac_secret = generate_node_hmac_secret();
    let encrypted = encrypt_secret(&state.master_key, hmac_secret.as_bytes())
        .map_err(|e| AppError::Internal(anyhow::anyhow!("secret encryption failed: {e}")))?;

    let tls = req.tls_profile.unwrap_or_else(|| TlsProfile {
        server_name: trimmed_host.to_owned(),
        ..TlsProfile::default()
    });
    let tls_json = serde_json::to_value(&tls)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("tls serialization failed: {e}")))?;
    let tags_json = serde_json::to_value(&req.tags)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("tags serialization failed: {e}")))?;

    let outbounds_json = match req.outbounds {
        Some(raw) => validate_outbounds_json(raw)?,
        None => json!([]),
    };
    let dns_route_json = req.dns_route.unwrap_or_else(|| json!({}));

    sqlx::query(
        r"
        INSERT INTO nodes (
            id, parent_node_id, name, host, region, location, tags,
            hmac_secret_enc, tls_profile, outbounds, dns_route, price_per_gb, fixed_fee_monthly
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        ",
    )
    .bind(node_id)
    .bind(req.parent_node_id)
    .bind(trimmed_name)
    .bind(trimmed_host)
    .bind(&normalized_region)
    .bind(trimmed_location)
    .bind(tags_json)
    .bind(encrypted)
    .bind(tls_json)
    .bind(outbounds_json)
    .bind(dns_route_json)
    .bind(price_per_gb)
    .bind(fixed_fee_monthly)
    .execute(&state.db)
    .await?;

    record_audit_log(
        &state,
        admin.id,
        "node.create",
        "node",
        Some(&node_id.to_string()),
        json!({
            "name": trimmed_name,
            "host": trimmed_host,
            "region": normalized_region,
            "location": trimmed_location,
        }),
    )
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(NodeBootstrapResponse {
            node_id,
            name: trimmed_name.to_owned(),
            hmac_secret,
        }),
    ))
}

/// Detailed node row returned by `GET /api/v1/nodes/{id}`.
#[derive(Debug, Serialize)]
pub struct NodeDetailDto {
    /// Node UUID.
    pub id: Uuid,
    /// Optional parent physical node UUID.
    pub parent_node_id: Option<Uuid>,
    /// Display name.
    pub name: String,
    /// Public host.
    pub host: String,
    /// ISO 3166-1 alpha-2 region code.
    pub region: String,
    /// Concrete location description.
    pub location: String,
    /// Node status.
    pub status: String,
    /// Plaintext HMAC secret for `config.agent.toml`.
    pub hmac_secret: String,
    /// Tags list.
    pub tags: Vec<String>,
    /// Config revision.
    pub config_revision: i64,
    /// User sync revision.
    pub user_revision: i64,
    /// Shared TLS profile.
    pub tls_profile: TlsProfile,
    /// Custom outbounds JSON array.
    pub outbounds: Value,
    /// Custom DNS/route JSON object.
    pub dns_route: Value,
    /// Configured 4-protocol inbounds.
    pub inbounds: Vec<NodeInboundSpec>,
    /// Per-GB price in billing currency.
    pub price_per_gb: f64,
    /// Fixed monthly fee in billing currency (physical machines only).
    pub fixed_fee_monthly: f64,
}

/// Internal DB row for `GET /api/v1/nodes/{id}`.
#[derive(Debug, sqlx::FromRow)]
struct NodeRecordRow {
    /// Node UUID.
    id: Uuid,
    /// Optional parent physical node UUID.
    parent_node_id: Option<Uuid>,
    /// Display name.
    name: String,
    /// Public host.
    host: String,
    /// Region code.
    region: String,
    /// Location description.
    location: String,
    /// Status.
    status: String,
    /// Encrypted HMAC secret.
    hmac_secret_enc: Vec<u8>,
    /// Tags JSON.
    tags: Value,
    /// Config rev.
    config_revision: i64,
    /// User rev.
    user_revision: i64,
    /// Shared TLS JSON.
    tls_profile: Value,
    /// Custom outbounds JSON.
    outbounds: Value,
    /// Custom DNS/route JSON.
    dns_route: Value,
    /// Per-GB price in billing currency.
    price_per_gb: f64,
    /// Fixed monthly fee in billing currency.
    fixed_fee_monthly: f64,
}

/// Stored inbound row.
#[derive(Debug, sqlx::FromRow)]
struct InboundRecordRow {
    /// Inbound UUID.
    id: Uuid,
    /// Tag.
    tag: String,
    /// Listen address.
    listen: String,
    /// Listen port.
    listen_port: i32,
    /// Optional port range.
    port_range: Option<String>,
    /// Optional outbound tag.
    outbound_tag: Option<String>,
    /// Protocol config JSON.
    protocol_config: Value,
    /// Enabled flag.
    enabled: bool,
}

/// `GET /api/v1/nodes/{id}`
pub async fn get_node_detail(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Path(node_id): Path<Uuid>,
) -> AppResult<Json<NodeDetailDto>> {
    let node = sqlx::query_as::<_, NodeRecordRow>(
        r"
        SELECT id, parent_node_id, name, host, region, location, status, hmac_secret_enc, tags, config_revision, user_revision, tls_profile, outbounds, dns_route, price_per_gb, fixed_fee_monthly
        FROM nodes WHERE id = $1
        ",
    )
    .bind(node_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("node not found".to_owned()))?;

    let db_inbounds = sqlx::query_as::<_, InboundRecordRow>(
        r"
        SELECT id, tag, listen, listen_port, port_range, outbound_tag, protocol_config, enabled
        FROM node_inbounds
        WHERE node_id = $1
        ORDER BY sort_order ASC, listen_port ASC
        ",
    )
    .bind(node_id)
    .fetch_all(&state.db)
    .await?;

    let mut inbounds = Vec::with_capacity(db_inbounds.len());
    for (idx, r) in db_inbounds.into_iter().enumerate() {
        let protocol_config: aethergate_protocol::InboundProtocolConfig =
            serde_json::from_value(r.protocol_config)
                .map_err(|e| AppError::Internal(anyhow::anyhow!("invalid inbound JSON: {e}")))?;
        inbounds.push(NodeInboundSpec {
            id: r.id,
            protocol: protocol_config.protocol_type(),
            tag: r.tag,
            enabled: r.enabled,
            listen: r.listen,
            listen_port: u16::try_from(r.listen_port).unwrap_or(443),
            port_hopping_range: r.port_range,
            protocol_config,
            sort_order: i16::try_from(idx).unwrap_or(0),
            outbound_tag: r.outbound_tag,
            allowed_usernames: None,
        });
    }

    let tls_profile: TlsProfile = serde_json::from_value(node.tls_profile)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("invalid tls_profile JSON: {e}")))?;
    let tags: Vec<String> = serde_json::from_value(node.tags).unwrap_or_default();
    let secret_bytes = decrypt_secret(&state.master_key, &node.hmac_secret_enc)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("failed to decrypt node secret: {e}")))?;
    let hmac_secret = String::from_utf8(secret_bytes)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("invalid node secret utf8: {e}")))?;

    Ok(Json(NodeDetailDto {
        id: node.id,
        parent_node_id: node.parent_node_id,
        name: node.name,
        host: node.host,
        region: node.region,
        location: node.location,
        status: node.status,
        hmac_secret,
        tags,
        config_revision: node.config_revision,
        user_revision: node.user_revision,
        tls_profile,
        outbounds: node.outbounds,
        dns_route: node.dns_route,
        inbounds,
        price_per_gb: node.price_per_gb,
        fixed_fee_monthly: node.fixed_fee_monthly,
    }))
}

/// Request payload for `PATCH /api/v1/nodes/{id}`.
#[derive(Debug, Deserialize)]
pub struct UpdateNodeRequest {
    /// Updated name.
    pub name: Option<String>,
    /// Updated host.
    pub host: Option<String>,
    /// Updated ISO 3166-1 alpha-2 region code.
    pub region: Option<String>,
    /// Updated concrete location description.
    pub location: Option<String>,
    /// Updated parent physical node UUID (`null` converts to physical node).
    #[serde(default, deserialize_with = "deserialize_tri_state_parent")]
    pub parent_node_id: TriStateParent,
    /// Updated tags.
    pub tags: Option<Vec<String>>,
    /// Updated custom outbounds JSON array.
    pub outbounds: Option<Value>,
    /// Updated custom DNS/route JSON object.
    pub dns_route: Option<Value>,
    /// Updated per-GB price in billing currency.
    pub price_per_gb: Option<f64>,
    /// Updated fixed monthly fee in billing currency.
    pub fixed_fee_monthly: Option<f64>,
}

/// `PATCH /api/v1/nodes/{id}`
pub async fn update_node(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(node_id): Path<Uuid>,
    Json(req): Json<UpdateNodeRequest>,
) -> AppResult<StatusCode> {
    let old_parent: Option<Uuid> =
        sqlx::query_scalar("SELECT parent_node_id FROM nodes WHERE id = $1")
            .bind(node_id)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::NotFound("node not found".to_owned()))?;

    let normalized_name = req
        .name
        .as_deref()
        .map(|raw| normalize_non_empty_field(raw, "name"))
        .transpose()?;
    let normalized_host = req
        .host
        .as_deref()
        .map(|raw| normalize_non_empty_field(raw, "host"))
        .transpose()?;
    let normalized_region = req
        .region
        .as_deref()
        .map(normalize_region_code)
        .transpose()?;
    let normalized_location = req.location.map(|raw| raw.trim().to_owned());
    let validated_price = req.price_per_gb.map(validate_price_per_gb).transpose()?;
    let validated_fixed_fee = req
        .fixed_fee_monthly
        .map(validate_fixed_fee_monthly)
        .transpose()?;

    let (update_parent, next_parent) = match req.parent_node_id {
        TriStateParent::Unchanged => (false, old_parent),
        TriStateParent::Clear => (true, None),
        TriStateParent::Set(pid) => {
            validate_node_parent_assignment(&state, node_id, Some(pid)).await?;
            (true, Some(pid))
        }
    };
    let parent_changed = update_parent && next_parent != old_parent;

    let tags_json = req
        .tags
        .map(serde_json::to_value)
        .transpose()
        .map_err(|e| AppError::BadRequest(format!("invalid tags: {e}")))?;
    let outbounds_json = req.outbounds.map(validate_outbounds_json).transpose()?;
    let bump_cfg = outbounds_json.is_some() || req.dns_route.is_some() || parent_changed;

    sqlx::query(
        r"
        UPDATE nodes
        SET name = COALESCE($2, name),
            host = COALESCE($3, host),
            region = COALESCE($4, region),
            location = COALESCE($5, location),
            parent_node_id = CASE WHEN $6 THEN $7 ELSE parent_node_id END,
            tags = COALESCE($8, tags),
            outbounds = COALESCE($9, outbounds),
            dns_route = COALESCE($10, dns_route),
            config_revision = CASE WHEN $11 THEN config_revision + 1 ELSE config_revision END,
            price_per_gb = COALESCE($12, price_per_gb),
            fixed_fee_monthly = COALESCE($13, fixed_fee_monthly),
            updated_at = NOW()
        WHERE id = $1
        ",
    )
    .bind(node_id)
    .bind(normalized_name)
    .bind(normalized_host)
    .bind(normalized_region)
    .bind(normalized_location)
    .bind(update_parent)
    .bind(next_parent)
    .bind(tags_json)
    .bind(outbounds_json)
    .bind(req.dns_route)
    .bind(bump_cfg)
    .bind(validated_price)
    .bind(validated_fixed_fee)
    .execute(&state.db)
    .await?;

    if bump_cfg {
        notify_updated_node_hosts(&state, node_id, old_parent, parent_changed).await?;
    }

    record_audit_log(
        &state,
        admin.id,
        "node.update",
        "node",
        Some(&node_id.to_string()),
        json!({ "bump_cfg": bump_cfg, "parent_changed": parent_changed }),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Active client session row on a node returned by `GET /api/v1/nodes/{id}/sessions`.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct NodeSessionDto {
    /// User UUID.
    pub user_id: Uuid,
    /// User display name.
    pub display_name: String,
    /// Optional OIDC email address.
    pub email: Option<String>,
    /// Optional OIDC avatar URL.
    pub avatar_url: Option<String>,
    /// Immutable proxy username.
    pub proxy_username: String,
    /// Normalized client source IP.
    pub client_ip: String,
    /// Active connection count.
    pub connection_count: i32,
    /// First observed timestamp.
    pub first_seen_at: DateTime<Utc>,
    /// Most recent heartbeat timestamp.
    pub last_seen_at: DateTime<Utc>,
}

/// `GET /api/v1/nodes/{id}/sessions` - lists active user devices & connections on a node.
pub async fn list_node_sessions(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Path(node_id): Path<Uuid>,
) -> AppResult<Json<Vec<NodeSessionDto>>> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM nodes WHERE id = $1)")
        .bind(node_id)
        .fetch_one(&state.db)
        .await?;
    if !exists {
        return Err(AppError::NotFound("node not found".to_owned()));
    }

    let rows = sqlx::query_as::<_, NodeSessionDto>(
        r"
        SELECT
            s.user_id,
            u.display_name,
            u.email,
            u.avatar_url,
            u.proxy_username,
            s.client_ip,
            s.connection_count,
            s.first_seen_at,
            s.last_seen_at
        FROM user_node_sessions s
        JOIN users u ON u.id = s.user_id
        JOIN nodes n ON n.id = s.node_id
        WHERE s.node_id = $1
          AND n.status = 'online'
          AND u.deleted_at IS NULL
          AND u.account_type = 'user'
          AND s.connection_count > 0
          AND s.last_seen_at >= NOW() - INTERVAL '90 seconds'
        ORDER BY s.connection_count DESC, s.last_seen_at DESC, s.client_ip ASC
        ",
    )
    .bind(node_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows))
}

/// Request payload for `POST /api/v1/nodes/batch`.
#[derive(Debug, Deserialize)]
pub struct BatchNodesRequest {
    /// Target node UUIDs.
    pub node_ids: Vec<Uuid>,
    /// Batch action (`reload` or `delete`).
    pub action: String,
}

/// Response summary for `POST /api/v1/nodes/batch`.
#[derive(Debug, Serialize)]
pub struct BatchNodesResponse {
    /// Number of nodes affected.
    pub affected_count: usize,
    /// Number of physical nodes notified via SSE.
    pub notified_nodes: usize,
}

/// `POST /api/v1/nodes/batch` - performs batch reload or delete across selected nodes.
pub async fn batch_nodes_action(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<BatchNodesRequest>,
) -> AppResult<Json<BatchNodesResponse>> {
    let mut seen = HashSet::new();
    let node_ids: Vec<Uuid> = req
        .node_ids
        .into_iter()
        .filter(|id| seen.insert(*id))
        .collect();
    if node_ids.is_empty() {
        return Err(AppError::BadRequest("node_ids cannot be empty".to_owned()));
    }

    let resp = match req.action.as_str() {
        "reload" => batch_reload_nodes(&state, admin.id, &node_ids).await?,
        "delete" => batch_delete_nodes(&state, admin.id, &node_ids).await?,
        _ => {
            return Err(AppError::BadRequest(
                "action must be 'reload' or 'delete'".to_owned(),
            ));
        }
    };

    Ok(Json(resp))
}

/// Dispatches deduplicated `reload_singbox` commands to physical hosts covering `node_ids`.
async fn batch_reload_nodes(
    state: &AppState,
    admin_id: Uuid,
    node_ids: &[Uuid],
) -> AppResult<BatchNodesResponse> {
    let existing_count: i64 =
        sqlx::query_scalar("SELECT COUNT(*)::bigint FROM nodes WHERE id = ANY($1)")
            .bind(node_ids)
            .fetch_one(&state.db)
            .await?;
    let physical_ids = resolve_physical_node_ids(state, node_ids).await?;
    let payload = json!({});

    for &target_id in &physical_ids {
        let command_id = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO node_commands (id, node_id, action, payload) VALUES ($1, $2, 'reload_singbox', $3)",
        )
        .bind(command_id)
        .bind(target_id)
        .bind(&payload)
        .execute(&state.db)
        .await?;

        state.push_node_event(
            target_id,
            NodeSseEvent::CommandIssued {
                command_id,
                action: "reload_singbox".to_owned(),
                proxy_username: None,
                target_ips: Vec::new(),
                target_inbounds: None,
                max_connections: None,
            },
        );
    }

    let affected_count = usize::try_from(existing_count).unwrap_or(0);
    let notified_nodes = physical_ids.len();
    record_audit_log(
        state,
        admin_id,
        "node.batch.reload",
        "node",
        None,
        json!({
            "node_ids": node_ids,
            "affected_count": affected_count,
            "notified_nodes": notified_nodes,
        }),
    )
    .await?;

    Ok(BatchNodesResponse {
        affected_count,
        notified_nodes,
    })
}

/// Deletes selected nodes and notifies any surviving physical parent nodes whose children were removed.
async fn batch_delete_nodes(
    state: &AppState,
    admin_id: Uuid,
    node_ids: &[Uuid],
) -> AppResult<BatchNodesResponse> {
    let parent_rows: Vec<Uuid> = sqlx::query_scalar(
        "SELECT DISTINCT parent_node_id FROM nodes WHERE id = ANY($1) AND parent_node_id IS NOT NULL",
    )
    .bind(node_ids)
    .fetch_all(&state.db)
    .await?;
    let deleted_set: HashSet<Uuid> = node_ids.iter().copied().collect();
    let surviving_parents: Vec<Uuid> = parent_rows
        .into_iter()
        .filter(|pid| !deleted_set.contains(pid))
        .collect();

    let res = sqlx::query("DELETE FROM nodes WHERE id = ANY($1)")
        .bind(node_ids)
        .execute(&state.db)
        .await?;
    let affected_count = usize::try_from(res.rows_affected()).unwrap_or(0);

    let mut notified_nodes = 0usize;
    for pid in surviving_parents {
        if let Some(cfg_rev) = sqlx::query_scalar::<_, i64>(
            "UPDATE nodes SET config_revision = config_revision + 1, updated_at = NOW() WHERE id = $1 RETURNING config_revision",
        )
        .bind(pid)
        .fetch_optional(&state.db)
        .await?
        {
            state.push_node_event(
                pid,
                NodeSseEvent::ConfigChanged {
                    config_revision: cfg_rev,
                },
            );
            notified_nodes += 1;
        }
    }

    record_audit_log(
        state,
        admin_id,
        "node.batch.delete",
        "node",
        None,
        json!({
            "node_ids": node_ids,
            "affected_count": affected_count,
            "notified_nodes": notified_nodes,
        }),
    )
    .await?;

    Ok(BatchNodesResponse {
        affected_count,
        notified_nodes,
    })
}

/// `DELETE /api/v1/nodes/{id}`
pub async fn delete_node(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(node_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let res = sqlx::query("DELETE FROM nodes WHERE id = $1")
        .bind(node_id)
        .execute(&state.db)
        .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("node not found".to_owned()));
    }

    record_audit_log(
        &state,
        admin.id,
        "node.delete",
        "node",
        Some(&node_id.to_string()),
        json!({}),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Request payload for `PUT /api/v1/nodes/{id}/inbounds`.
#[derive(Debug, Deserialize)]
pub struct ReplaceInboundsRequest {
    /// Complete list of 4-protocol inbound specifications for this node.
    pub inbounds: Vec<NodeInboundSpec>,
}

/// Converts a stored database inbound row into a protocol [`NodeInboundSpec`].
fn inbound_record_to_spec(idx: usize, row: InboundRecordRow) -> AppResult<NodeInboundSpec> {
    let protocol_config: aethergate_protocol::InboundProtocolConfig =
        serde_json::from_value(row.protocol_config)
            .map_err(|e| AppError::Internal(anyhow::anyhow!("invalid inbound JSON: {e}")))?;
    Ok(NodeInboundSpec {
        id: row.id,
        protocol: protocol_config.protocol_type(),
        tag: row.tag,
        enabled: row.enabled,
        listen: row.listen,
        listen_port: u16::try_from(row.listen_port).unwrap_or(443),
        port_hopping_range: row.port_range,
        protocol_config,
        sort_order: i16::try_from(idx).unwrap_or(0),
        outbound_tag: row.outbound_tag,
        allowed_usernames: None,
    })
}

/// Loads all sibling inbounds on the same physical host (excluding `node_id`) for port validation.
async fn load_sibling_inbounds(
    state: &AppState,
    node_id: Uuid,
    physical_node_id: Uuid,
) -> AppResult<Vec<NodeInboundSpec>> {
    let sibling_rows = sqlx::query_as::<_, InboundRecordRow>(
        r"
        SELECT ni.id, ni.tag, ni.listen, ni.listen_port, ni.port_range, ni.outbound_tag, ni.protocol_config, ni.enabled
        FROM node_inbounds ni
        JOIN nodes n ON n.id = ni.node_id
        WHERE ni.node_id != $1
          AND (n.id = $2 OR n.parent_node_id = $2)
        ORDER BY ni.sort_order ASC, ni.listen_port ASC
        ",
    )
    .bind(node_id)
    .bind(physical_node_id)
    .fetch_all(&state.db)
    .await?;

    let mut out = Vec::with_capacity(sibling_rows.len());
    for (idx, row) in sibling_rows.into_iter().enumerate() {
        out.push(inbound_record_to_spec(idx, row)?);
    }
    Ok(out)
}

/// `PUT /api/v1/nodes/{id}/inbounds` - validates TCP/UDP port non-overlap and pushes SSE config update.
pub async fn replace_node_inbounds(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(node_id): Path<Uuid>,
    Json(req): Json<ReplaceInboundsRequest>,
) -> AppResult<Json<Value>> {
    let physical_node_id = resolve_physical_node_id(&state, node_id).await?;
    let mut host_inbounds = load_sibling_inbounds(&state, node_id, physical_node_id).await?;
    host_inbounds.extend(req.inbounds.iter().cloned());
    validate_inbound_ports(&host_inbounds).map_err(|e| AppError::Conflict(e.to_string()))?;

    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM node_inbounds WHERE node_id = $1")
        .bind(node_id)
        .execute(&mut *tx)
        .await?;

    for (idx, inbound) in req.inbounds.iter().enumerate() {
        if let InboundProtocolConfig::Shadowsocks { method, server_psk } = &inbound.protocol_config
        {
            if !SS2022_METHODS.contains(&method.as_str()) {
                return Err(AppError::BadRequest(format!(
                    "unsupported Shadowsocks 2022 method '{method}'"
                )));
            }
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(server_psk.trim())
                .map_err(|_| {
                    AppError::BadRequest(
                        "Shadowsocks 2022 server PSK must be valid base64".to_owned(),
                    )
                })?;
            if decoded.len() != ss2022_key_len(method) {
                return Err(AppError::BadRequest(format!(
                    "Shadowsocks 2022 server PSK must decode to {} bytes for {method}",
                    ss2022_key_len(method)
                )));
            }
        }
        let proto = inbound.protocol_config.protocol_type();
        let proto_str = match proto {
            ProtocolType::VlessReality => "vless_reality",
            ProtocolType::Hysteria2 => "hysteria2",
            ProtocolType::Tuic => "tuic",
            ProtocolType::Anytls => "anytls",
            ProtocolType::Shadowsocks => "shadowsocks",
        };
        let transport_str = match proto.transport_layer() {
            TransportLayer::Tcp => "tcp",
            TransportLayer::Udp => "udp",
        };
        let cfg_json = serde_json::to_value(&inbound.protocol_config)
            .map_err(|e| AppError::BadRequest(format!("invalid protocol config: {e}")))?;

        sqlx::query(
            r"
            INSERT INTO node_inbounds (
                id, node_id, tag, protocol, transport, listen, listen_port,
                port_range, outbound_tag, protocol_config, enabled, sort_order
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            ",
        )
        .bind(Uuid::new_v4())
        .bind(node_id)
        .bind(&inbound.tag)
        .bind(proto_str)
        .bind(transport_str)
        .bind(&inbound.listen)
        .bind(i32::from(inbound.listen_port))
        .bind(&inbound.port_hopping_range)
        .bind(&inbound.outbound_tag)
        .bind(cfg_json)
        .bind(inbound.enabled)
        .bind(i32::try_from(idx).unwrap_or(0))
        .execute(&mut *tx)
        .await?;
    }

    let physical_node_id: Uuid =
        sqlx::query_scalar("SELECT COALESCE(parent_node_id, id) FROM nodes WHERE id = $1")
            .bind(node_id)
            .fetch_one(&mut *tx)
            .await?;

    let config_revision: i64 = sqlx::query_scalar(
        "UPDATE nodes SET config_revision = config_revision + 1, updated_at = NOW() WHERE id = $1 RETURNING config_revision",
    )
    .bind(physical_node_id)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;

    state.push_node_event(
        physical_node_id,
        NodeSseEvent::ConfigChanged { config_revision },
    );
    record_audit_log(
        &state,
        admin.id,
        "node.inbounds.replace",
        "node",
        Some(&node_id.to_string()),
        json!({ "config_revision": config_revision, "count": req.inbounds.len() }),
    )
    .await?;

    Ok(Json(json!({ "config_revision": config_revision })))
}

/// `PUT /api/v1/nodes/{id}/tls-profile`
pub async fn update_node_tls_profile(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(node_id): Path<Uuid>,
    Json(tls): Json<TlsProfile>,
) -> AppResult<Json<Value>> {
    let tls_json = serde_json::to_value(&tls)
        .map_err(|e| AppError::BadRequest(format!("invalid TLS profile: {e}")))?;
    let target_id = resolve_physical_node_id(&state, node_id).await?;

    let config_revision: i64 = sqlx::query_scalar(
        r"
        UPDATE nodes
        SET tls_profile = $2, config_revision = config_revision + 1, updated_at = NOW()
        WHERE id = $1
        RETURNING config_revision
        ",
    )
    .bind(target_id)
    .bind(&tls_json)
    .fetch_one(&state.db)
    .await?;

    sqlx::query(
        r"
        UPDATE nodes
        SET tls_profile = $2, updated_at = NOW()
        WHERE parent_node_id = $1
        ",
    )
    .bind(target_id)
    .bind(&tls_json)
    .execute(&state.db)
    .await?;

    state.push_node_event(target_id, NodeSseEvent::ConfigChanged { config_revision });
    record_audit_log(
        &state,
        admin.id,
        "node.tls.update",
        "node",
        Some(&target_id.to_string()),
        json!({ "config_revision": config_revision, "requested_node_id": node_id }),
    )
    .await?;

    Ok(Json(json!({ "config_revision": config_revision })))
}

/// `POST /api/v1/nodes/{id}/rotate-secret`
pub async fn rotate_node_secret(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(node_id): Path<Uuid>,
) -> AppResult<Json<NodeBootstrapResponse>> {
    let new_secret = generate_node_hmac_secret();
    let encrypted = encrypt_secret(&state.master_key, new_secret.as_bytes())
        .map_err(|e| AppError::Internal(anyhow::anyhow!("encryption failed: {e}")))?;

    let name: String = sqlx::query_scalar(
        "UPDATE nodes SET hmac_secret_enc = $2, updated_at = NOW() WHERE id = $1 RETURNING name",
    )
    .bind(node_id)
    .bind(encrypted)
    .fetch_one(&state.db)
    .await?;

    record_audit_log(
        &state,
        admin.id,
        "node.secret.rotate",
        "node",
        Some(&node_id.to_string()),
        json!({}),
    )
    .await?;

    Ok(Json(NodeBootstrapResponse {
        node_id,
        name,
        hmac_secret: new_secret,
    }))
}

/// Request payload for `POST /api/v1/nodes/{id}/commands`.
#[derive(Debug, Deserialize)]
pub struct IssueNodeCommandRequest {
    /// Action (`"reload_singbox"` or `"kick_user"`).
    pub action: String,
    /// Optional `proxy_username` when `action == "kick_user"`.
    pub proxy_username: Option<String>,
}

/// `POST /api/v1/nodes/{id}/commands`
pub async fn issue_node_command(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(node_id): Path<Uuid>,
    Json(req): Json<IssueNodeCommandRequest>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let target_id = resolve_physical_node_id(&state, node_id).await?;
    if req.action == "kick_user" {
        let username = req
            .proxy_username
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .ok_or_else(|| {
                AppError::BadRequest("proxy_username is required for kick_user".to_owned())
            })?;
        let dispatched_nodes =
            dispatch_scoped_user_kick(&state, username, &[node_id], &[], true).await?;
        record_audit_log(
            &state,
            admin.id,
            "node.command.issue",
            "node",
            Some(&node_id.to_string()),
            json!({ "action": req.action, "requested_node_id": node_id, "dispatched_nodes": dispatched_nodes }),
        )
        .await?;
        return Ok((
            StatusCode::CREATED,
            Json(json!({ "dispatched_nodes": dispatched_nodes })),
        ));
    }
    if req.action != "reload_singbox" {
        return Err(AppError::BadRequest(
            "action must be 'reload_singbox' or 'kick_user'".to_owned(),
        ));
    }
    let command_id = Uuid::new_v4();
    let payload = json!({ "proxy_username": req.proxy_username });

    sqlx::query("INSERT INTO node_commands (id, node_id, action, payload) VALUES ($1, $2, $3, $4)")
        .bind(command_id)
        .bind(target_id)
        .bind(&req.action)
        .bind(payload)
        .execute(&state.db)
        .await?;

    state.push_node_event(
        target_id,
        NodeSseEvent::CommandIssued {
            command_id,
            action: req.action.clone(),
            proxy_username: req.proxy_username.clone(),
            target_ips: Vec::new(),
            target_inbounds: None,
            max_connections: None,
        },
    );

    record_audit_log(
        &state,
        admin.id,
        "node.command.issue",
        "node",
        Some(&target_id.to_string()),
        json!({
            "command_id": command_id,
            "action": req.action,
            "requested_node_id": node_id
        }),
    )
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({ "command_id": command_id })),
    ))
}

/// `POST /api/v1/nodes/reality-keypair` - generates X25519 keys for VLESS Reality.
pub async fn generate_reality_keypair_endpoint(AdminUser(_admin): AdminUser) -> Json<Value> {
    let (private_key, public_key) = generate_reality_keypair();
    Json(json!({
        "private_key": private_key,
        "public_key": public_key
    }))
}

// ---------------------------------------------------------------------------
// Node Groups
// ---------------------------------------------------------------------------

/// Compact member node summary embedded in [`NodeGroupDto`].
#[derive(Debug, Serialize)]
pub struct NodeGroupMemberDto {
    /// Node UUID.
    pub id: Uuid,
    /// Optional parent physical node UUID when this is a logical egress node.
    pub parent_node_id: Option<Uuid>,
    /// Node display name.
    pub name: String,
    /// ISO 3166-1 alpha-2 region code.
    pub region: String,
    /// Concrete location description.
    pub location: String,
    /// Current runtime status (`online`, `offline`, `degraded`).
    pub status: String,
}

/// Internal DB row for group metadata and granted user count.
#[derive(Debug, sqlx::FromRow)]
struct NodeGroupRow {
    /// Group UUID.
    id: Uuid,
    /// Group name.
    name: String,
    /// Group description.
    description: String,
    /// Count of non-deleted users granted access via this group.
    granted_user_count: i64,
    /// Creation timestamp.
    created_at: DateTime<Utc>,
}

/// Internal DB row joining `node_group_members` and `nodes`.
#[derive(Debug, sqlx::FromRow)]
struct NodeGroupMemberRow {
    /// Owning group UUID.
    group_id: Uuid,
    /// Node UUID.
    id: Uuid,
    /// Parent physical node UUID if logical.
    parent_node_id: Option<Uuid>,
    /// Node display name.
    name: String,
    /// ISO 3166-1 alpha-2 region code.
    region: String,
    /// Concrete location description.
    location: String,
    /// Current runtime status.
    status: String,
}

/// Node group summary DTO.
#[derive(Debug, Serialize)]
pub struct NodeGroupDto {
    /// Group UUID.
    pub id: Uuid,
    /// Group name.
    pub name: String,
    /// Description.
    pub description: String,
    /// Member count.
    pub member_count: i64,
    /// Number of non-deleted users granted access via this group.
    pub granted_user_count: i64,
    /// Member node summaries ordered by node name.
    pub members: Vec<NodeGroupMemberDto>,
    /// Creation timestamp.
    pub created_at: DateTime<Utc>,
}

/// Snapshot of an active proxy user's effective grants before a group mutation.
struct GroupUserGrantSnapshot {
    /// User UUID.
    user_id: Uuid,
    /// Immutable proxy username.
    proxy_username: String,
    /// Effective direct + group-derived node IDs before the mutation.
    old_nodes: HashSet<Uuid>,
    /// Effective physical host IDs before the mutation.
    old_physical: HashSet<Uuid>,
}

/// Lists active proxy user IDs currently granted access through any of `group_ids`.
async fn list_active_group_user_ids(state: &AppState, group_ids: &[Uuid]) -> AppResult<Vec<Uuid>> {
    if group_ids.is_empty() {
        return Ok(Vec::new());
    }
    Ok(sqlx::query_scalar(
        r"
        SELECT DISTINCT ungg.user_id
        FROM user_node_group_grants ungg
        JOIN users u ON u.id = ungg.user_id
        WHERE ungg.group_id = ANY($1)
          AND u.deleted_at IS NULL
          AND u.panel_status = 'active'
          AND u.proxy_enabled = TRUE
        ",
    )
    .bind(group_ids)
    .fetch_all(&state.db)
    .await?)
}

/// Captures effective node and physical-host grant sets for active users in `user_ids`.
async fn snapshot_group_grant_states(
    state: &AppState,
    user_ids: &[Uuid],
) -> AppResult<Vec<GroupUserGrantSnapshot>> {
    if user_ids.is_empty() {
        return Ok(Vec::new());
    }
    let active_users: Vec<(Uuid, String)> = sqlx::query_as(
        r"
        SELECT id, proxy_username
        FROM users
        WHERE id = ANY($1)
          AND deleted_at IS NULL
          AND panel_status = 'active'
          AND proxy_enabled = TRUE
        ",
    )
    .bind(user_ids)
    .fetch_all(&state.db)
    .await?;

    let mut snapshots = Vec::with_capacity(active_users.len());
    for (uid, proxy_username) in active_users {
        let old_node_list = list_user_granted_node_ids(state, uid).await?;
        let old_physical: HashSet<Uuid> = resolve_physical_node_ids(state, &old_node_list)
            .await?
            .into_iter()
            .collect();
        snapshots.push(GroupUserGrantSnapshot {
            user_id: uid,
            proxy_username,
            old_nodes: old_node_list.into_iter().collect(),
            old_physical,
        });
    }
    Ok(snapshots)
}

/// Recomputes effective grants after a group mutation and emits exact user deltas & config bumps.
async fn sync_group_grant_changes(
    state: &AppState,
    before: Vec<GroupUserGrantSnapshot>,
) -> AppResult<usize> {
    if before.is_empty() {
        return Ok(0);
    }

    let mut revokes: Vec<(Uuid, String, Vec<Uuid>)> = Vec::new();
    let mut upserts: Vec<(Uuid, String, Vec<Uuid>)> = Vec::new();
    let mut changed_nodes: HashSet<Uuid> = HashSet::new();

    for snap in before {
        let new_node_list = list_user_granted_node_ids(state, snap.user_id).await?;
        let new_physical: HashSet<Uuid> = resolve_physical_node_ids(state, &new_node_list)
            .await?
            .into_iter()
            .collect();
        let new_nodes: HashSet<Uuid> = new_node_list.into_iter().collect();

        let removed: Vec<Uuid> = snap
            .old_physical
            .difference(&new_physical)
            .copied()
            .collect();
        if !removed.is_empty() {
            revokes.push((snap.user_id, snap.proxy_username.clone(), removed));
        }

        let added: Vec<Uuid> = new_physical
            .difference(&snap.old_physical)
            .copied()
            .collect();
        if !added.is_empty() {
            upserts.push((snap.user_id, snap.proxy_username, added));
        }

        changed_nodes.extend(snap.old_nodes.symmetric_difference(&new_nodes).copied());
    }

    let revoked_nodes = emit_bulk_user_deltas(state, &revokes, "revoke").await?;
    let upserted_nodes = emit_bulk_user_deltas(state, &upserts, "upsert").await?;
    let changed_node_vec: Vec<Uuid> = changed_nodes.into_iter().collect();
    bump_parent_configs_for_changed_logical_nodes(state, &changed_node_vec).await?;

    Ok(revoked_nodes.max(upserted_nodes))
}

/// `GET /api/v1/node-groups`
pub async fn list_node_groups(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
) -> AppResult<Json<Vec<NodeGroupDto>>> {
    let groups = sqlx::query_as::<_, NodeGroupRow>(
        r"
        SELECT
            g.id,
            g.name,
            g.description,
            g.created_at,
            (
                SELECT COUNT(*)::bigint
                FROM user_node_group_grants ungg
                JOIN users u ON u.id = ungg.user_id
                WHERE ungg.group_id = g.id AND u.deleted_at IS NULL
            ) AS granted_user_count
        FROM node_groups g
        ORDER BY g.name ASC
        ",
    )
    .fetch_all(&state.db)
    .await?;

    let member_rows = sqlx::query_as::<_, NodeGroupMemberRow>(
        r"
        SELECT
            m.group_id,
            n.id,
            n.parent_node_id,
            n.name,
            n.region,
            n.location,
            n.status
        FROM node_group_members m
        JOIN nodes n ON n.id = m.node_id
        ORDER BY n.name ASC
        ",
    )
    .fetch_all(&state.db)
    .await?;

    let mut members_by_group: HashMap<Uuid, Vec<NodeGroupMemberDto>> = HashMap::new();
    for row in member_rows {
        members_by_group
            .entry(row.group_id)
            .or_default()
            .push(NodeGroupMemberDto {
                id: row.id,
                parent_node_id: row.parent_node_id,
                name: row.name,
                region: row.region,
                location: row.location,
                status: row.status,
            });
    }

    let result = groups
        .into_iter()
        .map(|g| {
            let members = members_by_group.remove(&g.id).unwrap_or_default();
            let member_count = i64::try_from(members.len()).unwrap_or(0);
            NodeGroupDto {
                id: g.id,
                name: g.name,
                description: g.description,
                member_count,
                granted_user_count: g.granted_user_count,
                members,
                created_at: g.created_at,
            }
        })
        .collect();

    Ok(Json(result))
}

/// Request payload for `POST /api/v1/node-groups`.
#[derive(Debug, Deserialize)]
pub struct CreateNodeGroupRequest {
    /// Group name.
    pub name: String,
    /// Optional description.
    #[serde(default)]
    pub description: String,
    /// Initial member node IDs.
    #[serde(default)]
    pub node_ids: Vec<Uuid>,
}

/// `POST /api/v1/node-groups`
pub async fn create_node_group(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<CreateNodeGroupRequest>,
) -> AppResult<(StatusCode, Json<Value>)> {
    let trimmed_name = req.name.trim();
    if trimmed_name.is_empty() {
        return Err(AppError::BadRequest("group name is required".to_owned()));
    }
    let trimmed_desc = req.description.trim();
    let group_id = Uuid::new_v4();
    let mut tx = state.db.begin().await?;
    sqlx::query("INSERT INTO node_groups (id, name, description) VALUES ($1, $2, $3)")
        .bind(group_id)
        .bind(trimmed_name)
        .bind(trimmed_desc)
        .execute(&mut *tx)
        .await?;

    if !req.node_ids.is_empty() {
        sqlx::query(
            r"
            INSERT INTO node_group_members (group_id, node_id)
            SELECT $1, id FROM nodes WHERE id = ANY($2)
            ON CONFLICT DO NOTHING
            ",
        )
        .bind(group_id)
        .bind(&req.node_ids)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    record_audit_log(
        &state,
        admin.id,
        "node_group.create",
        "node_group",
        Some(&group_id.to_string()),
        json!({ "name": trimmed_name, "node_count": req.node_ids.len() }),
    )
    .await?;

    Ok((StatusCode::CREATED, Json(json!({ "id": group_id }))))
}

/// Request payload for `PATCH /api/v1/node-groups/{id}`.
#[derive(Debug, Deserialize)]
pub struct UpdateNodeGroupRequest {
    /// Updated group name.
    pub name: Option<String>,
    /// Updated group description.
    pub description: Option<String>,
}

/// `PATCH /api/v1/node-groups/{id}`
pub async fn update_node_group(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(group_id): Path<Uuid>,
    Json(req): Json<UpdateNodeGroupRequest>,
) -> AppResult<StatusCode> {
    let next_name = req
        .name
        .as_deref()
        .map(|raw| normalize_non_empty_field(raw, "name"))
        .transpose()?;
    let next_desc = req.description.map(|raw| raw.trim().to_owned());

    let res = sqlx::query(
        r"
        UPDATE node_groups
        SET name = COALESCE($2, name),
            description = COALESCE($3, description)
        WHERE id = $1
        ",
    )
    .bind(group_id)
    .bind(&next_name)
    .bind(&next_desc)
    .execute(&state.db)
    .await?;

    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("node group not found".to_owned()));
    }

    record_audit_log(
        &state,
        admin.id,
        "node_group.update",
        "node_group",
        Some(&group_id.to_string()),
        json!({ "name": next_name, "description": next_desc }),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Request payload for `PUT /api/v1/node-groups/{id}/members`.
#[derive(Debug, Deserialize)]
pub struct ReplaceGroupMembersRequest {
    /// Complete list of member node IDs.
    pub node_ids: Vec<Uuid>,
}

/// `PUT /api/v1/node-groups/{id}/members`
pub async fn replace_node_group_members(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(group_id): Path<Uuid>,
    Json(req): Json<ReplaceGroupMembersRequest>,
) -> AppResult<StatusCode> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM node_groups WHERE id = $1)")
        .bind(group_id)
        .fetch_one(&state.db)
        .await?;
    if !exists {
        return Err(AppError::NotFound("node group not found".to_owned()));
    }

    let affected_users = list_active_group_user_ids(&state, &[group_id]).await?;
    let snapshots = snapshot_group_grant_states(&state, &affected_users).await?;

    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM node_group_members WHERE group_id = $1")
        .bind(group_id)
        .execute(&mut *tx)
        .await?;
    if !req.node_ids.is_empty() {
        sqlx::query(
            r"
            INSERT INTO node_group_members (group_id, node_id)
            SELECT $1, id FROM nodes WHERE id = ANY($2)
            ON CONFLICT DO NOTHING
            ",
        )
        .bind(group_id)
        .bind(&req.node_ids)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    let notified_nodes = sync_group_grant_changes(&state, snapshots).await?;

    record_audit_log(
        &state,
        admin.id,
        "node_group.members.replace",
        "node_group",
        Some(&group_id.to_string()),
        json!({ "node_count": req.node_ids.len(), "notified_nodes": notified_nodes }),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/v1/node-groups/{id}/users`
pub async fn list_node_group_users(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Path(group_id): Path<Uuid>,
) -> AppResult<Json<Vec<Uuid>>> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM node_groups WHERE id = $1)")
        .bind(group_id)
        .fetch_one(&state.db)
        .await?;
    if !exists {
        return Err(AppError::NotFound("node group not found".to_owned()));
    }

    let user_ids: Vec<Uuid> = sqlx::query_scalar(
        r"
        SELECT ungg.user_id
        FROM user_node_group_grants ungg
        JOIN users u ON u.id = ungg.user_id
        WHERE ungg.group_id = $1 AND u.deleted_at IS NULL
        ORDER BY u.display_name ASC, u.id ASC
        ",
    )
    .bind(group_id)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(user_ids))
}

/// Request payload for `PUT /api/v1/node-groups/{id}/users`.
#[derive(Debug, Deserialize)]
pub struct ReplaceGroupUsersRequest {
    /// Complete list of user IDs authorized via this group.
    #[serde(default)]
    pub user_ids: Vec<Uuid>,
}

/// `PUT /api/v1/node-groups/{id}/users`
pub async fn replace_node_group_users(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(group_id): Path<Uuid>,
    Json(req): Json<ReplaceGroupUsersRequest>,
) -> AppResult<StatusCode> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM node_groups WHERE id = $1)")
        .bind(group_id)
        .fetch_one(&state.db)
        .await?;
    if !exists {
        return Err(AppError::NotFound("node group not found".to_owned()));
    }

    let mut affected_set: HashSet<Uuid> = list_active_group_user_ids(&state, &[group_id])
        .await?
        .into_iter()
        .collect();
    affected_set.extend(req.user_ids.iter().copied());
    let affected_users: Vec<Uuid> = affected_set.into_iter().collect();
    let snapshots = snapshot_group_grant_states(&state, &affected_users).await?;

    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM user_node_group_grants WHERE group_id = $1")
        .bind(group_id)
        .execute(&mut *tx)
        .await?;
    if !req.user_ids.is_empty() {
        sqlx::query(
            r"
            INSERT INTO user_node_group_grants (user_id, group_id)
            SELECT id, $1 FROM users WHERE id = ANY($2) AND deleted_at IS NULL
            ON CONFLICT DO NOTHING
            ",
        )
        .bind(group_id)
        .bind(&req.user_ids)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    let notified_nodes = sync_group_grant_changes(&state, snapshots).await?;

    record_audit_log(
        &state,
        admin.id,
        "node_group.users.replace",
        "node_group",
        Some(&group_id.to_string()),
        json!({ "user_count": req.user_ids.len(), "notified_nodes": notified_nodes }),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /api/v1/node-groups/{id}`
pub async fn delete_node_group(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(group_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let affected_users = list_active_group_user_ids(&state, &[group_id]).await?;
    let snapshots = snapshot_group_grant_states(&state, &affected_users).await?;

    let res = sqlx::query("DELETE FROM node_groups WHERE id = $1")
        .bind(group_id)
        .execute(&state.db)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("node group not found".to_owned()));
    }

    let notified_nodes = sync_group_grant_changes(&state, snapshots).await?;

    record_audit_log(
        &state,
        admin.id,
        "node_group.delete",
        "node_group",
        Some(&group_id.to_string()),
        json!({ "notified_nodes": notified_nodes }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Request payload for `POST /api/v1/node-groups/batch`.
#[derive(Debug, Deserialize)]
pub struct BatchNodeGroupsRequest {
    /// Target node group UUIDs.
    pub group_ids: Vec<Uuid>,
    /// Batch action (`delete`).
    pub action: String,
}

/// Summary returned by `POST /api/v1/node-groups/batch`.
#[derive(Debug, Serialize)]
pub struct BatchNodeGroupsResponse {
    /// Number of affected node groups.
    pub affected_count: usize,
    /// Number of physical nodes notified to refresh user sync.
    pub notified_nodes: usize,
}

/// `POST /api/v1/node-groups/batch`
pub async fn batch_node_groups_action(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<BatchNodeGroupsRequest>,
) -> AppResult<Json<BatchNodeGroupsResponse>> {
    if req.group_ids.is_empty() {
        return Err(AppError::BadRequest(
            "group_ids must not be empty".to_owned(),
        ));
    }
    if req.action != "delete" {
        return Err(AppError::BadRequest("action must be 'delete'".to_owned()));
    }

    let affected_users = list_active_group_user_ids(&state, &req.group_ids).await?;
    let snapshots = snapshot_group_grant_states(&state, &affected_users).await?;

    let res = sqlx::query("DELETE FROM node_groups WHERE id = ANY($1)")
        .bind(&req.group_ids)
        .execute(&state.db)
        .await?;
    let affected_count = usize::try_from(res.rows_affected()).unwrap_or(0);

    let notified_nodes = sync_group_grant_changes(&state, snapshots).await?;

    record_audit_log(
        &state,
        admin.id,
        "node_group.batch.delete",
        "node_group",
        None,
        json!({
            "group_ids": req.group_ids,
            "affected_count": affected_count,
            "notified_nodes": notified_nodes,
        }),
    )
    .await?;

    Ok(Json(BatchNodeGroupsResponse {
        affected_count,
        notified_nodes,
    }))
}

// ---------------------------------------------------------------------------
// Users & Access Grants
// ---------------------------------------------------------------------------

/// User summary row returned by `GET /api/v1/users`.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct UserSummaryDto {
    /// User UUID.
    pub id: Uuid,
    /// Display name.
    pub display_name: String,
    /// Email.
    pub email: Option<String>,
    /// Optional OIDC avatar URL.
    pub avatar_url: Option<String>,
    /// Role (`admin` or `user`).
    pub role: String,
    /// Account type (`user` or `relay`).
    pub account_type: String,
    /// Panel status (`active` or `disabled`).
    pub panel_status: String,
    /// Whether proxy access is approved.
    pub proxy_enabled: bool,
    /// Immutable proxy username.
    pub proxy_username: String,
    /// Direct + group granted node count.
    pub granted_node_count: i64,
    /// Current active device (unique source IP) count across online nodes.
    pub active_devices: i64,
    /// Current active connection count across online nodes.
    pub active_connections: i64,
    /// Configured maximum concurrent devices (`None` = unlimited).
    pub max_devices: Option<i32>,
    /// Configured maximum concurrent connections (`None` = unlimited).
    pub max_connections: Option<i32>,
    /// Current month uplink bytes.
    pub month_uplink_bytes: i64,
    /// Current month downlink bytes.
    pub month_downlink_bytes: i64,
    /// Creation timestamp.
    pub created_at: DateTime<Utc>,
}

/// Request payload for `POST /api/v1/users` (creates a relay service account or legacy credential bridge user).
#[derive(Debug, Deserialize)]
pub struct AdminCreateUserRequest {
    /// Display name (e.g., `"relay_cn_sha_02"` or `"legacy_jp_tuic"`).
    pub display_name: String,
    /// Account type: `"user"` (default) or `"relay"` (excluded from `user_monthly_traffic` double-counting).
    #[serde(default = "default_account_type")]
    pub account_type: String,
    /// Optional explicit proxy username (auto-generated if omitted).
    pub proxy_username: Option<String>,
    /// Optional explicit proxy UUID (used for zero-downtime legacy credential bridging).
    pub proxy_uuid: Option<Uuid>,
    /// Optional explicit proxy password (used for zero-downtime legacy credential bridging).
    pub proxy_password: Option<String>,
    /// Optional concurrent device limit (`>= 1`).
    pub max_devices: Option<i32>,
    /// Optional concurrent connection limit (`>= 1`).
    pub max_connections: Option<i32>,
    /// Initial granted node IDs.
    #[serde(default)]
    pub node_ids: Vec<Uuid>,
}

/// Default account type.
fn default_account_type() -> String {
    "user".to_owned()
}

/// `POST /api/v1/users` - admin creates a relay service account or legacy migration user.
pub async fn admin_create_user(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<AdminCreateUserRequest>,
) -> AppResult<(StatusCode, Json<Value>)> {
    if req.display_name.trim().is_empty() {
        return Err(AppError::BadRequest("display_name is required".to_owned()));
    }
    validate_limit_opt(req.max_devices, "max_devices")?;
    validate_limit_opt(req.max_connections, "max_connections")?;
    let account_type = if req.account_type == "relay" {
        "relay"
    } else {
        "user"
    };
    let user_id = Uuid::new_v4();
    let short_id = user_id.simple().to_string();
    let proxy_username = req
        .proxy_username
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            if account_type == "relay" {
                format!("relay_{}", &short_id[..10])
            } else {
                format!("ag_{}", &short_id[..12])
            }
        });
    let proxy_uuid = req.proxy_uuid.unwrap_or_else(Uuid::new_v4);
    let proxy_password = req
        .proxy_password
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| generate_random_token(24));
    let sub_token = generate_random_token(24);
    let oidc_subject = format!("internal:{user_id}");

    sqlx::query(
        r"
        INSERT INTO users (
            id, oidc_subject, display_name, role, account_type, panel_status,
            proxy_enabled, proxy_username, proxy_uuid, proxy_password, sub_token,
            max_devices, max_connections
        )
        VALUES ($1, $2, $3, 'user', $4, 'active', TRUE, $5, $6, $7, $8, $9, $10)
        ",
    )
    .bind(user_id)
    .bind(&oidc_subject)
    .bind(req.display_name.trim())
    .bind(account_type)
    .bind(&proxy_username)
    .bind(proxy_uuid)
    .bind(&proxy_password)
    .bind(&sub_token)
    .bind(req.max_devices)
    .bind(req.max_connections)
    .execute(&state.db)
    .await?;

    for nid in &req.node_ids {
        sqlx::query(
            "INSERT INTO user_node_grants (user_id, node_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
        )
        .bind(user_id)
        .bind(nid)
        .execute(&state.db)
        .await?;
    }

    if !req.node_ids.is_empty() {
        emit_user_deltas(&state, &req.node_ids, "upsert", user_id, &proxy_username).await?;
    }

    record_audit_log(
        &state,
        admin.id,
        "user.admin_create",
        "user",
        Some(&user_id.to_string()),
        json!({ "account_type": account_type, "proxy_username": proxy_username }),
    )
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": user_id,
            "proxy_username": proxy_username,
            "proxy_uuid": proxy_uuid,
            "proxy_password": proxy_password,
            "account_type": account_type
        })),
    ))
}

/// `GET /api/v1/users`
pub async fn list_users(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<MonthQuery>,
) -> AppResult<Json<Vec<UserSummaryDto>>> {
    let stat_month = parse_stat_month(query.month.as_deref(), state.stats_tz)?;
    let rows = sqlx::query_as::<_, UserSummaryDto>(
        r"
        SELECT
            u.id, u.display_name, u.email, u.avatar_url, u.role, u.account_type, u.panel_status,
            u.proxy_enabled, u.proxy_username, u.max_devices, u.max_connections, u.created_at,
            COALESCE((
                SELECT COUNT(DISTINCT node_id)::bigint FROM (
                    SELECT node_id FROM user_node_grants ung WHERE ung.user_id = u.id
                    UNION
                    SELECT ngm.node_id
                    FROM user_node_group_grants ungg
                    JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
                    WHERE ungg.user_id = u.id
                ) g
            ), 0) AS granted_node_count,
            COALESCE(sess.active_devices, 0) AS active_devices,
            COALESCE(sess.active_connections, 0) AS active_connections,
            COALESCE(umt.uplink_bytes, 0) AS month_uplink_bytes,
            COALESCE(umt.downlink_bytes, 0) AS month_downlink_bytes
        FROM users u
        LEFT JOIN user_monthly_traffic umt
            ON umt.user_id = u.id AND umt.stat_month = $1
        LEFT JOIN (
            SELECT
                s.user_id,
                COUNT(DISTINCT NULLIF(s.client_ip, ''))::bigint AS active_devices,
                COALESCE(SUM(s.connection_count), 0)::bigint AS active_connections
            FROM user_node_sessions s
            JOIN nodes n ON n.id = s.node_id
            WHERE n.status = 'online'
              AND s.connection_count > 0
              AND s.last_seen_at >= NOW() - INTERVAL '90 seconds'
            GROUP BY s.user_id
        ) sess ON sess.user_id = u.id
        WHERE u.deleted_at IS NULL
        ORDER BY u.created_at DESC
        ",
    )
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;

    Ok(Json(rows))
}

/// Detailed user view with explicit node and group grant IDs.
#[derive(Debug, Serialize)]
pub struct UserDetailDto {
    /// User UUID.
    pub id: Uuid,
    /// Display name.
    pub display_name: String,
    /// Email.
    pub email: Option<String>,
    /// Optional OIDC avatar URL.
    pub avatar_url: Option<String>,
    /// Role.
    pub role: String,
    /// Account type (`user` or `relay`).
    pub account_type: String,
    /// Panel status.
    pub panel_status: String,
    /// Proxy enabled flag.
    pub proxy_enabled: bool,
    /// Immutable proxy username.
    pub proxy_username: String,
    /// Proxy UUID.
    pub proxy_uuid: Uuid,
    /// Subscription token.
    pub sub_token: String,
    /// Configured maximum concurrent devices (`None` = unlimited).
    pub max_devices: Option<i32>,
    /// Configured maximum concurrent connections (`None` = unlimited).
    pub max_connections: Option<i32>,
    /// Directly granted node IDs.
    pub node_ids: Vec<Uuid>,
    /// Granted node group IDs.
    pub group_ids: Vec<Uuid>,
}

/// Internal DB row for `GET /api/v1/users/{id}`.
#[derive(Debug, sqlx::FromRow)]
struct UserRecordRow {
    /// User UUID.
    id: Uuid,
    /// Display name.
    display_name: String,
    /// Email.
    email: Option<String>,
    /// Optional OIDC avatar URL.
    avatar_url: Option<String>,
    /// Role.
    role: String,
    /// Account type (`user` or `relay`).
    account_type: String,
    /// Panel status.
    panel_status: String,
    /// Proxy enabled.
    proxy_enabled: bool,
    /// Proxy username.
    proxy_username: String,
    /// Proxy UUID.
    proxy_uuid: Uuid,
    /// Subscription token.
    sub_token: String,
    /// Concurrent device limit.
    max_devices: Option<i32>,
    /// Concurrent connection limit.
    max_connections: Option<i32>,
}

/// `GET /api/v1/users/{id}`
pub async fn get_user_detail(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Path(user_id): Path<Uuid>,
) -> AppResult<Json<UserDetailDto>> {
    let u = sqlx::query_as::<_, UserRecordRow>(
        r"
        SELECT id, display_name, email, avatar_url, role, account_type, panel_status, proxy_enabled,
               proxy_username, proxy_uuid, sub_token, max_devices, max_connections
        FROM users WHERE id = $1 AND deleted_at IS NULL
        ",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("user not found".to_owned()))?;

    let node_ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT node_id FROM user_node_grants WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(&state.db)
            .await?;
    let group_ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT group_id FROM user_node_group_grants WHERE user_id = $1")
            .bind(user_id)
            .fetch_all(&state.db)
            .await?;

    Ok(Json(UserDetailDto {
        id: u.id,
        display_name: u.display_name,
        email: u.email,
        avatar_url: u.avatar_url,
        role: u.role,
        account_type: u.account_type,
        panel_status: u.panel_status,
        proxy_enabled: u.proxy_enabled,
        proxy_username: u.proxy_username,
        proxy_uuid: u.proxy_uuid,
        sub_token: u.sub_token,
        max_devices: u.max_devices,
        max_connections: u.max_connections,
        node_ids,
        group_ids,
    }))
}

/// Request payload for `PATCH /api/v1/users/{id}`.
#[derive(Debug, Deserialize)]
pub struct UpdateUserRequest {
    /// Updated display name.
    pub display_name: Option<String>,
    /// Updated role (`admin` or `user`).
    pub role: Option<String>,
    /// Updated account type (`user` or `relay`).
    pub account_type: Option<String>,
    /// Updated panel status (`active` or `disabled`).
    pub panel_status: Option<String>,
    /// Updated proxy access flag.
    pub proxy_enabled: Option<bool>,
    /// Updated max devices (`null` clears limit; omitted preserves current value).
    #[serde(default, deserialize_with = "deserialize_tri_state_limit")]
    pub max_devices: TriStateLimit,
    /// Updated max connections (`null` clears limit; omitted preserves current value).
    #[serde(default, deserialize_with = "deserialize_tri_state_limit")]
    pub max_connections: TriStateLimit,
}

/// Validated fields extracted from [`UpdateUserRequest`].
struct ValidatedUserUpdate {
    /// Display name override.
    display_name: Option<String>,
    /// Role override.
    role: Option<String>,
    /// Account type override.
    account_type: Option<String>,
    /// Panel status override.
    panel_status: Option<String>,
    /// Proxy enabled override.
    proxy_enabled: Option<bool>,
    /// Whether `max_devices` should be updated.
    update_max_devices: bool,
    /// New `max_devices` value (`None` clears it).
    max_devices_val: Option<i32>,
    /// Whether `max_connections` should be updated.
    update_max_connections: bool,
    /// New `max_connections` value (`None` clears it).
    max_connections_val: Option<i32>,
    /// Whether node access state changed.
    access_changed: bool,
}

/// Resolves a [`TriStateLimit`] into `(should_update, value)` after validating positive integers.
fn resolve_tri_state_limit(limit: &TriStateLimit, field: &str) -> AppResult<(bool, Option<i32>)> {
    match limit {
        TriStateLimit::Unchanged => Ok((false, None)),
        TriStateLimit::Clear => Ok((true, None)),
        TriStateLimit::Set(v) => {
            validate_limit_opt(Some(*v), field)?;
            Ok((true, Some(*v)))
        }
    }
}

/// Validates and normalizes [`UpdateUserRequest`] fields.
fn validate_user_update(req: UpdateUserRequest) -> AppResult<ValidatedUserUpdate> {
    let account_type = match req.account_type.as_deref() {
        None => None,
        Some("user") => Some("user".to_owned()),
        Some("relay") => Some("relay".to_owned()),
        Some(_) => {
            return Err(AppError::BadRequest(
                "account_type must be 'user' or 'relay'".to_owned(),
            ));
        }
    };
    let role = match req.role.as_deref() {
        None => None,
        Some("admin") => Some("admin".to_owned()),
        Some("user") => Some("user".to_owned()),
        Some(_) => {
            return Err(AppError::BadRequest(
                "role must be 'admin' or 'user'".to_owned(),
            ));
        }
    };
    let panel_status = match req.panel_status.as_deref() {
        None => None,
        Some("active") => Some("active".to_owned()),
        Some("disabled") => Some("disabled".to_owned()),
        Some(_) => {
            return Err(AppError::BadRequest(
                "panel_status must be 'active' or 'disabled'".to_owned(),
            ));
        }
    };
    let display_name = match req.display_name {
        None => None,
        Some(name) => {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                return Err(AppError::BadRequest(
                    "display_name cannot be empty".to_owned(),
                ));
            }
            Some(trimmed.to_owned())
        }
    };
    let (update_max_devices, max_devices_val) =
        resolve_tri_state_limit(&req.max_devices, "max_devices")?;
    let (update_max_connections, max_connections_val) =
        resolve_tri_state_limit(&req.max_connections, "max_connections")?;
    let access_changed = role.is_some() || panel_status.is_some() || req.proxy_enabled.is_some();

    Ok(ValidatedUserUpdate {
        display_name,
        role,
        account_type,
        panel_status,
        proxy_enabled: req.proxy_enabled,
        update_max_devices,
        max_devices_val,
        update_max_connections,
        max_connections_val,
        access_changed,
    })
}

/// `PATCH /api/v1/users/{id}`
pub async fn update_user(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(user_id): Path<Uuid>,
    Json(req): Json<UpdateUserRequest>,
) -> AppResult<StatusCode> {
    let parsed = validate_user_update(req)?;

    let row = sqlx::query_as::<_, (String, bool, String, String)>(
        r"
        UPDATE users
        SET display_name = COALESCE($2, display_name),
            role = COALESCE($3, role),
            panel_status = COALESCE($4, panel_status),
            proxy_enabled = COALESCE($5, proxy_enabled),
            account_type = COALESCE($6, account_type),
            max_devices = CASE WHEN $7 THEN $8 ELSE max_devices END,
            max_connections = CASE WHEN $9 THEN $10 ELSE max_connections END,
            updated_at = NOW()
        WHERE id = $1 AND deleted_at IS NULL
        RETURNING proxy_username, (proxy_enabled AND panel_status = 'active'), panel_status, account_type
        ",
    )
    .bind(user_id)
    .bind(parsed.display_name)
    .bind(parsed.role)
    .bind(parsed.panel_status)
    .bind(parsed.proxy_enabled)
    .bind(parsed.account_type)
    .bind(parsed.update_max_devices)
    .bind(parsed.max_devices_val)
    .bind(parsed.update_max_connections)
    .bind(parsed.max_connections_val)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("user not found".to_owned()))?;

    let (proxy_username, is_active_proxy, _, updated_account_type) = row;
    let op = if is_active_proxy { "upsert" } else { "revoke" };
    if parsed.access_changed {
        let granted_nodes = list_user_granted_node_ids(&state, user_id).await?;
        emit_user_deltas(&state, &granted_nodes, op, user_id, &proxy_username).await?;
    }

    record_audit_log(
        &state,
        admin.id,
        "user.update",
        "user",
        Some(&user_id.to_string()),
        json!({
            "op": op,
            "account_type": updated_account_type,
            "limits_updated": parsed.update_max_devices || parsed.update_max_connections
        }),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Request payload for `POST /api/v1/users/{id}/approve`.
#[derive(Debug, Deserialize)]
pub struct ApproveUserRequest {
    /// Initial direct node grants.
    #[serde(default)]
    pub node_ids: Vec<Uuid>,
    /// Initial node group grants.
    #[serde(default)]
    pub group_ids: Vec<Uuid>,
}

/// `POST /api/v1/users/{id}/approve`
pub async fn approve_user(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(user_id): Path<Uuid>,
    Json(req): Json<ApproveUserRequest>,
) -> AppResult<StatusCode> {
    let proxy_username: String = sqlx::query_scalar(
        "UPDATE users SET proxy_enabled = TRUE, panel_status = 'active', updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING proxy_username",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("user not found".to_owned()))?;

    for nid in &req.node_ids {
        sqlx::query("INSERT INTO user_node_grants (user_id, node_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
            .bind(user_id)
            .bind(nid)
            .execute(&state.db)
            .await?;
    }
    for gid in &req.group_ids {
        sqlx::query("INSERT INTO user_node_group_grants (user_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
            .bind(user_id)
            .bind(gid)
            .execute(&state.db)
            .await?;
    }

    let granted_nodes = list_user_granted_node_ids(&state, user_id).await?;
    emit_user_deltas(&state, &granted_nodes, "upsert", user_id, &proxy_username).await?;

    record_audit_log(
        &state,
        admin.id,
        "user.approve",
        "user",
        Some(&user_id.to_string()),
        json!({ "node_ids": req.node_ids, "group_ids": req.group_ids }),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Request payload for `PUT /api/v1/users/{id}/grants`.
#[derive(Debug, Deserialize)]
pub struct ReplaceUserGrantsRequest {
    /// New direct node IDs.
    #[serde(default)]
    pub node_ids: Vec<Uuid>,
    /// New node group IDs.
    #[serde(default)]
    pub group_ids: Vec<Uuid>,
}

/// Bumps `config_revision` and pushes `ConfigChanged` once per parent when child logical grants change.
async fn bump_parent_configs_for_changed_logical_nodes(
    state: &AppState,
    changed_node_ids: &[Uuid],
) -> AppResult<()> {
    if changed_node_ids.is_empty() {
        return Ok(());
    }
    let parent_ids = sqlx::query_scalar::<_, Uuid>(
        "SELECT DISTINCT parent_node_id FROM nodes WHERE id = ANY($1) AND parent_node_id IS NOT NULL",
    )
    .bind(changed_node_ids)
    .fetch_all(&state.db)
    .await?;

    for parent_id in parent_ids {
        let cfg_rev: i64 = sqlx::query_scalar(
            "UPDATE nodes SET config_revision = config_revision + 1, updated_at = NOW() WHERE id = $1 RETURNING config_revision",
        )
        .bind(parent_id)
        .fetch_one(&state.db)
        .await?;
        state.push_node_event(
            parent_id,
            NodeSseEvent::ConfigChanged {
                config_revision: cfg_rev,
            },
        );
    }
    Ok(())
}

/// `PUT /api/v1/users/{id}/grants`
pub async fn replace_user_grants(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(user_id): Path<Uuid>,
    Json(req): Json<ReplaceUserGrantsRequest>,
) -> AppResult<StatusCode> {
    let (proxy_username, proxy_active) = sqlx::query_as::<_, (String, bool)>(
        "SELECT proxy_username, (proxy_enabled AND panel_status = 'active') FROM users WHERE id = $1 AND deleted_at IS NULL",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("user not found".to_owned()))?;

    let old_node_list = list_user_granted_node_ids(&state, user_id).await?;
    let old_nodes: HashSet<Uuid> = old_node_list.iter().copied().collect();
    let old_physical: HashSet<Uuid> = resolve_physical_node_ids(&state, &old_node_list)
        .await?
        .into_iter()
        .collect();

    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM user_node_grants WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM user_node_group_grants WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;

    for nid in &req.node_ids {
        sqlx::query("INSERT INTO user_node_grants (user_id, node_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
            .bind(user_id)
            .bind(nid)
            .execute(&mut *tx)
            .await?;
    }
    for gid in &req.group_ids {
        sqlx::query("INSERT INTO user_node_group_grants (user_id, group_id) VALUES ($1, $2) ON CONFLICT DO NOTHING")
            .bind(user_id)
            .bind(gid)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    let new_node_list = list_user_granted_node_ids(&state, user_id).await?;
    let new_nodes: HashSet<Uuid> = new_node_list.iter().copied().collect();
    let new_physical: HashSet<Uuid> = resolve_physical_node_ids(&state, &new_node_list)
        .await?
        .into_iter()
        .collect();

    let removed_physical: Vec<Uuid> = old_physical.difference(&new_physical).copied().collect();
    emit_user_deltas(
        &state,
        &removed_physical,
        "revoke",
        user_id,
        &proxy_username,
    )
    .await?;

    if proxy_active {
        let active_physical: Vec<Uuid> = new_physical.iter().copied().collect();
        emit_user_deltas(&state, &active_physical, "upsert", user_id, &proxy_username).await?;
    }

    let changed_nodes: Vec<Uuid> = old_nodes
        .symmetric_difference(&new_nodes)
        .copied()
        .collect();
    bump_parent_configs_for_changed_logical_nodes(&state, &changed_nodes).await?;

    record_audit_log(
        &state,
        admin.id,
        "user.grants.replace",
        "user",
        Some(&user_id.to_string()),
        json!({ "node_ids": req.node_ids, "group_ids": req.group_ids }),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Generates a fresh subscription token for `target_user_id` and records an audit event.
async fn reset_user_sub_token_inner(
    state: &AppState,
    actor_user_id: Uuid,
    audit_action: &str,
    target_user_id: Uuid,
) -> AppResult<String> {
    let new_token = generate_random_token(24);
    let res = sqlx::query(
        "UPDATE users SET sub_token = $2, updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL",
    )
    .bind(target_user_id)
    .bind(&new_token)
    .execute(&state.db)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("user not found".to_owned()));
    }

    record_audit_log(
        state,
        actor_user_id,
        audit_action,
        "user",
        Some(&target_user_id.to_string()),
        json!({}),
    )
    .await?;

    Ok(new_token)
}

/// `POST /api/v1/users/{id}/reset-sub-token`
pub async fn reset_user_sub_token(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(user_id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let new_token =
        reset_user_sub_token_inner(&state, admin.id, "user.sub_token.reset", user_id).await?;
    Ok(Json(json!({ "sub_token": new_token })))
}

/// Resolves an optional kick node while preserving logical-node boundaries.
async fn resolve_kick_node_scope(
    state: &AppState,
    user_id: Uuid,
    requested_node_id: Option<Uuid>,
) -> AppResult<(Vec<Uuid>, bool)> {
    if let Some(target_id) = requested_node_id {
        let (parent_id, is_physical): (Option<Uuid>, bool) = sqlx::query_as(
            "SELECT parent_node_id, parent_node_id IS NULL FROM nodes WHERE id = $1",
        )
        .bind(target_id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| AppError::NotFound("node not found".to_owned()))?;

        if let Some(parent_id) = parent_id {
            let requested_grants = [target_id, parent_id];
            let granted: bool = sqlx::query_scalar(
                r"
                SELECT EXISTS (
                    SELECT 1 FROM user_node_grants WHERE user_id = $1 AND node_id = ANY($2)
                    UNION ALL
                    SELECT 1 FROM user_node_group_grants ungg
                    JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
                    WHERE ungg.user_id = $1 AND ngm.node_id = ANY($2)
                )
                ",
            )
            .bind(user_id)
            .bind(&requested_grants[..])
            .fetch_one(&state.db)
            .await?;
            if !granted {
                return Err(AppError::Forbidden(
                    "user is not granted access to this node".to_owned(),
                ));
            }
        }
        return Ok((vec![target_id], is_physical));
    }

    Ok((list_user_granted_node_ids(state, user_id).await?, true))
}

/// Removes the kicked user's live-session rows only within the selected node and IP scope.
async fn clear_kicked_user_sessions(
    state: &AppState,
    user_id: Uuid,
    node_ids: &[Uuid],
    target_ips: &[String],
) -> AppResult<()> {
    if node_ids.is_empty() {
        return Ok(());
    }
    if target_ips.is_empty() {
        sqlx::query("DELETE FROM user_node_sessions WHERE user_id = $1 AND node_id = ANY($2)")
            .bind(user_id)
            .bind(node_ids)
            .execute(&state.db)
            .await?;
    } else {
        sqlx::query(
            "DELETE FROM user_node_sessions WHERE user_id = $1 AND node_id = ANY($2) AND client_ip = ANY($3)",
        )
        .bind(user_id)
        .bind(node_ids)
        .bind(target_ips)
        .execute(&state.db)
        .await?;
    }
    Ok(())
}

/// Strictly normalizes an administrative client IP filter, rejecting hostnames and malformed values.
fn normalize_kick_client_ip(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let unbracketed = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    let without_zone = unbracketed.split('%').next().unwrap_or(unbracketed);
    let ip = without_zone.parse::<IpAddr>().ok()?;
    Some(match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => v6
            .to_ipv4_mapped()
            .map_or_else(|| v6.to_string(), |v4| v4.to_string()),
    })
}

/// Optional filter payload for `POST /api/v1/users/{id}/kick`.
#[derive(Debug, Default, Deserialize)]
pub struct KickUserRequest {
    /// Optional logical or physical node UUID to target.
    pub node_id: Option<Uuid>,
    /// Optional client source IP to disconnect.
    pub client_ip: Option<String>,
}

/// Active per-node client session row returned by `GET /api/v1/users/{id}/sessions`.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct UserSessionDto {
    /// Logical or physical node UUID where the client connection entered.
    pub node_id: Uuid,
    /// Node display name.
    pub node_name: String,
    /// ISO 3166-1 alpha-2 region code.
    pub node_region: String,
    /// Concrete node location description.
    pub node_location: String,
    /// Normalized client source IP.
    pub client_ip: String,
    /// Active connection count.
    pub connection_count: i32,
    /// First observed timestamp.
    pub first_seen_at: DateTime<Utc>,
    /// Most recent heartbeat timestamp.
    pub last_seen_at: DateTime<Utc>,
}

/// Loads live device IP sessions across online nodes for `user_id`.
async fn fetch_user_active_sessions(
    state: &AppState,
    user_id: Uuid,
) -> AppResult<Vec<UserSessionDto>> {
    let rows = sqlx::query_as::<_, UserSessionDto>(
        r"
        SELECT
            s.node_id,
            n.name AS node_name,
            n.region AS node_region,
            n.location AS node_location,
            s.client_ip,
            s.connection_count,
            s.first_seen_at,
            s.last_seen_at
        FROM user_node_sessions s
        JOIN nodes n ON n.id = s.node_id
        WHERE s.user_id = $1
          AND n.status = 'online'
          AND s.connection_count > 0
          AND s.last_seen_at >= NOW() - INTERVAL '90 seconds'
        ORDER BY s.connection_count DESC, s.last_seen_at DESC, s.client_ip ASC
        ",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(rows)
}

/// Parses an optional JSON kick request body (empty body yields default unfiltered request).
fn parse_kick_request(body: &[u8]) -> AppResult<KickUserRequest> {
    if body.is_empty() {
        Ok(KickUserRequest::default())
    } else {
        serde_json::from_slice(body)
            .map_err(|e| AppError::BadRequest(format!("invalid kick payload: {e}")))
    }
}

/// Dispatches scoped kick commands, clears session rows, and logs the action.
async fn execute_user_kick(
    state: &AppState,
    actor_user_id: Uuid,
    audit_action: &str,
    target_user_id: Uuid,
    proxy_username: &str,
    req: &KickUserRequest,
) -> AppResult<usize> {
    let (requested_nodes, include_physical_children) =
        resolve_kick_node_scope(state, target_user_id, req.node_id).await?;
    let session_node_ids =
        load_kick_session_node_ids(state, &requested_nodes, include_physical_children).await?;

    let target_ips: Vec<String> = match req.client_ip.as_deref().map(str::trim) {
        Some(raw) if !raw.is_empty() => vec![normalize_kick_client_ip(raw).ok_or_else(|| {
            AppError::BadRequest("client_ip must be a valid IP address".to_owned())
        })?],
        _ => Vec::new(),
    };

    let dispatched_nodes = dispatch_scoped_user_kick(
        state,
        proxy_username,
        &requested_nodes,
        &target_ips,
        include_physical_children,
    )
    .await?;

    clear_kicked_user_sessions(state, target_user_id, &session_node_ids, &target_ips).await?;

    record_audit_log(
        state,
        actor_user_id,
        audit_action,
        "user",
        Some(&target_user_id.to_string()),
        json!({
            "requested_node_ids": requested_nodes,
            "dispatched_nodes": dispatched_nodes,
            "target_ips": target_ips
        }),
    )
    .await?;

    Ok(dispatched_nodes)
}

/// `GET /api/v1/users/{id}/sessions` - lists active device IPs and connection counts per node.
pub async fn list_user_sessions(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Path(user_id): Path<Uuid>,
) -> AppResult<Json<Vec<UserSessionDto>>> {
    let exists: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL)",
    )
    .bind(user_id)
    .fetch_one(&state.db)
    .await?;
    if !exists {
        return Err(AppError::NotFound("user not found".to_owned()));
    }

    Ok(Json(fetch_user_active_sessions(&state, user_id).await?))
}

/// `POST /api/v1/users/{id}/kick` - kicks user's live proxy connections across granted nodes (optionally filtered by node/IP).
pub async fn kick_user_connections(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(user_id): Path<Uuid>,
    body: axum::body::Bytes,
) -> AppResult<Json<Value>> {
    let req = parse_kick_request(&body)?;
    let proxy_username: String =
        sqlx::query_scalar("SELECT proxy_username FROM users WHERE id = $1 AND deleted_at IS NULL")
            .bind(user_id)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::NotFound("user not found".to_owned()))?;

    let dispatched_nodes = execute_user_kick(
        &state,
        admin.id,
        "user.kick",
        user_id,
        &proxy_username,
        &req,
    )
    .await?;

    Ok(Json(json!({ "dispatched_nodes": dispatched_nodes })))
}

/// `DELETE /api/v1/users/{id}` - soft-deletes a user account, revokes node access, and preserves traffic history.
pub async fn delete_user(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(user_id): Path<Uuid>,
) -> AppResult<StatusCode> {
    if admin.id == user_id {
        return Err(AppError::BadRequest(
            "cannot delete your own admin account".to_owned(),
        ));
    }

    let proxy_username: String =
        sqlx::query_scalar("SELECT proxy_username FROM users WHERE id = $1 AND deleted_at IS NULL")
            .bind(user_id)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::NotFound("user not found".to_owned()))?;

    let granted_nodes = list_user_granted_node_ids(&state, user_id).await?;

    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM user_sessions WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM user_node_sessions WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM user_node_grants WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM user_node_group_grants WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    let res = sqlx::query(
        r"
        UPDATE users
        SET deleted_at = NOW(),
            proxy_enabled = FALSE,
            panel_status = 'disabled',
            updated_at = NOW()
        WHERE id = $1 AND deleted_at IS NULL
        ",
    )
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::NotFound("user not found".to_owned()));
    }
    tx.commit().await?;

    emit_user_deltas(&state, &granted_nodes, "revoke", user_id, &proxy_username).await?;
    dispatch_scoped_user_kick(&state, &proxy_username, &granted_nodes, &[], true).await?;

    record_audit_log(
        &state,
        admin.id,
        "user.delete",
        "user",
        Some(&user_id.to_string()),
        json!({ "proxy_username": proxy_username, "soft_delete": true }),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Request payload for `POST /api/v1/users/batch`.
#[derive(Debug, Deserialize)]
pub struct BatchUsersRequest {
    /// Target user UUIDs.
    pub user_ids: Vec<Uuid>,
    /// Batch action (`set_account_type`, `enable_proxy`, `disable_proxy`, or `delete`).
    pub action: String,
    /// Target account type when `action == "set_account_type"`.
    pub account_type: Option<String>,
}

/// Response payload for `POST /api/v1/users/batch`.
#[derive(Debug, Serialize)]
pub struct BatchUsersResponse {
    /// Number of affected user records.
    pub affected_count: usize,
    /// Number of distinct physical nodes notified.
    pub notified_nodes: usize,
}

/// Records batched `node_user_deltas` and emits at most one SSE `UserDeltaAvailable` / `ConfigChanged` per physical node.
async fn emit_bulk_user_deltas(
    state: &AppState,
    per_user_granted_nodes: &[(Uuid, String, Vec<Uuid>)],
    op: &str,
) -> AppResult<usize> {
    let mut node_cache: HashMap<Uuid, (Uuid, bool)> = HashMap::new();
    let mut per_physical_entries: HashMap<Uuid, (bool, Vec<(Uuid, String)>)> = HashMap::new();

    for (user_id, proxy_username, granted_nodes) in per_user_granted_nodes {
        let mut seen_for_user: HashSet<Uuid> = HashSet::new();
        for &node_id in granted_nodes {
            let (target_id, is_logical) = if let Some(&cached) = node_cache.get(&node_id) {
                cached
            } else {
                let resolved: (Uuid, bool) = sqlx::query_as(
                    "SELECT COALESCE(parent_node_id, id), (parent_node_id IS NOT NULL) FROM nodes WHERE id = $1",
                )
                .bind(node_id)
                .fetch_optional(&state.db)
                .await?
                .unwrap_or((node_id, false));
                node_cache.insert(node_id, resolved);
                resolved
            };
            if !seen_for_user.insert(target_id) {
                continue;
            }
            let entry = per_physical_entries
                .entry(target_id)
                .or_insert_with(|| (false, Vec::new()));
            entry.0 |= is_logical;
            entry.1.push((*user_id, proxy_username.clone()));
        }
    }

    let mut sse_events: Vec<(Uuid, i64, Option<i64>)> =
        Vec::with_capacity(per_physical_entries.len());

    let mut tx = state.db.begin().await?;
    for (physical_id, (has_logical, users)) in per_physical_entries {
        if users.is_empty() {
            continue;
        }
        let delta_len = i64::try_from(users.len()).unwrap_or(1);
        let max_rev: i64 = sqlx::query_scalar(
            "UPDATE nodes SET user_revision = user_revision + $2, updated_at = NOW() WHERE id = $1 RETURNING user_revision",
        )
        .bind(physical_id)
        .bind(delta_len)
        .fetch_one(&mut *tx)
        .await?;

        let start_rev = max_rev.saturating_sub(delta_len).saturating_add(1);
        let mut revs = Vec::with_capacity(users.len());
        let mut uids = Vec::with_capacity(users.len());
        let mut names = Vec::with_capacity(users.len());
        for (idx, (uid, name)) in users.into_iter().enumerate() {
            let offset = i64::try_from(idx).unwrap_or(0);
            revs.push(start_rev.saturating_add(offset));
            uids.push(uid);
            names.push(name);
        }

        sqlx::query(
            r"
            INSERT INTO node_user_deltas (node_id, rev, op, user_id, proxy_username)
            SELECT $1, v.rev, $2, v.uid, v.uname
            FROM UNNEST($3::bigint[], $4::uuid[], $5::text[]) AS v(rev, uid, uname)
            ",
        )
        .bind(physical_id)
        .bind(op)
        .bind(&revs)
        .bind(&uids)
        .bind(&names)
        .execute(&mut *tx)
        .await?;

        let cfg_rev = if has_logical {
            let rev: i64 = sqlx::query_scalar(
                "UPDATE nodes SET config_revision = config_revision + 1 WHERE id = $1 RETURNING config_revision",
            )
            .bind(physical_id)
            .fetch_one(&mut *tx)
            .await?;
            Some(rev)
        } else {
            None
        };

        sse_events.push((physical_id, max_rev, cfg_rev));
    }
    tx.commit().await?;

    let notified = sse_events.len();
    for (physical_id, user_rev, cfg_rev) in sse_events {
        state.push_node_event(
            physical_id,
            NodeSseEvent::UserDeltaAvailable {
                user_revision: user_rev,
            },
        );
        if let Some(config_revision) = cfg_rev {
            state.push_node_event(physical_id, NodeSseEvent::ConfigChanged { config_revision });
        }
    }

    Ok(notified)
}

/// Dispatches `kick_user` commands for multiple users across their granted physical nodes.
async fn kick_bulk_users(
    state: &AppState,
    user_grants: &[(Uuid, String, Vec<Uuid>)],
) -> AppResult<()> {
    for (_, proxy_username, granted_nodes) in user_grants {
        dispatch_scoped_user_kick(state, proxy_username, granted_nodes, &[], true).await?;
    }
    Ok(())
}

/// `POST /api/v1/users/batch` - applies a bulk action across selected users with coalesced node notifications.
pub async fn batch_users_action(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<BatchUsersRequest>,
) -> AppResult<Json<BatchUsersResponse>> {
    let mut seen = HashSet::new();
    let user_ids: Vec<Uuid> = req
        .user_ids
        .into_iter()
        .filter(|id| seen.insert(*id))
        .collect();
    if user_ids.is_empty() {
        return Err(AppError::BadRequest("user_ids cannot be empty".to_owned()));
    }

    let resp = match req.action.as_str() {
        "set_account_type" => {
            batch_set_account_type(&state, admin.id, &user_ids, req.account_type.as_deref()).await?
        }
        "enable_proxy" => batch_toggle_proxy(&state, admin.id, &user_ids, true).await?,
        "disable_proxy" => batch_toggle_proxy(&state, admin.id, &user_ids, false).await?,
        "delete" => batch_delete_users(&state, admin.id, &user_ids).await?,
        _ => {
            return Err(AppError::BadRequest(
                "action must be 'set_account_type', 'enable_proxy', 'disable_proxy', or 'delete'"
                    .to_owned(),
            ));
        }
    };

    Ok(Json(resp))
}

/// Switches `account_type` across multiple users without disturbing proxy nodes.
async fn batch_set_account_type(
    state: &AppState,
    admin_id: Uuid,
    user_ids: &[Uuid],
    raw_type: Option<&str>,
) -> AppResult<BatchUsersResponse> {
    let account_type = match raw_type {
        Some("user") => "user",
        Some("relay") => "relay",
        _ => {
            return Err(AppError::BadRequest(
                "account_type must be 'user' or 'relay'".to_owned(),
            ));
        }
    };
    let res = sqlx::query(
        "UPDATE users SET account_type = $2, updated_at = NOW() WHERE id = ANY($1) AND deleted_at IS NULL",
    )
    .bind(user_ids)
    .bind(account_type)
    .execute(&state.db)
    .await?;
    let affected_count = usize::try_from(res.rows_affected()).unwrap_or(0);

    record_audit_log(
        state,
        admin_id,
        "user.batch.set_account_type",
        "user",
        None,
        json!({ "user_ids": user_ids, "account_type": account_type, "affected_count": affected_count }),
    )
    .await?;

    Ok(BatchUsersResponse {
        affected_count,
        notified_nodes: 0,
    })
}

/// Enables or disables proxy access across multiple users with coalesced per-node deltas.
async fn batch_toggle_proxy(
    state: &AppState,
    admin_id: Uuid,
    user_ids: &[Uuid],
    enabling: bool,
) -> AppResult<BatchUsersResponse> {
    let rows: Vec<(Uuid, String)> = if enabling {
        sqlx::query_as(
            r"
            UPDATE users
            SET proxy_enabled = TRUE, panel_status = 'active', updated_at = NOW()
            WHERE id = ANY($1) AND deleted_at IS NULL
            RETURNING id, proxy_username
            ",
        )
        .bind(user_ids)
        .fetch_all(&state.db)
        .await?
    } else {
        sqlx::query_as(
            r"
            UPDATE users
            SET proxy_enabled = FALSE, updated_at = NOW()
            WHERE id = ANY($1) AND deleted_at IS NULL
            RETURNING id, proxy_username
            ",
        )
        .bind(user_ids)
        .fetch_all(&state.db)
        .await?
    };

    let mut user_grants = Vec::with_capacity(rows.len());
    for (uid, uname) in &rows {
        let granted = list_user_granted_node_ids(state, *uid).await?;
        user_grants.push((*uid, uname.clone(), granted));
    }

    let op = if enabling { "upsert" } else { "revoke" };
    let notified_nodes = emit_bulk_user_deltas(state, &user_grants, op).await?;

    if !enabling && !rows.is_empty() {
        sqlx::query("DELETE FROM user_node_sessions WHERE user_id = ANY($1)")
            .bind(user_ids)
            .execute(&state.db)
            .await?;
        kick_bulk_users(state, &user_grants).await?;
    }

    let affected_count = rows.len();
    record_audit_log(
        state,
        admin_id,
        if enabling {
            "user.batch.enable_proxy"
        } else {
            "user.batch.disable_proxy"
        },
        "user",
        None,
        json!({ "user_ids": user_ids, "affected_count": affected_count, "notified_nodes": notified_nodes }),
    )
    .await?;

    Ok(BatchUsersResponse {
        affected_count,
        notified_nodes,
    })
}

/// Soft-deletes multiple users in one transaction and emits coalesced revocations + kicks.
async fn batch_delete_users(
    state: &AppState,
    admin_id: Uuid,
    user_ids: &[Uuid],
) -> AppResult<BatchUsersResponse> {
    if user_ids.contains(&admin_id) {
        return Err(AppError::BadRequest(
            "cannot delete your own admin account".to_owned(),
        ));
    }

    let rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, proxy_username FROM users WHERE id = ANY($1) AND deleted_at IS NULL",
    )
    .bind(user_ids)
    .fetch_all(&state.db)
    .await?;

    let mut user_grants = Vec::with_capacity(rows.len());
    for (uid, uname) in &rows {
        let granted = list_user_granted_node_ids(state, *uid).await?;
        user_grants.push((*uid, uname.clone(), granted));
    }

    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM user_sessions WHERE user_id = ANY($1)")
        .bind(user_ids)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM user_node_sessions WHERE user_id = ANY($1)")
        .bind(user_ids)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM user_node_grants WHERE user_id = ANY($1)")
        .bind(user_ids)
        .execute(&mut *tx)
        .await?;
    sqlx::query("DELETE FROM user_node_group_grants WHERE user_id = ANY($1)")
        .bind(user_ids)
        .execute(&mut *tx)
        .await?;
    let res = sqlx::query(
        r"
        UPDATE users
        SET deleted_at = NOW(),
            proxy_enabled = FALSE,
            panel_status = 'disabled',
            updated_at = NOW()
        WHERE id = ANY($1) AND deleted_at IS NULL
        ",
    )
    .bind(user_ids)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let notified_nodes = emit_bulk_user_deltas(state, &user_grants, "revoke").await?;
    kick_bulk_users(state, &user_grants).await?;

    let affected_count = usize::try_from(res.rows_affected()).unwrap_or(0);
    record_audit_log(
        state,
        admin_id,
        "user.batch.delete",
        "user",
        None,
        json!({ "user_ids": user_ids, "affected_count": affected_count, "notified_nodes": notified_nodes }),
    )
    .await?;

    Ok(BatchUsersResponse {
        affected_count,
        notified_nodes,
    })
}

// ---------------------------------------------------------------------------
// 3D Monthly Analytics & Audit Logs
// ---------------------------------------------------------------------------

/// Overview KPIs for `GET /api/v1/analytics/overview`.
#[derive(Debug, Serialize)]
pub struct AnalyticsOverviewDto {
    /// Selected calendar month (`YYYY-MM-01`).
    pub stat_month: NaiveDate,
    /// Total monthly uplink bytes across all nodes.
    pub total_uplink_bytes: i64,
    /// Total monthly downlink bytes across all nodes.
    pub total_downlink_bytes: i64,
    /// Online node count.
    pub online_nodes: i64,
    /// Total node count.
    pub total_nodes: i64,
    /// Total active proxy-enabled users.
    pub active_proxy_users: i64,
    /// Pending approval users (`proxy_enabled = FALSE`).
    pub pending_approval_users: i64,
    /// Current aggregate active connections across online nodes.
    pub live_connections: i64,
}

/// `GET /api/v1/analytics/overview`
pub async fn get_analytics_overview(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<MonthQuery>,
) -> AppResult<Json<AnalyticsOverviewDto>> {
    let stat_month = parse_stat_month(query.month.as_deref(), state.stats_tz)?;

    let (total_uplink_bytes, total_downlink_bytes) = sqlx::query_as::<_, (i64, i64)>(
        r"
        SELECT
            COALESCE(SUM(umt.uplink_bytes), 0)::bigint,
            COALESCE(SUM(umt.downlink_bytes), 0)::bigint
        FROM user_monthly_traffic umt
        JOIN users u ON u.id = umt.user_id
        WHERE umt.stat_month = $1
          AND u.account_type = 'user'
        ",
    )
    .bind(stat_month)
    .fetch_one(&state.db)
    .await?;

    let (online_nodes, total_nodes, live_connections) = sqlx::query_as::<_, (i64, i64, i64)>(
        r"
        SELECT
            COUNT(*) FILTER (WHERE status = 'online')::bigint,
            COUNT(*)::bigint,
            COALESCE(SUM(active_connections) FILTER (WHERE status = 'online'), 0)::bigint
        FROM nodes
        ",
    )
    .fetch_one(&state.db)
    .await?;

    let (active_proxy_users, pending_approval_users) = sqlx::query_as::<_, (i64, i64)>(
        r"
        SELECT
            COUNT(*) FILTER (WHERE proxy_enabled = TRUE AND panel_status = 'active' AND account_type = 'user')::bigint,
            COUNT(*) FILTER (WHERE proxy_enabled = FALSE AND panel_status = 'active' AND role = 'user' AND account_type = 'user')::bigint
        FROM users
        WHERE deleted_at IS NULL
        ",
    )
    .fetch_one(&state.db)
    .await?;

    Ok(Json(AnalyticsOverviewDto {
        stat_month,
        total_uplink_bytes,
        total_downlink_bytes,
        online_nodes,
        total_nodes,
        active_proxy_users,
        pending_approval_users,
        live_connections,
    }))
}

/// Monthly user traffic row.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct UserMonthlyTrafficDto {
    /// User UUID.
    pub user_id: Uuid,
    /// Display name.
    pub display_name: String,
    /// Optional OIDC email address.
    pub email: Option<String>,
    /// Optional OIDC avatar URL.
    pub avatar_url: Option<String>,
    /// Immutable proxy username.
    pub proxy_username: String,
    /// Whether this user has been soft-deleted (retained for historical traffic accounting).
    pub is_deleted: bool,
    /// Monthly uplink bytes.
    pub uplink_bytes: i64,
    /// Monthly downlink bytes.
    pub downlink_bytes: i64,
    /// Peak uplink bps.
    pub peak_uplink_bps: i64,
    /// Peak downlink bps.
    pub peak_downlink_bps: i64,
    /// Amortized monthly fixed machine fee for this user.
    pub fixed_fee: f64,
    /// Total monthly consumption cost across all nodes (traffic + fixed fees).
    pub total_cost: f64,
    /// Billing currency code (`"CNY"`).
    pub currency: String,
}

/// `GET /api/v1/analytics/users`
pub async fn get_analytics_users(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<MonthQuery>,
) -> AppResult<Json<Vec<UserMonthlyTrafficDto>>> {
    let stat_month = parse_stat_month(query.month.as_deref(), state.stats_tz)?;
    let rows = sqlx::query_as::<_, UserMonthlyTrafficDto>(
        r"
        WITH all_grants AS (
            SELECT user_id, node_id FROM user_node_grants
            UNION
            SELECT g.user_id, ngm.node_id
            FROM user_node_group_grants g
            JOIN node_group_members ngm ON ngm.group_id = g.group_id
        ),
        machine_grants AS (
            SELECT DISTINCT ag.user_id, COALESCE(n.parent_node_id, n.id) AS machine_id
            FROM all_grants ag
            JOIN nodes n ON n.id = ag.node_id
            JOIN users u ON u.id = ag.user_id AND u.account_type = 'user'
        ),
        logical_grants AS (
            SELECT DISTINCT ag.user_id, n.id AS node_id, n.fixed_fee_monthly
            FROM all_grants ag
            JOIN nodes n ON n.id = ag.node_id
                AND n.parent_node_id IS NOT NULL
                AND n.fixed_fee_monthly > 0
            JOIN users u ON u.id = ag.user_id AND u.account_type = 'user'
        ),
        active AS (
            SELECT user_id FROM user_monthly_traffic
            WHERE stat_month = $1 AND uplink_bytes + downlink_bytes > 0
        ),
        payer_counts AS (
            SELECT mg.machine_id, COUNT(DISTINCT mg.user_id)::bigint AS cnt
            FROM machine_grants mg
            JOIN active a ON a.user_id = mg.user_id
            GROUP BY mg.machine_id
        ),
        logical_counts AS (
            SELECT lg.node_id, COUNT(DISTINCT lg.user_id)::bigint AS cnt
            FROM logical_grants lg
            JOIN active a ON a.user_id = lg.user_id
            GROUP BY lg.node_id
        ),
        fees AS (
            SELECT user_id, COALESCE(SUM(share), 0.0)::double precision AS fixed_fee
            FROM (
                SELECT mg.user_id, n.fixed_fee_monthly / NULLIF(pc.cnt, 0) AS share
                FROM machine_grants mg
                JOIN payer_counts pc ON pc.machine_id = mg.machine_id
                JOIN nodes n ON n.id = mg.machine_id
                JOIN active a ON a.user_id = mg.user_id
                UNION ALL
                SELECT lg.user_id, lg.fixed_fee_monthly / NULLIF(lc.cnt, 0) AS share
                FROM logical_grants lg
                JOIN logical_counts lc ON lc.node_id = lg.node_id
                JOIN active a ON a.user_id = lg.user_id
            ) shares
            GROUP BY user_id
        )
        SELECT
            u.id AS user_id, u.display_name, u.email, u.avatar_url, u.proxy_username,
            (u.deleted_at IS NOT NULL) AS is_deleted,
            COALESCE(t.uplink_bytes, 0) AS uplink_bytes,
            COALESCE(t.downlink_bytes, 0) AS downlink_bytes,
            COALESCE(t.peak_uplink_bps, 0) AS peak_uplink_bps,
            COALESCE(t.peak_downlink_bps, 0) AS peak_downlink_bps,
            COALESCE(f.fixed_fee, 0.0)::double precision AS fixed_fee,
            (COALESCE(c.total_cost, 0.0) + COALESCE(f.fixed_fee, 0.0))::double precision AS total_cost,
            $2::text AS currency
        FROM users u
        LEFT JOIN user_monthly_traffic t ON t.user_id = u.id AND t.stat_month = $1
        LEFT JOIN (
            SELECT
                unm.user_id,
                COALESCE(SUM(((unm.uplink_bytes + unm.downlink_bytes)::double precision / 1000000000.0) * n.price_per_gb), 0.0) AS total_cost
            FROM user_node_monthly_traffic unm
            JOIN nodes n ON n.id = unm.node_id
            WHERE unm.stat_month = $1
            GROUP BY unm.user_id
        ) c ON c.user_id = u.id
        LEFT JOIN fees f ON f.user_id = u.id
        WHERE u.account_type = 'user'
          AND (u.deleted_at IS NULL OR (COALESCE(t.uplink_bytes, 0) + COALESCE(t.downlink_bytes, 0)) > 0)
        ORDER BY (COALESCE(t.uplink_bytes, 0) + COALESCE(t.downlink_bytes, 0)) DESC
        ",
    )
    .bind(stat_month)
    .bind(DEFAULT_BILLING_CURRENCY)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

/// Monthly node traffic row.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct NodeMonthlyTrafficDto {
    /// Node UUID.
    pub node_id: Uuid,
    /// Node name.
    pub node_name: String,
    /// Region code.
    pub region: String,
    /// Concrete location description.
    pub location: String,
    /// Status.
    pub status: String,
    /// Monthly uplink bytes.
    pub uplink_bytes: i64,
    /// Monthly downlink bytes.
    pub downlink_bytes: i64,
    /// Peak uplink bps.
    pub peak_uplink_bps: i64,
    /// Peak downlink bps.
    pub peak_downlink_bps: i64,
}

/// `GET /api/v1/analytics/nodes`
pub async fn get_analytics_nodes(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<MonthQuery>,
) -> AppResult<Json<Vec<NodeMonthlyTrafficDto>>> {
    let stat_month = parse_stat_month(query.month.as_deref(), state.stats_tz)?;
    let rows = sqlx::query_as::<_, NodeMonthlyTrafficDto>(
        r"
        SELECT
            n.id AS node_id, n.name AS node_name, n.region, n.location, n.status,
            COALESCE(t.uplink_bytes, 0) AS uplink_bytes,
            COALESCE(t.downlink_bytes, 0) AS downlink_bytes,
            COALESCE(t.peak_uplink_bps, 0) AS peak_uplink_bps,
            COALESCE(t.peak_downlink_bps, 0) AS peak_downlink_bps
        FROM nodes n
        LEFT JOIN node_monthly_traffic t ON t.node_id = n.id AND t.stat_month = $1
        ORDER BY (COALESCE(t.uplink_bytes, 0) + COALESCE(t.downlink_bytes, 0)) DESC
        ",
    )
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

/// User × Node 3D matrix cell DTO.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct UserNodeMatrixDto {
    /// User UUID.
    pub user_id: Uuid,
    /// User display name.
    pub display_name: String,
    /// Proxy username.
    pub proxy_username: String,
    /// Whether this user has been soft-deleted.
    pub is_deleted: bool,
    /// Node UUID.
    pub node_id: Uuid,
    /// Node name.
    pub node_name: String,
    /// Monthly uplink bytes.
    pub uplink_bytes: i64,
    /// Monthly downlink bytes.
    pub downlink_bytes: i64,
    /// Peak uplink bps.
    pub peak_uplink_bps: i64,
    /// Peak downlink bps.
    pub peak_downlink_bps: i64,
}

/// `GET /api/v1/analytics/matrix`
pub async fn get_analytics_matrix(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<MonthQuery>,
) -> AppResult<Json<Vec<UserNodeMatrixDto>>> {
    let stat_month = parse_stat_month(query.month.as_deref(), state.stats_tz)?;
    let rows = sqlx::query_as::<_, UserNodeMatrixDto>(
        r"
        SELECT
            m.user_id, u.display_name, u.proxy_username,
            (u.deleted_at IS NOT NULL) AS is_deleted,
            m.node_id, n.name AS node_name,
            m.uplink_bytes, m.downlink_bytes,
            m.peak_uplink_bps, m.peak_downlink_bps
        FROM user_node_monthly_traffic m
        JOIN users u ON u.id = m.user_id
        JOIN nodes n ON n.id = m.node_id
        WHERE m.stat_month = $1
          AND u.account_type = 'user'
        ORDER BY (m.uplink_bytes + m.downlink_bytes) DESC
        ",
    )
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

/// Protocol breakdown DTO.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ProtocolMonthlyDto {
    /// Protocol name (`vless_reality`, `hysteria2`, `tuic`, `anytls`).
    pub protocol: String,
    /// Monthly uplink bytes.
    pub uplink_bytes: i64,
    /// Monthly downlink bytes.
    pub downlink_bytes: i64,
}

/// `GET /api/v1/analytics/protocols`
pub async fn get_analytics_protocols(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<MonthQuery>,
) -> AppResult<Json<Vec<ProtocolMonthlyDto>>> {
    let stat_month = parse_stat_month(query.month.as_deref(), state.stats_tz)?;
    let rows = sqlx::query_as::<_, ProtocolMonthlyDto>(
        r"
        SELECT
            protocol,
            COALESCE(SUM(uplink_bytes), 0)::bigint AS uplink_bytes,
            COALESCE(SUM(downlink_bytes), 0)::bigint AS downlink_bytes
        FROM node_inbound_monthly_traffic
        WHERE stat_month = $1
        GROUP BY protocol
        ORDER BY (SUM(uplink_bytes) + SUM(downlink_bytes)) DESC
        ",
    )
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

/// Query params for `GET /api/v1/analytics/timeseries`.
#[derive(Debug, Deserialize)]
pub struct TimeSeriesQuery {
    /// Lookback window in hours (default 24, max 720).
    #[serde(default = "default_hours")]
    pub hours: i64,
}

/// Default lookback window.
const fn default_hours() -> i64 {
    24
}

/// Hourly time-series bucket DTO.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct TimeSeriesBucketDto {
    /// Bucket timestamp (UTC).
    pub bucket: DateTime<Utc>,
    /// Total uplink bytes in this bucket.
    pub uplink_bytes: i64,
    /// Total downlink bytes in this bucket.
    pub downlink_bytes: i64,
}

/// `GET /api/v1/analytics/timeseries`
pub async fn get_analytics_timeseries(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<TimeSeriesQuery>,
) -> AppResult<Json<Vec<TimeSeriesBucketDto>>> {
    let hours = query.hours.clamp(1, 720);
    let rows = sqlx::query_as::<_, TimeSeriesBucketDto>(
        r"
        SELECT
            date_trunc('hour', r.time) AS bucket,
            COALESCE(SUM(r.uplink_bytes), 0)::bigint AS uplink_bytes,
            COALESCE(SUM(r.downlink_bytes), 0)::bigint AS downlink_bytes
        FROM traffic_samples_raw r
        JOIN users u ON u.id = r.user_id
        WHERE r.time >= NOW() - ($1 * INTERVAL '1 hour')
          AND u.account_type = 'user'
        GROUP BY bucket
        ORDER BY bucket ASC
        ",
    )
    .bind(hours)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

/// User metadata and monthly totals for `GET /api/v1/analytics/data-board`.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DataBoardUserDto {
    /// User UUID.
    pub user_id: Uuid,
    /// Display name.
    pub display_name: String,
    /// Optional OIDC email address.
    pub email: Option<String>,
    /// Optional OIDC avatar URL.
    pub avatar_url: Option<String>,
    /// Immutable proxy username.
    pub proxy_username: String,
    /// Whether this user has been soft-deleted.
    pub is_deleted: bool,
    /// Total monthly uplink bytes.
    pub total_uplink_bytes: i64,
    /// Total monthly downlink bytes.
    pub total_downlink_bytes: i64,
    /// Monthly peak uplink rate in bytes/sec.
    pub peak_uplink_bps: i64,
    /// Monthly peak downlink rate in bytes/sec.
    pub peak_downlink_bps: i64,
    /// Amortized monthly fixed machine fee for this user.
    #[sqlx(default)]
    pub fixed_fee: f64,
}

/// Node metadata and monthly totals for `GET /api/v1/analytics/data-board`.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DataBoardNodeDto {
    /// Node UUID.
    pub node_id: Uuid,
    /// Node display name.
    pub node_name: String,
    /// ISO 3166-1 alpha-2 region code.
    pub region: String,
    /// Concrete location description.
    pub location: String,
    /// Node liveness status (`online`, `offline`, `degraded`).
    pub status: String,
    /// Total monthly uplink bytes (global for admin, self-only for user).
    pub total_uplink_bytes: i64,
    /// Total monthly downlink bytes (global for admin, self-only for user).
    pub total_downlink_bytes: i64,
    /// Monthly peak uplink rate in bytes/sec.
    pub peak_uplink_bps: i64,
    /// Monthly peak downlink rate in bytes/sec.
    pub peak_downlink_bps: i64,
    /// Per-GB price in billing currency.
    pub price_per_gb: f64,
    /// Monthly fixed fee of the physical machine covering this node.
    pub fixed_fee_monthly: f64,
}

/// Sparse 3D hourly bucket `(bucket, user_id, node_id)` for `GET /api/v1/analytics/data-board`.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DataBoardPointDto {
    /// Bucket timestamp (UTC, truncated to hour).
    pub bucket: DateTime<Utc>,
    /// User UUID.
    pub user_id: Uuid,
    /// Node UUID.
    pub node_id: Uuid,
    /// Uplink bytes increment during this hour.
    pub uplink_bytes: i64,
    /// Downlink bytes increment during this hour.
    pub downlink_bytes: i64,
    /// Peak uplink rate in bytes/sec observed in this hour.
    pub peak_uplink_bps: i64,
    /// Peak downlink rate in bytes/sec observed in this hour.
    pub peak_downlink_bps: i64,
    /// Peak combined rate `MAX(uplink_bps + downlink_bps)` in bytes/sec observed in this hour.
    pub peak_total_bps: i64,
}

/// Monthly hourly 3D traffic & bandwidth response for `GET /api/v1/analytics/data-board`.
#[derive(Debug, Serialize)]
pub struct DataBoardTimeSeriesDto {
    /// Visibility scope (`"admin"` or `"self"`).
    pub scope: &'static str,
    /// Target calendar month (`YYYY-MM-01`).
    pub stat_month: NaiveDate,
    /// Inclusive UTC start of the calendar month in `[stats].timezone`.
    pub start_at: DateTime<Utc>,
    /// Exclusive UTC end of the calendar month in `[stats].timezone`.
    pub end_at: DateTime<Utc>,
    /// Whether the requesting user's proxy access is enabled.
    pub proxy_enabled: bool,
    /// Billing currency code (`"CNY"`).
    pub currency: &'static str,
    /// Visible users ordered by monthly total traffic descending.
    pub users: Vec<DataBoardUserDto>,
    /// Visible nodes ordered by monthly total traffic descending.
    pub nodes: Vec<DataBoardNodeDto>,
    /// Sparse hourly `(user, node)` buckets within `[start_at, end_at)`.
    pub points: Vec<DataBoardPointDto>,
}

/// Loads every user's amortized fixed machine fee for `stat_month`.
async fn load_monthly_fixed_fees(
    state: &AppState,
    stat_month: NaiveDate,
) -> AppResult<HashMap<Uuid, f64>> {
    let rows = sqlx::query_as::<_, (Uuid, f64)>(
        r"
        WITH all_grants AS (
            SELECT user_id, node_id FROM user_node_grants
            UNION
            SELECT g.user_id, ngm.node_id
            FROM user_node_group_grants g
            JOIN node_group_members ngm ON ngm.group_id = g.group_id
        ),
        machine_grants AS (
            SELECT DISTINCT ag.user_id, COALESCE(n.parent_node_id, n.id) AS machine_id
            FROM all_grants ag
            JOIN nodes n ON n.id = ag.node_id
            JOIN users u ON u.id = ag.user_id AND u.account_type = 'user'
        ),
        logical_grants AS (
            SELECT DISTINCT ag.user_id, n.id AS node_id, n.fixed_fee_monthly
            FROM all_grants ag
            JOIN nodes n ON n.id = ag.node_id
                AND n.parent_node_id IS NOT NULL
                AND n.fixed_fee_monthly > 0
            JOIN users u ON u.id = ag.user_id AND u.account_type = 'user'
        ),
        active AS (
            SELECT user_id FROM user_monthly_traffic
            WHERE stat_month = $1 AND uplink_bytes + downlink_bytes > 0
        ),
        payer_counts AS (
            SELECT mg.machine_id, COUNT(DISTINCT mg.user_id)::bigint AS cnt
            FROM machine_grants mg
            JOIN active a ON a.user_id = mg.user_id
            GROUP BY mg.machine_id
        ),
        logical_counts AS (
            SELECT lg.node_id, COUNT(DISTINCT lg.user_id)::bigint AS cnt
            FROM logical_grants lg
            JOIN active a ON a.user_id = lg.user_id
            GROUP BY lg.node_id
        )
        SELECT user_id, COALESCE(SUM(share), 0.0)::double precision AS fixed_fee
        FROM (
            SELECT mg.user_id, n.fixed_fee_monthly / NULLIF(pc.cnt, 0) AS share
            FROM machine_grants mg
            JOIN payer_counts pc ON pc.machine_id = mg.machine_id
            JOIN nodes n ON n.id = mg.machine_id
            JOIN active a ON a.user_id = mg.user_id
            UNION ALL
            SELECT lg.user_id, lg.fixed_fee_monthly / NULLIF(lc.cnt, 0) AS share
            FROM logical_grants lg
            JOIN logical_counts lc ON lc.node_id = lg.node_id
            JOIN active a ON a.user_id = lg.user_id
        ) shares
        GROUP BY user_id
        ",
    )
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;
    Ok(rows.into_iter().collect())
}

/// Loads full-cluster data board series for administrators.
async fn load_admin_data_board(
    state: &AppState,
    stat_month: NaiveDate,
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
) -> AppResult<(
    Vec<DataBoardUserDto>,
    Vec<DataBoardNodeDto>,
    Vec<DataBoardPointDto>,
)> {
    let users = sqlx::query_as::<_, DataBoardUserDto>(
        r"
        SELECT
            u.id AS user_id,
            u.display_name,
            u.email,
            u.avatar_url,
            u.proxy_username,
            (u.deleted_at IS NOT NULL) AS is_deleted,
            COALESCE(t.uplink_bytes, 0)::bigint AS total_uplink_bytes,
            COALESCE(t.downlink_bytes, 0)::bigint AS total_downlink_bytes,
            COALESCE(t.peak_uplink_bps, 0)::bigint AS peak_uplink_bps,
            COALESCE(t.peak_downlink_bps, 0)::bigint AS peak_downlink_bps
        FROM users u
        LEFT JOIN user_monthly_traffic t ON t.user_id = u.id AND t.stat_month = $1
        WHERE u.account_type = 'user'
          AND (u.deleted_at IS NULL OR (COALESCE(t.uplink_bytes, 0) + COALESCE(t.downlink_bytes, 0)) > 0)
        ORDER BY (COALESCE(t.uplink_bytes, 0) + COALESCE(t.downlink_bytes, 0)) DESC, u.display_name ASC
        ",
    )
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;

    let fees = load_monthly_fixed_fees(state, stat_month).await?;
    let mut users = users;
    for user in &mut users {
        user.fixed_fee = fees.get(&user.user_id).copied().unwrap_or(0.0);
    }

    let nodes = sqlx::query_as::<_, DataBoardNodeDto>(
        r"
        SELECT
            n.id AS node_id,
            n.name AS node_name,
            n.region,
            n.location,
            n.status,
            COALESCE(t.uplink_bytes, 0)::bigint AS total_uplink_bytes,
            COALESCE(t.downlink_bytes, 0)::bigint AS total_downlink_bytes,
            COALESCE(t.peak_uplink_bps, 0)::bigint AS peak_uplink_bps,
            COALESCE(t.peak_downlink_bps, 0)::bigint AS peak_downlink_bps,
            n.price_per_gb,
            n.fixed_fee_monthly
        FROM nodes n
        LEFT JOIN node_monthly_traffic t ON t.node_id = n.id AND t.stat_month = $1
        ORDER BY (COALESCE(t.uplink_bytes, 0) + COALESCE(t.downlink_bytes, 0)) DESC, n.name ASC
        ",
    )
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;

    let points = sqlx::query_as::<_, DataBoardPointDto>(
        r"
        SELECT
            date_trunc('hour', r.time) AS bucket,
            r.user_id,
            r.node_id,
            COALESCE(SUM(r.uplink_bytes), 0)::bigint AS uplink_bytes,
            COALESCE(SUM(r.downlink_bytes), 0)::bigint AS downlink_bytes,
            COALESCE(MAX(r.uplink_bps), 0)::bigint AS peak_uplink_bps,
            COALESCE(MAX(r.downlink_bps), 0)::bigint AS peak_downlink_bps,
            COALESCE(MAX(r.uplink_bps + r.downlink_bps), 0)::bigint AS peak_total_bps
        FROM traffic_samples_raw r
        JOIN users u ON u.id = r.user_id
        WHERE r.time >= $1
          AND r.time < $2
          AND u.account_type = 'user'
        GROUP BY bucket, r.user_id, r.node_id
        HAVING SUM(r.uplink_bytes) > 0 OR SUM(r.downlink_bytes) > 0
        ORDER BY bucket ASC, r.user_id ASC, r.node_id ASC
        ",
    )
    .bind(start_at)
    .bind(end_at)
    .fetch_all(&state.db)
    .await?;

    Ok((users, nodes, points))
}

/// Applies the self-scoped fixed-fee share after monthly totals are loaded.
async fn apply_self_fixed_fee(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
    users: &mut [DataBoardUserDto],
) -> AppResult<()> {
    let total_traffic = users.first().map_or(0, |u| {
        u.total_uplink_bytes
            .max(0)
            .saturating_add(u.total_downlink_bytes.max(0))
    });
    let fixed_fee = if total_traffic > 0 {
        let base: f64 = load_portal_machine_fees(state, user_id, stat_month)
            .await?
            .iter()
            .map(|fee| fee.amortized_fee)
            .sum();
        let logical: f64 = load_portal_logical_fees(state, user_id, stat_month)
            .await?
            .iter()
            .map(|fee| fee.amortized_fee)
            .sum();
        base + logical
    } else {
        0.0
    };
    if let Some(user) = users.first_mut() {
        user.fixed_fee = fixed_fee;
    }
    Ok(())
}

/// Loads strictly user-scoped data board series for a regular user.
async fn load_self_data_board(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
) -> AppResult<(
    Vec<DataBoardUserDto>,
    Vec<DataBoardNodeDto>,
    Vec<DataBoardPointDto>,
)> {
    let users = sqlx::query_as::<_, DataBoardUserDto>(
        r"
        SELECT
            u.id AS user_id,
            u.display_name,
            u.email,
            u.avatar_url,
            u.proxy_username,
            (u.deleted_at IS NOT NULL) AS is_deleted,
            COALESCE(t.uplink_bytes, 0)::bigint AS total_uplink_bytes,
            COALESCE(t.downlink_bytes, 0)::bigint AS total_downlink_bytes,
            COALESCE(t.peak_uplink_bps, 0)::bigint AS peak_uplink_bps,
            COALESCE(t.peak_downlink_bps, 0)::bigint AS peak_downlink_bps
        FROM users u
        LEFT JOIN user_monthly_traffic t ON t.user_id = u.id AND t.stat_month = $1
        WHERE u.id = $2
        ",
    )
    .bind(stat_month)
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;

    let mut users = users;
    apply_self_fixed_fee(state, user_id, stat_month, &mut users).await?;

    let nodes = sqlx::query_as::<_, DataBoardNodeDto>(
        r"
        SELECT
            n.id AS node_id,
            n.name AS node_name,
            n.region,
            n.location,
            n.status,
            COALESCE(unm.uplink_bytes, 0)::bigint AS total_uplink_bytes,
            COALESCE(unm.downlink_bytes, 0)::bigint AS total_downlink_bytes,
            COALESCE(unm.peak_uplink_bps, 0)::bigint AS peak_uplink_bps,
            COALESCE(unm.peak_downlink_bps, 0)::bigint AS peak_downlink_bps,
            n.price_per_gb,
            n.fixed_fee_monthly
        FROM nodes n
        LEFT JOIN user_node_monthly_traffic unm
            ON unm.node_id = n.id AND unm.user_id = $1 AND unm.stat_month = $2
        WHERE n.id IN (
            SELECT node_id FROM user_node_grants WHERE user_id = $1
            UNION
            SELECT ngm.node_id
            FROM user_node_group_grants ungg
            JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
            WHERE ungg.user_id = $1
            UNION
            SELECT node_id
            FROM user_node_monthly_traffic
            WHERE user_id = $1 AND stat_month = $2
        )
        ORDER BY (COALESCE(unm.uplink_bytes, 0) + COALESCE(unm.downlink_bytes, 0)) DESC, n.name ASC
        ",
    )
    .bind(user_id)
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;

    let points = sqlx::query_as::<_, DataBoardPointDto>(
        r"
        SELECT
            date_trunc('hour', r.time) AS bucket,
            r.user_id,
            r.node_id,
            COALESCE(SUM(r.uplink_bytes), 0)::bigint AS uplink_bytes,
            COALESCE(SUM(r.downlink_bytes), 0)::bigint AS downlink_bytes,
            COALESCE(MAX(r.uplink_bps), 0)::bigint AS peak_uplink_bps,
            COALESCE(MAX(r.downlink_bps), 0)::bigint AS peak_downlink_bps,
            COALESCE(MAX(r.uplink_bps + r.downlink_bps), 0)::bigint AS peak_total_bps
        FROM traffic_samples_raw r
        WHERE r.user_id = $3
          AND r.time >= $1
          AND r.time < $2
        GROUP BY bucket, r.user_id, r.node_id
        HAVING SUM(r.uplink_bytes) > 0 OR SUM(r.downlink_bytes) > 0
        ORDER BY bucket ASC, r.node_id ASC
        ",
    )
    .bind(start_at)
    .bind(end_at)
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;

    Ok((users, nodes, points))
}

/// Maps an authenticated user's role to the data board visibility scope.
#[must_use]
fn data_board_scope_for_role(role: &str) -> &'static str {
    if role == "admin" { "admin" } else { "self" }
}

/// `GET /api/v1/analytics/data-board` - returns role-scoped hourly traffic & bandwidth data.
pub async fn get_analytics_data_board(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Query(query): Query<MonthQuery>,
) -> AppResult<Json<DataBoardTimeSeriesDto>> {
    let stat_month = parse_stat_month(query.month.as_deref(), state.stats_tz)?;
    let (start_at, end_at) = month_utc_bounds(stat_month, state.stats_tz);
    let scope = data_board_scope_for_role(&user.role);

    let (users, nodes, points) = if scope == "admin" {
        load_admin_data_board(&state, stat_month, start_at, end_at).await?
    } else {
        load_self_data_board(&state, user.id, stat_month, start_at, end_at).await?
    };

    Ok(Json(DataBoardTimeSeriesDto {
        scope,
        stat_month,
        start_at,
        end_at,
        proxy_enabled: user.proxy_enabled,
        currency: DEFAULT_BILLING_CURRENCY,
        users,
        nodes,
        points,
    }))
}

/// Audit log row DTO.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AuditLogDto {
    /// Log UUID.
    pub id: Uuid,
    /// Actor user UUID.
    pub actor_user_id: Option<Uuid>,
    /// Actor display name.
    pub actor_name: Option<String>,
    /// Action name.
    pub action: String,
    /// Target type.
    pub target_type: String,
    /// Target ID string.
    pub target_id: Option<String>,
    /// Detail JSON.
    pub detail: Value,
    /// Creation timestamp.
    pub created_at: DateTime<Utc>,
}

/// `GET /api/v1/audit-logs`
pub async fn list_audit_logs(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
) -> AppResult<Json<Vec<AuditLogDto>>> {
    let rows = sqlx::query_as::<_, AuditLogDto>(
        r"
        SELECT
            a.id, a.actor_user_id, u.display_name AS actor_name,
            a.action, a.target_type, a.target_id, a.detail, a.created_at
        FROM audit_logs a
        LEFT JOIN users u ON u.id = a.actor_user_id
        ORDER BY a.created_at DESC
        LIMIT 200
        ",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(Json(rows))
}

// ---------------------------------------------------------------------------
// User Self-Service Portal
// ---------------------------------------------------------------------------

/// Portal summary DTO for authenticated end users.
#[derive(Debug, Serialize)]
pub struct PortalSummaryDto {
    /// Selected calendar month.
    pub stat_month: NaiveDate,
    /// Account type (`"user"` or `"relay"`).
    pub account_type: String,
    /// Whether proxy access is approved by admin.
    pub proxy_enabled: bool,
    /// Immutable proxy username.
    pub proxy_username: String,
    /// Configured simultaneous online device IP limit (`None` = unlimited).
    pub max_devices: Option<i32>,
    /// Configured simultaneous active connection limit (`None` = unlimited).
    pub max_connections: Option<i32>,
    /// Current deduplicated active device IPs across online nodes.
    pub active_devices: i64,
    /// Current active proxy connections across online nodes.
    pub active_connections: i64,
    /// Monthly uplink bytes for this user.
    pub uplink_bytes: i64,
    /// Monthly downlink bytes for this user.
    pub downlink_bytes: i64,
    /// Peak uplink bps.
    pub peak_uplink_bps: i64,
    /// Peak downlink bps.
    pub peak_downlink_bps: i64,
    /// Full subscription URL (`/sub/{token}`).
    pub subscription_url: String,
    /// Billing currency code (`"CNY"`).
    pub currency: &'static str,
    /// Total monthly traffic cost across all granted nodes (excludes fixed fees).
    pub traffic_cost: f64,
    /// Total monthly amortized fixed machine fees for this user.
    pub fixed_fee: f64,
    /// Total monthly consumption cost (traffic + fixed fees).
    pub total_cost: f64,
    /// Per-machine fixed-fee breakdown for this user.
    pub machine_fees: Vec<PortalMachineFeeDto>,
    /// Per-node monthly breakdown for this user.
    pub node_usage: Vec<PortalNodeUsageDto>,
}

/// Per-node usage row for a user.
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct PortalNodeUsageDto {
    /// Node UUID.
    pub node_id: Uuid,
    /// Node name.
    pub node_name: String,
    /// ISO 3166-1 alpha-2 region code.
    pub region: String,
    /// Concrete location description.
    pub location: String,
    /// Node status.
    pub status: String,
    /// Optional parent physical node UUID when this is a logical relay node.
    pub parent_node_id: Option<Uuid>,
    /// Optional parent physical node name when this is a logical relay node.
    pub parent_node_name: Option<String>,
    /// Monthly uplink bytes on this node.
    pub uplink_bytes: i64,
    /// Monthly downlink bytes on this node.
    pub downlink_bytes: i64,
    /// Monthly peak uplink bytes/sec observed on this node.
    pub peak_uplink_bps: i64,
    /// Monthly peak downlink bytes/sec observed on this node.
    pub peak_downlink_bps: i64,
    /// Current active device IPs for this user on this node.
    pub active_devices: i64,
    /// Current active connections for this user on this node.
    pub active_connections: i64,
    /// Per-GB price in billing currency.
    pub price_per_gb: f64,
    /// Physical machine UUID whose monthly fee covers this path.
    pub billing_machine_id: Uuid,
    /// Physical machine display name whose monthly fee covers this path.
    pub billing_machine_name: String,
    /// This node's own monthly fee (base for physical, add-on for logical).
    pub fixed_fee_monthly: f64,
    /// This node's amortized share of its own monthly fee.
    #[sqlx(default)]
    pub amortized_fixed_fee: f64,
}

/// Account limits and live session totals loaded for the user portal.
#[derive(Debug, sqlx::FromRow)]
struct PortalAccountSnapshot {
    /// Account type (`"user"` or `"relay"`).
    account_type: String,
    /// Configured simultaneous online device IP limit.
    max_devices: Option<i32>,
    /// Configured simultaneous active connection limit.
    max_connections: Option<i32>,
    /// Current deduplicated active device IPs across online nodes.
    active_devices: i64,
    /// Current active proxy connections across online nodes.
    active_connections: i64,
}

/// Formats a user's full `/sub/{token}` URL from `public_base_url`.
fn format_subscription_url(public_base_url: &str, sub_token: &str) -> String {
    format!("{}/sub/{sub_token}", public_base_url.trim_end_matches('/'))
}

/// Loads account type, configured limits, and global 90s active session totals for `user_id`.
async fn load_portal_account_snapshot(
    state: &AppState,
    user_id: Uuid,
) -> AppResult<PortalAccountSnapshot> {
    sqlx::query_as::<_, PortalAccountSnapshot>(
        r"
        SELECT
            u.account_type,
            u.max_devices,
            u.max_connections,
            COALESCE(sess.active_devices, 0) AS active_devices,
            COALESCE(sess.active_connections, 0) AS active_connections
        FROM users u
        LEFT JOIN (
            SELECT
                s.user_id,
                COUNT(DISTINCT NULLIF(s.client_ip, ''))::bigint AS active_devices,
                COALESCE(SUM(s.connection_count), 0)::bigint AS active_connections
            FROM user_node_sessions s
            JOIN nodes n ON n.id = s.node_id
            WHERE s.user_id = $1
              AND n.status = 'online'
              AND s.connection_count > 0
              AND s.last_seen_at >= NOW() - INTERVAL '90 seconds'
            GROUP BY s.user_id
        ) sess ON sess.user_id = u.id
        WHERE u.id = $1 AND u.deleted_at IS NULL
        ",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("user not found".to_owned()))
}

/// Loads per-node monthly usage and live sessions across all nodes granted to `user_id`.
async fn load_portal_node_usage(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<Vec<PortalNodeUsageDto>> {
    let rows = sqlx::query_as::<_, PortalNodeUsageDto>(
        r"
        SELECT
            n.id AS node_id,
            n.name AS node_name,
            n.region,
            n.location,
            n.status,
            n.parent_node_id,
            pn.name AS parent_node_name,
            COALESCE(unm.uplink_bytes, 0) AS uplink_bytes,
            COALESCE(unm.downlink_bytes, 0) AS downlink_bytes,
            COALESCE(unm.peak_uplink_bps, 0) AS peak_uplink_bps,
            COALESCE(unm.peak_downlink_bps, 0) AS peak_downlink_bps,
            COALESCE(ns.active_devices, 0) AS active_devices,
            COALESCE(ns.active_connections, 0) AS active_connections,
            n.price_per_gb,
            COALESCE(pn.id, n.id) AS billing_machine_id,
            COALESCE(pn.name, n.name) AS billing_machine_name,
            n.fixed_fee_monthly
        FROM nodes n
        LEFT JOIN nodes pn ON pn.id = n.parent_node_id
        LEFT JOIN user_node_monthly_traffic unm
            ON unm.node_id = n.id AND unm.user_id = $1 AND unm.stat_month = $2
        LEFT JOIN (
            SELECT
                s.node_id,
                COUNT(DISTINCT NULLIF(s.client_ip, ''))::bigint AS active_devices,
                COALESCE(SUM(s.connection_count), 0)::bigint AS active_connections
            FROM user_node_sessions s
            WHERE s.user_id = $1
              AND s.connection_count > 0
              AND s.last_seen_at >= NOW() - INTERVAL '90 seconds'
            GROUP BY s.node_id
        ) ns ON ns.node_id = n.id AND n.status = 'online'
        WHERE n.id IN (
            SELECT node_id FROM user_node_grants WHERE user_id = $1
            UNION
            SELECT ngm.node_id
            FROM user_node_group_grants ungg
            JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
            WHERE ungg.user_id = $1
        )
        ORDER BY n.name ASC
        ",
    )
    .bind(user_id)
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;

    Ok(rows)
}

/// Raw machine-fee row before the per-user share is calculated.
#[derive(Debug, sqlx::FromRow)]
struct PortalMachineFeeRow {
    /// Physical machine UUID.
    node_id: Uuid,
    /// Physical machine name.
    node_name: String,
    /// Full monthly fee.
    fixed_fee_monthly: f64,
    /// Number of active authorized payers.
    payer_count: i64,
}

/// Loads every physical machine authorized to `user_id` and the current payer count.
async fn load_portal_machine_fees(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<Vec<PortalMachineFeeDto>> {
    let rows = sqlx::query_as::<_, PortalMachineFeeRow>(
        r"
        WITH all_grants AS (
            SELECT user_id, node_id FROM user_node_grants
            UNION
            SELECT g.user_id, ngm.node_id
            FROM user_node_group_grants g
            JOIN node_group_members ngm ON ngm.group_id = g.group_id
        ),
        my_grants AS (
            SELECT node_id FROM user_node_grants WHERE user_id = $2
            UNION
            SELECT ngm.node_id
            FROM user_node_group_grants g
            JOIN node_group_members ngm ON ngm.group_id = g.group_id
            WHERE g.user_id = $2
        ),
        my_machines AS (
            SELECT DISTINCT COALESCE(n.parent_node_id, n.id) AS machine_id
            FROM my_grants g
            JOIN nodes n ON n.id = g.node_id
        ),
        active AS (
            SELECT user_id FROM user_monthly_traffic
            WHERE stat_month = $1 AND uplink_bytes + downlink_bytes > 0
        ),
        counts AS (
            SELECT COALESCE(n.parent_node_id, n.id) AS machine_id,
                   COUNT(DISTINCT ag.user_id)::bigint AS payer_count
            FROM all_grants ag
            JOIN nodes n ON n.id = ag.node_id
            JOIN active a ON a.user_id = ag.user_id
            JOIN users u ON u.id = ag.user_id AND u.account_type = 'user'
            GROUP BY 1
        )
        SELECT n.id AS node_id, n.name AS node_name, n.fixed_fee_monthly,
               COALESCE(c.payer_count, 0)::bigint AS payer_count
        FROM my_machines m
        JOIN nodes n ON n.id = m.machine_id
        LEFT JOIN counts c ON c.machine_id = m.machine_id
        WHERE n.fixed_fee_monthly > 0
        ORDER BY n.name ASC
        ",
    )
    .bind(stat_month)
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| PortalMachineFeeDto {
            amortized_fee: calc_fixed_fee_share(row.fixed_fee_monthly, row.payer_count),
            node_id: row.node_id,
            node_name: row.node_name,
            fixed_fee_monthly: row.fixed_fee_monthly,
            payer_count: row.payer_count,
        })
        .collect())
}

/// Raw logical-fee row before the per-user share is calculated.
#[derive(Debug, sqlx::FromRow)]
struct PortalLogicalFeeRow {
    /// Logical node UUID.
    node_id: Uuid,
    /// Logical node name.
    node_name: String,
    /// Full logical monthly add-on fee.
    fixed_fee_monthly: f64,
    /// Number of active authorized payers.
    payer_count: i64,
}

/// Loads every logical add-on fee authorized to `user_id` and the current payer count.
async fn load_portal_logical_fees(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<Vec<PortalMachineFeeDto>> {
    let rows = sqlx::query_as::<_, PortalLogicalFeeRow>(
        r"
        WITH all_grants AS (
            SELECT user_id, node_id FROM user_node_grants
            UNION
            SELECT g.user_id, ngm.node_id
            FROM user_node_group_grants g
            JOIN node_group_members ngm ON ngm.group_id = g.group_id
        ),
        my_grants AS (
            SELECT node_id FROM user_node_grants WHERE user_id = $2
            UNION
            SELECT ngm.node_id
            FROM user_node_group_grants g
            JOIN node_group_members ngm ON ngm.group_id = g.group_id
            WHERE g.user_id = $2
        ),
        active AS (
            SELECT user_id FROM user_monthly_traffic
            WHERE stat_month = $1 AND uplink_bytes + downlink_bytes > 0
        ),
        counts AS (
            SELECT ag.node_id, COUNT(DISTINCT ag.user_id)::bigint AS payer_count
            FROM all_grants ag
            JOIN nodes n ON n.id = ag.node_id
            JOIN active a ON a.user_id = ag.user_id
            JOIN users u ON u.id = ag.user_id AND u.account_type = 'user'
            WHERE n.parent_node_id IS NOT NULL
              AND n.fixed_fee_monthly > 0
            GROUP BY ag.node_id
        )
        SELECT n.id AS node_id, n.name AS node_name, n.fixed_fee_monthly,
               COALESCE(c.payer_count, 0)::bigint AS payer_count
        FROM my_grants g
        JOIN nodes n ON n.id = g.node_id
        LEFT JOIN counts c ON c.node_id = n.id
        WHERE n.parent_node_id IS NOT NULL
          AND n.fixed_fee_monthly > 0
        ORDER BY n.name ASC
        ",
    )
    .bind(stat_month)
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|row| PortalMachineFeeDto {
            amortized_fee: calc_fixed_fee_share(row.fixed_fee_monthly, row.payer_count),
            node_id: row.node_id,
            node_name: row.node_name,
            fixed_fee_monthly: row.fixed_fee_monthly,
            payer_count: row.payer_count,
        })
        .collect())
}

/// `GET /api/v1/portal/summary`
pub async fn get_portal_summary(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Query(query): Query<MonthQuery>,
) -> AppResult<Json<PortalSummaryDto>> {
    let stat_month = parse_stat_month(query.month.as_deref(), state.stats_tz)?;
    let snapshot = load_portal_account_snapshot(&state, user.id).await?;

    let (uplink_bytes, downlink_bytes, peak_uplink_bps, peak_downlink_bps) =
        sqlx::query_as::<_, (i64, i64, i64, i64)>(
            r"
            SELECT
                COALESCE(uplink_bytes, 0),
                COALESCE(downlink_bytes, 0),
                COALESCE(peak_uplink_bps, 0),
                COALESCE(peak_downlink_bps, 0)
            FROM user_monthly_traffic
            WHERE stat_month = $1 AND user_id = $2
            ",
        )
        .bind(stat_month)
        .bind(user.id)
        .fetch_optional(&state.db)
        .await?
        .unwrap_or((0, 0, 0, 0));

    let mut node_usage = load_portal_node_usage(&state, user.id, stat_month).await?;
    let traffic_cost: f64 = node_usage
        .iter()
        .map(|node| calc_traffic_cost(node.uplink_bytes, node.downlink_bytes, node.price_per_gb))
        .sum();
    let has_traffic = uplink_bytes.max(0).saturating_add(downlink_bytes.max(0)) > 0;
    let (machine_fees, logical_fees) = if has_traffic && snapshot.account_type == "user" {
        (
            load_portal_machine_fees(&state, user.id, stat_month).await?,
            load_portal_logical_fees(&state, user.id, stat_month).await?,
        )
    } else {
        (Vec::new(), Vec::new())
    };

    let mut machine_shares = HashMap::new();
    for fee in &machine_fees {
        machine_shares.insert(fee.node_id, fee.amortized_fee);
    }
    let mut logical_shares = HashMap::new();
    for fee in &logical_fees {
        logical_shares.insert(fee.node_id, fee.amortized_fee);
    }
    for node in &mut node_usage {
        node.amortized_fixed_fee = if node.parent_node_id.is_some() {
            logical_shares.get(&node.node_id).copied().unwrap_or(0.0)
        } else {
            machine_shares.get(&node.node_id).copied().unwrap_or(0.0)
        };
    }

    let fixed_fee: f64 = machine_fees
        .iter()
        .chain(logical_fees.iter())
        .map(|fee| fee.amortized_fee)
        .sum();
    let total_cost = traffic_cost + fixed_fee;
    let subscription_url =
        format_subscription_url(&state.config.server.public_base_url, &user.sub_token);

    Ok(Json(PortalSummaryDto {
        stat_month,
        account_type: snapshot.account_type,
        proxy_enabled: user.proxy_enabled,
        proxy_username: user.proxy_username,
        max_devices: snapshot.max_devices,
        max_connections: snapshot.max_connections,
        active_devices: snapshot.active_devices,
        active_connections: snapshot.active_connections,
        uplink_bytes,
        downlink_bytes,
        peak_uplink_bps,
        peak_downlink_bps,
        subscription_url,
        currency: DEFAULT_BILLING_CURRENCY,
        traffic_cost,
        fixed_fee,
        total_cost,
        machine_fees,
        node_usage,
    }))
}

/// `GET /api/v1/portal/sessions` - lists the current user's live device IPs across granted nodes.
pub async fn list_portal_sessions(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
) -> AppResult<Json<Vec<UserSessionDto>>> {
    if !user.proxy_enabled {
        return Ok(Json(Vec::new()));
    }
    Ok(Json(fetch_user_active_sessions(&state, user.id).await?))
}

/// `POST /api/v1/portal/sessions/kick` - lets the current user disconnect their own live sessions.
pub async fn kick_portal_sessions(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    body: axum::body::Bytes,
) -> AppResult<Json<Value>> {
    if !user.proxy_enabled {
        return Err(AppError::Forbidden(
            "proxy access is not enabled for this account".to_owned(),
        ));
    }

    let req = parse_kick_request(&body)?;
    if let Some(target_node_id) = req.node_id {
        let granted_nodes = list_user_granted_node_ids(&state, user.id).await?;
        if !granted_nodes.contains(&target_node_id) {
            return Err(AppError::Forbidden(
                "user is not granted access to this node".to_owned(),
            ));
        }
    }

    let dispatched_nodes = execute_user_kick(
        &state,
        user.id,
        "portal.session.kick",
        user.id,
        &user.proxy_username,
        &req,
    )
    .await?;

    Ok(Json(json!({ "dispatched_nodes": dispatched_nodes })))
}

/// `POST /api/v1/portal/reset-sub-token` - rotates the current user's subscription token.
pub async fn reset_portal_sub_token(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
) -> AppResult<Json<Value>> {
    let account_type: String =
        sqlx::query_scalar("SELECT account_type FROM users WHERE id = $1 AND deleted_at IS NULL")
            .bind(user.id)
            .fetch_optional(&state.db)
            .await?
            .ok_or_else(|| AppError::NotFound("user not found".to_owned()))?;

    if !user.proxy_enabled || account_type == "relay" {
        return Err(AppError::Forbidden(
            "subscription token reset is unavailable for this account".to_owned(),
        ));
    }

    let new_token =
        reset_user_sub_token_inner(&state, user.id, "portal.sub_token.reset", user.id).await?;
    let subscription_url =
        format_subscription_url(&state.config.server.public_base_url, &new_token);
    Ok(Json(json!({ "subscription_url": subscription_url })))
}

/// `GET /api/v1/portal/subscriptions` - returns 4-protocol URIs for approved users.
pub async fn get_portal_subscriptions(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
) -> AppResult<Json<Vec<RenderedSubscriptionLink>>> {
    if !user.proxy_enabled {
        return Ok(Json(Vec::new()));
    }

    let inbounds = load_authorized_inbounds_for_user(&state, user.id).await?;
    let links = inbounds
        .iter()
        .filter_map(|row| {
            render_inbound_uri(row, user.proxy_uuid, &user.proxy_password).map(|(protocol, uri)| {
                RenderedSubscriptionLink {
                    node_id: row.node_id,
                    node_name: row.node_name.clone(),
                    region: row.region.clone(),
                    location: row.location.clone(),
                    inbound_tag: row.tag.clone(),
                    protocol,
                    uri,
                }
            })
        })
        .collect();

    Ok(Json(links))
}

/// Request body for `PUT /api/v1/settings/mihomo-template`.
#[derive(Debug, Deserialize)]
#[expect(
    clippy::struct_field_names,
    reason = "JSON schema retains *_yaml field names for panel consistency"
)]
pub struct UpdateMihomoTemplateRequest {
    /// Header and DNS YAML block.
    pub header_and_dns_yaml: String,
    /// Optional legacy rules YAML override.
    pub rules_yaml: Option<String>,
    /// Optional `rule-providers:` YAML override.
    pub rule_providers_yaml: Option<String>,
    /// Optional `sub-rules:` YAML override.
    pub sub_rules_yaml: Option<String>,
}

/// `GET /api/v1/settings/mihomo-template`
pub async fn get_mihomo_template(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
) -> AppResult<Json<crate::subscription::MihomoTemplateSettings>> {
    let tpl = crate::subscription::load_mihomo_template(&state).await?;
    Ok(Json(tpl))
}

/// `PUT /api/v1/settings/mihomo-template`
pub async fn update_mihomo_template(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<UpdateMihomoTemplateRequest>,
) -> AppResult<StatusCode> {
    let mut tpl = crate::subscription::load_mihomo_template(&state).await?;
    tpl.header_and_dns_yaml = req.header_and_dns_yaml;
    if let Some(rules_yaml) = req.rules_yaml {
        tpl.rules_yaml = rules_yaml;
    }
    if let Some(providers) = req.rule_providers_yaml {
        tpl.rule_providers_yaml = providers;
    }
    if let Some(sub_rules) = req.sub_rules_yaml {
        tpl.sub_rules_yaml = sub_rules;
    }

    let val = serde_json::to_value(&tpl)
        .map_err(|e| AppError::BadRequest(format!("invalid template JSON: {e}")))?;

    sqlx::query(
        r"
        INSERT INTO panel_settings (key, value, updated_at)
        VALUES ('mihomo_template', $1, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
        ",
    )
    .bind(val)
    .execute(&state.db)
    .await?;

    record_audit_log(
        &state,
        admin.id,
        "settings.mihomo_template.update",
        "panel_settings",
        Some("mihomo_template"),
        json!({}),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Request payload for `POST /api/v1/mihomo/rules/parse`.
#[derive(Debug, Deserialize)]
pub struct ParseMihomoRulesRequest {
    /// Raw Clash `rules:` YAML text to parse.
    pub rules_yaml: String,
}

/// Optional query filter for `GET /api/v1/mihomo/rules/preview`.
#[derive(Debug, Deserialize)]
pub struct PreviewMihomoRulesQuery {
    /// Target user UUID (`None` previews across all nodes with enabled inbounds).
    pub user_id: Option<Uuid>,
}

/// `GET /api/v1/mihomo/rules`
pub async fn get_mihomo_rules(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
) -> AppResult<Json<crate::mihomo_rules::MihomoRulesBundleDto>> {
    let rules = crate::mihomo_rules::load_mihomo_rules(&state).await?;
    let template = crate::subscription::load_mihomo_template(&state).await?;
    Ok(Json(crate::mihomo_rules::MihomoRulesBundleDto {
        rules,
        rule_providers_yaml: template.rule_providers_yaml,
        sub_rules_yaml: template.sub_rules_yaml,
    }))
}

/// `PUT /api/v1/mihomo/rules`
pub async fn update_mihomo_rules(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<crate::mihomo_rules::UpdateMihomoRulesRequest>,
) -> AppResult<Json<crate::mihomo_rules::MihomoRulesBundleDto>> {
    let bundle = crate::mihomo_rules::save_mihomo_rules_bundle(&state, &req).await?;
    record_audit_log(
        &state,
        admin.id,
        "settings.mihomo_rules.update",
        "mihomo_rules",
        None,
        json!({ "rule_count": bundle.rules.len() }),
    )
    .await?;
    Ok(Json(bundle))
}

/// `POST /api/v1/mihomo/rules/parse`
pub async fn parse_mihomo_rules(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Json(req): Json<ParseMihomoRulesRequest>,
) -> AppResult<Json<crate::mihomo_rules::ParseRulesResponse>> {
    let res = crate::mihomo_rules::parse_rules_yaml_with_db(&state, &req.rules_yaml).await?;
    Ok(Json(res))
}

/// `GET /api/v1/mihomo/rules/preview`
pub async fn preview_mihomo_rules(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<PreviewMihomoRulesQuery>,
) -> AppResult<Json<crate::mihomo_rules::PreviewRulesResponse>> {
    let rules = crate::mihomo_rules::load_mihomo_rules(&state).await?;
    let authorized_nodes = if let Some(user_id) = query.user_id {
        let exists: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL)",
        )
        .bind(user_id)
        .fetch_one(&state.db)
        .await?;
        if !exists {
            return Err(AppError::NotFound("user not found".to_owned()));
        }
        let inbounds =
            crate::subscription::load_authorized_inbounds_for_user(&state, user_id).await?;
        crate::subscription::build_authorized_node_group_map(&inbounds)
    } else {
        let rows: Vec<(Uuid, String, String)> = sqlx::query_as(
            r"
            SELECT n.id, n.name, n.region
            FROM nodes n
            WHERE EXISTS (
                SELECT 1 FROM node_inbounds ni
                WHERE ni.node_id = n.id AND ni.enabled = TRUE
            )
            ",
        )
        .fetch_all(&state.db)
        .await?;
        rows.into_iter()
            .map(|(id, name, region)| {
                (
                    id,
                    crate::subscription::format_node_display_name(&region, &name),
                )
            })
            .collect()
    };

    let mut preview = crate::mihomo_rules::render_mihomo_rules_for_user(&rules, &authorized_nodes);
    preview.user_id = query.user_id;
    Ok(Json(preview))
}

/// Settings key for footer copyright and custom HTML in `panel_settings`.
const SITE_FOOTER_SETTING_KEY: &str = "site_footer";
/// Maximum allowed character count for `copyright_owner`.
const MAX_COPYRIGHT_OWNER_CHARS: usize = 128;
/// Maximum allowed character count for `footer_html`.
const MAX_FOOTER_HTML_CHARS: usize = 8192;

/// Persisted site-wide bottom bar configuration stored in `panel_settings`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SiteFooterSettings {
    /// Rights holder name displayed alongside the copyright icon.
    #[serde(default)]
    pub copyright_owner: String,
    /// Optional admin-authored HTML fragment rendered in the center slot.
    #[serde(default)]
    pub footer_html: String,
}

/// Request body for `PUT /api/v1/settings/footer`.
#[derive(Debug, Deserialize)]
pub struct UpdateSiteFooterRequest {
    /// Rights holder name displayed alongside the copyright icon.
    pub copyright_owner: String,
    /// Raw HTML snippet rendered in the center slot of the footer.
    pub footer_html: String,
}

/// Publicly fetchable bottom bar metadata returned by `GET /api/v1/system/footer`.
#[derive(Debug, Serialize)]
pub struct PublicFooterInfoDto {
    /// Rights holder name configured by admins (empty string when unset).
    pub copyright_owner: String,
    /// Raw HTML snippet configured by admins (empty string when unset).
    pub footer_html: String,
    /// Short Git commit SHA (or `"unknown"` when unavailable).
    pub commit: String,
    /// Full Git commit SHA (or `"unknown"` when unavailable).
    pub commit_full: String,
    /// Upstream GitHub repository URL.
    pub repository_url: &'static str,
}

/// Control-plane build, version, license, repository, and public icon metadata.
#[derive(Debug, Serialize)]
pub struct AboutInfoDto {
    /// Semantic package version.
    pub version: &'static str,
    /// Short Git commit SHA (or `"unknown"` when unavailable).
    pub commit: String,
    /// Full Git commit SHA (or `"unknown"` when unavailable).
    pub commit_full: String,
    /// SPDX license identifier.
    pub license: &'static str,
    /// Upstream GitHub repository URL.
    pub repository_url: &'static str,
    /// Publicly fetchable PNG product icon URL (`{public_base_url}/icon.png`).
    pub icon_url: String,
    /// Publicly fetchable SVG product icon URL (`{public_base_url}/icon.svg`).
    pub icon_svg_url: String,
}

/// Formats a publicly reachable brand icon URL from `public_base_url`.
fn format_public_icon_url(public_base_url: &str, filename: &str) -> String {
    format!(
        "{}/{}",
        public_base_url.trim_end_matches('/'),
        filename.trim_start_matches('/')
    )
}

/// Returns `(short_commit, full_commit)` from compile-time build metadata.
fn resolve_build_commit_pair() -> (String, String) {
    let commit_full = env!("AETHERGATE_BUILD_COMMIT").to_owned();
    let commit = if commit_full == "unknown" {
        "unknown".to_owned()
    } else {
        commit_full.chars().take(7).collect()
    };
    (commit, commit_full)
}

/// Validates and normalizes `PUT /api/v1/settings/footer` input.
fn validate_site_footer_input(req: &UpdateSiteFooterRequest) -> AppResult<SiteFooterSettings> {
    let copyright_owner = req.copyright_owner.trim().to_owned();
    if copyright_owner.chars().count() > MAX_COPYRIGHT_OWNER_CHARS {
        return Err(AppError::BadRequest(format!(
            "copyright_owner must not exceed {MAX_COPYRIGHT_OWNER_CHARS} characters"
        )));
    }
    let footer_html = req.footer_html.trim().to_owned();
    if footer_html.chars().count() > MAX_FOOTER_HTML_CHARS {
        return Err(AppError::BadRequest(format!(
            "footer_html must not exceed {MAX_FOOTER_HTML_CHARS} characters"
        )));
    }
    Ok(SiteFooterSettings {
        copyright_owner,
        footer_html,
    })
}

/// Loads persisted site footer settings from `panel_settings`.
async fn load_site_footer_settings(db: &sqlx::PgPool) -> AppResult<SiteFooterSettings> {
    let row = sqlx::query_scalar::<_, Value>("SELECT value FROM panel_settings WHERE key = $1")
        .bind(SITE_FOOTER_SETTING_KEY)
        .fetch_optional(db)
        .await?;

    if let Some(val) = row
        && let Ok(parsed) = serde_json::from_value::<SiteFooterSettings>(val)
    {
        return Ok(parsed);
    }
    Ok(SiteFooterSettings::default())
}

/// `GET /api/v1/system/footer`
///
/// # Errors
/// Returns a database error if loading footer settings fails.
pub async fn get_system_footer(
    State(state): State<AppState>,
) -> AppResult<Json<PublicFooterInfoDto>> {
    let settings = load_site_footer_settings(&state.db).await?;
    let (commit, commit_full) = resolve_build_commit_pair();
    Ok(Json(PublicFooterInfoDto {
        copyright_owner: settings.copyright_owner,
        footer_html: settings.footer_html,
        commit,
        commit_full,
        repository_url: env!("CARGO_PKG_REPOSITORY"),
    }))
}

/// `PUT /api/v1/settings/footer`
///
/// # Errors
/// Returns `400 Bad Request` when limits are exceeded, or a database error.
pub async fn update_site_footer(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<UpdateSiteFooterRequest>,
) -> AppResult<StatusCode> {
    let normalized = validate_site_footer_input(&req)?;
    let val = serde_json::to_value(&normalized)
        .map_err(|e| AppError::BadRequest(format!("invalid footer settings JSON: {e}")))?;

    sqlx::query(
        r"
        INSERT INTO panel_settings (key, value, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
        ",
    )
    .bind(SITE_FOOTER_SETTING_KEY)
    .bind(val)
    .execute(&state.db)
    .await?;

    record_audit_log(
        &state,
        admin.id,
        "settings.site_footer.update",
        "panel_settings",
        Some(SITE_FOOTER_SETTING_KEY),
        json!({
            "has_copyright_owner": !normalized.copyright_owner.is_empty(),
            "footer_html_len": normalized.footer_html.chars().count(),
        }),
    )
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

/// `GET /api/v1/system/about`
pub async fn get_system_about(
    State(state): State<AppState>,
    AuthenticatedUser(_user): AuthenticatedUser,
) -> Json<AboutInfoDto> {
    let (commit, commit_full) = resolve_build_commit_pair();
    let base_url = &state.config.server.public_base_url;

    Json(AboutInfoDto {
        version: env!("CARGO_PKG_VERSION"),
        commit,
        commit_full,
        license: env!("CARGO_PKG_LICENSE"),
        repository_url: env!("CARGO_PKG_REPOSITORY"),
        icon_url: format_public_icon_url(base_url, "icon.png"),
        icon_svg_url: format_public_icon_url(base_url, "icon.svg"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_kick_client_ip_accepts_valid_ips_and_rejects_hostnames() {
        assert_eq!(
            normalize_kick_client_ip(" 203.0.113.10 "),
            Some("203.0.113.10".to_owned())
        );
        assert_eq!(
            normalize_kick_client_ip("[::ffff:198.51.100.7]"),
            Some("198.51.100.7".to_owned())
        );
        assert_eq!(
            normalize_kick_client_ip("fe80::1%eth0"),
            Some("fe80::1".to_owned())
        );
        assert_eq!(normalize_kick_client_ip("example.com"), None);
        assert_eq!(normalize_kick_client_ip(""), None);
    }

    #[test]
    fn data_board_scope_restricts_non_admin_to_self() {
        assert_eq!(data_board_scope_for_role("admin"), "admin");
        assert_eq!(data_board_scope_for_role("user"), "self");
        assert_eq!(data_board_scope_for_role(""), "self");
    }

    #[test]
    fn normalize_region_code_validates_two_letter_codes() {
        assert_eq!(normalize_region_code(" jp ").ok(), Some("JP".to_owned()));
        assert_eq!(normalize_region_code("HK").ok(), Some("HK".to_owned()));
        assert!(normalize_region_code("").is_err());
        assert!(normalize_region_code("Tokyo").is_err());
        assert!(normalize_region_code("12").is_err());
    }

    #[test]
    fn validate_outbounds_json_accepts_all_protocols_and_rejects_duplicates() {
        let uid = Uuid::new_v4();
        let valid = json!([
            { "type": "direct", "tag": "direct-campus", "bind_interface": "wan", "routing_mark": 262_144 },
            { "type": "vless", "tag": "us-vless", "server": "us.example.com", "server_port": 60000, "uuid": uid, "public_key": "pk123" },
            { "type": "hysteria2", "tag": "jp-hy2", "server": "jp.example.com", "server_port": 40001, "password": "pw" },
            { "type": "tuic", "tag": "de-tuic", "server": "de.example.com", "server_port": 30006, "uuid": uid, "password": "pw" },
            { "type": "anytls", "tag": "de-anytls", "server": "de.example.com", "server_port": 30008, "password": "pw" },
            { "type": "shadowsocks", "tag": "de-ss2022", "server": "de.example.com", "server_port": 50009, "method": "2022-blake3-aes-128-gcm", "password": "user-psk", "server_psk": "server-psk" }
        ]);
        assert!(validate_outbounds_json(valid).is_ok());

        let dup = json!([
            { "type": "direct", "tag": "dup-tag" },
            { "type": "anytls", "tag": "dup-tag", "server": "de.example.com", "server_port": 30008, "password": "pw" }
        ]);
        assert!(validate_outbounds_json(dup).is_err());

        let bad_uuid = json!([
            { "type": "vless", "tag": "bad", "server": "us.example.com", "server_port": 60000, "uuid": "not-a-uuid" }
        ]);
        assert!(validate_outbounds_json(bad_uuid).is_err());
    }

    #[test]
    fn format_subscription_url_trims_trailing_slash_and_parses_kick_payload() {
        assert_eq!(
            format_subscription_url("https://proxy.example.com/", "tok_abc"),
            "https://proxy.example.com/sub/tok_abc"
        );
        assert_eq!(
            format_public_icon_url("https://proxy.example.com/", "icon.png"),
            "https://proxy.example.com/icon.png"
        );
        assert_eq!(
            format_public_icon_url("https://proxy.example.com", "/icon.svg"),
            "https://proxy.example.com/icon.svg"
        );
        let empty = parse_kick_request(b"").ok();
        assert!(empty.is_some_and(|r| r.node_id.is_none() && r.client_ip.is_none()));
        assert!(parse_kick_request(b"not-json").is_err());
    }

    #[test]
    fn validate_site_footer_input_trims_and_enforces_limits() {
        let valid = validate_site_footer_input(&UpdateSiteFooterRequest {
            copyright_owner: "  2026 Æthergate  ".to_owned(),
            footer_html: "  <a href=\"https://example.com\">ICP</a>  ".to_owned(),
        });
        assert_eq!(
            valid.ok(),
            Some(SiteFooterSettings {
                copyright_owner: "2026 Æthergate".to_owned(),
                footer_html: "<a href=\"https://example.com\">ICP</a>".to_owned(),
            })
        );

        let too_long_owner = validate_site_footer_input(&UpdateSiteFooterRequest {
            copyright_owner: "x".repeat(MAX_COPYRIGHT_OWNER_CHARS + 1),
            footer_html: String::new(),
        });
        assert!(too_long_owner.is_err());

        let too_long_html = validate_site_footer_input(&UpdateSiteFooterRequest {
            copyright_owner: String::new(),
            footer_html: "x".repeat(MAX_FOOTER_HTML_CHARS + 1),
        });
        assert!(too_long_html.is_err());
    }

    #[test]
    fn price_per_gb_validation_and_cost_calculation_work() {
        assert!(validate_price_per_gb(0.0).is_ok());
        assert!(validate_price_per_gb(0.03).is_ok());
        assert!(validate_price_per_gb(-0.01).is_err());
        assert!(validate_price_per_gb(f64::NAN).is_err());
        assert!(validate_price_per_gb(f64::INFINITY).is_err());

        // 1 GB combined (400 MB up + 600 MB down) at 0.08 CNY/GB = 0.08 CNY
        let cost = calc_traffic_cost(400_000_000, 600_000_000, 0.08);
        assert!((cost - 0.08).abs() < 1e-12);

        // Zero price or negative traffic yields zero cost
        assert_eq!(calc_traffic_cost(1_000_000_000, 500_000_000, 0.0), 0.0);
        assert_eq!(calc_traffic_cost(-100, -200, 1.5), 0.0);
    }

    #[test]
    fn fixed_fee_validation_and_amortization_work() {
        assert!(validate_fixed_fee_monthly(0.0).is_ok());
        assert!(validate_fixed_fee_monthly(19.8).is_ok());
        assert!(validate_fixed_fee_monthly(40.0).is_ok());
        assert!(validate_fixed_fee_monthly(-0.01).is_err());
        assert!(validate_fixed_fee_monthly(f64::NAN).is_err());
        assert!(validate_fixed_fee_monthly(f64::INFINITY).is_err());

        // 40 CNY across 21 payers = 1.9047619 CNY each.
        let share = calc_fixed_fee_share(40.0, 21);
        assert!((share - 1.904_761_904_761_904_8).abs() < 1e-12);

        // Zero fee, zero payers, or invalid inputs never produce a share.
        assert_eq!(calc_fixed_fee_share(0.0, 21), 0.0);
        assert_eq!(calc_fixed_fee_share(40.0, 0), 0.0);
        assert_eq!(calc_fixed_fee_share(-1.0, 21), 0.0);
        assert_eq!(calc_fixed_fee_share(f64::NAN, 21), 0.0);
    }
}
