//! Hysteria 2-inspired Node Open API (`/api/open/v1/*`) secured by per-node HMAC-SHA256.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{OriginalUri, Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use chrono::Utc;
use futures::stream::unfold;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::sync::broadcast::error::RecvError;
use uuid::Uuid;

use aethergate_protocol::{
    AuthorizedUserCredential, ClientAuthRequest, ClientAuthResponse, CommandAckRequest,
    ConfigFormat, DEFAULT_MAX_TIMESTAMP_SKEW_SECS, DEFAULT_URLTEST_PROBE_URL, HEADER_NODE_ID,
    HEADER_NONCE, HEADER_SIGNATURE, HEADER_TIMESTAMP, InboundProtocolConfig,
    MIN_URLTEST_PROBE_INTERVAL_SECS, NodeAuthVerifyResponse, NodeConfigResponse, NodeInboundSpec,
    NodeSseEvent, NodeStatusReport, NodeTemplate, NodeUsersSyncResponse, OutboundSpec,
    ReportAckAction, ReportAckResponse, ReportCadenceMode, TelemetryBatchRequest, TlsProfile,
    UserActiveIp, UserDeltaEntry, UserDeltaOpKind, UserPresenceReport, UserSyncMode,
    VerifyRequestParams, compile_singbox_config, compute_deterministic_etag,
    encode_scoped_kick_proxy_username, verify_request,
};

use crate::crypto::decrypt_secret;
use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::telemetry::ingest_telemetry_batch;

/// Node row loaded during Open API HMAC authentication.
#[derive(Debug, sqlx::FromRow)]
struct VerifiedNodeRow {
    /// Node UUID.
    id: Uuid,
    /// Node display name.
    name: String,
    /// Encrypted HMAC secret.
    hmac_secret_enc: Vec<u8>,
    /// Shared TLS profile JSON.
    tls_profile: Value,
    /// Node-level custom outbounds JSON.
    outbounds: Value,
    /// Node-level DNS/route overrides JSON.
    dns_route: Value,
    /// Current config revision.
    config_revision: i64,
    /// Current user revision.
    user_revision: i64,
}

/// Verifies HMAC-SHA256 headers and returns the authenticated node record.
async fn authenticate_node(
    state: &AppState,
    method: &Method,
    uri: &Uri,
    headers: &HeaderMap,
    body: &[u8],
) -> AppResult<VerifiedNodeRow> {
    let node_id_raw = headers
        .get(HEADER_NODE_ID)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::Unauthorized("missing X-Node-Id header".to_owned()))?;
    let node_id = Uuid::parse_str(node_id_raw.trim())
        .map_err(|_| AppError::Unauthorized("invalid X-Node-Id UUID".to_owned()))?;

    let timestamp_raw = headers
        .get(HEADER_TIMESTAMP)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::Unauthorized("missing X-Timestamp header".to_owned()))?;
    let timestamp: i64 = timestamp_raw
        .trim()
        .parse()
        .map_err(|_| AppError::Unauthorized("invalid X-Timestamp integer".to_owned()))?;

    let nonce = headers
        .get(HEADER_NONCE)
        .and_then(|v| v.to_str().ok())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Unauthorized("missing X-Nonce header".to_owned()))?;

    let signature_hex = headers
        .get(HEADER_SIGNATURE)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::Unauthorized("missing X-Signature header".to_owned()))?;

    let node = sqlx::query_as::<_, VerifiedNodeRow>(
        r"
        SELECT id, name, hmac_secret_enc, tls_profile, outbounds, dns_route, config_revision, user_revision
        FROM nodes
        WHERE id = $1
        ",
    )
    .bind(node_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::Unauthorized("unknown node_id".to_owned()))?;

    let secret = decrypt_secret(&state.master_key, &node.hmac_secret_enc)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("failed to decrypt node secret: {e}")))?;

    let path_and_query = uri
        .path_and_query()
        .map_or_else(|| uri.path().to_owned(), |pq| pq.as_str().to_owned());

    let skew = state
        .config
        .security
        .hmac_max_skew_secs
        .max(DEFAULT_MAX_TIMESTAMP_SKEW_SECS);
    verify_request(&VerifyRequestParams {
        secret: &secret,
        method: method.as_str(),
        path_and_query: &path_and_query,
        timestamp,
        now_timestamp: Utc::now().timestamp(),
        max_skew_secs: skew,
        nonce,
        body,
        signature_hex,
    })
    .map_err(|e| AppError::Unauthorized(e.to_string()))?;

    Ok(node)
}

/// `POST /api/open/v1/auth/verify`
pub async fn open_auth_verify(
    State(state): State<AppState>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Json<NodeAuthVerifyResponse>> {
    let node = authenticate_node(&state, &method, &uri, &headers, &body).await?;
    Ok(Json(NodeAuthVerifyResponse {
        node_id: node.id,
        node_name: node.name,
        config_revision: node.config_revision,
        user_revision: node.user_revision,
        cadence_mode: state.desired_cadence_mode(),
        server_time: Utc::now(),
    }))
}

/// `POST /api/open/v1/auth/client` - Hysteria 2 External HTTP Auth compatible check.
pub async fn open_auth_client(
    State(state): State<AppState>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Json<ClientAuthResponse>> {
    let node = authenticate_node(&state, &method, &uri, &headers, &body).await?;
    let payload: ClientAuthRequest = serde_json::from_slice(&body)
        .map_err(|e| AppError::BadRequest(format!("invalid client auth payload: {e}")))?;

    let (username_hint, password) = payload
        .auth
        .split_once(':')
        .map_or((None, payload.auth.as_str()), |(u, p)| (Some(u), p));

    let matched = sqlx::query_as::<_, (String,)>(
        r"
        SELECT u.proxy_username
        FROM users u
        WHERE u.deleted_at IS NULL
          AND u.panel_status = 'active'
          AND u.proxy_enabled = TRUE
          AND u.proxy_password = $1
          AND ($2::text IS NULL OR u.proxy_username = $2)
          AND (
              EXISTS (
                  SELECT 1
                  FROM user_node_grants ung
                  JOIN nodes n ON n.id = ung.node_id
                  WHERE ung.user_id = u.id AND (n.id = $3 OR n.parent_node_id = $3)
              )
              OR EXISTS (
                  SELECT 1
                  FROM user_node_group_grants ungg
                  JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
                  JOIN nodes n ON n.id = ngm.node_id
                  WHERE ungg.user_id = u.id AND (n.id = $3 OR n.parent_node_id = $3)
              )
          )
        LIMIT 1
        ",
    )
    .bind(password)
    .bind(username_hint)
    .bind(node.id)
    .fetch_optional(&state.db)
    .await?;

    match matched {
        Some((proxy_username,)) => Ok(Json(ClientAuthResponse {
            ok: true,
            id: proxy_username,
        })),
        None => Ok(Json(ClientAuthResponse {
            ok: false,
            id: String::new(),
        })),
    }
}

/// Query params for `GET /api/open/v1/config`.
#[derive(Debug, Deserialize)]
pub struct OpenConfigQuery {
    /// `compact` (default) or `singbox`.
    #[serde(default)]
    pub format: ConfigFormat,
}

/// Stored inbound row for node compilation.
#[derive(Debug, sqlx::FromRow)]
struct DbInboundRow {
    /// Inbound UUID.
    id: Uuid,
    /// Owning node (or logical child node) UUID.
    node_id: Uuid,
    /// Inbound tag.
    tag: String,
    /// Listen IP.
    listen: String,
    /// Listen port.
    listen_port: i32,
    /// Optional port hopping range.
    port_range: Option<String>,
    /// Optional outbound tag.
    outbound_tag: Option<String>,
    /// Protocol config JSON.
    protocol_config: Value,
    /// Enabled flag.
    enabled: bool,
}

/// `GET /api/open/v1/config?format=compact|singbox` with `ETag` / `304 Not Modified`.
pub async fn open_get_config(
    State(state): State<AppState>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    Query(query): Query<OpenConfigQuery>,
) -> AppResult<Response> {
    let node = authenticate_node(&state, &method, &uri, &headers, &[]).await?;
    let tls_profile: TlsProfile = serde_json::from_value(node.tls_profile.clone())
        .map_err(|e| AppError::Internal(anyhow::anyhow!("invalid node tls_profile JSON: {e}")))?;
    let template = build_node_template(&state, &node).await?;

    let payload = match query.format {
        ConfigFormat::Compact => NodeConfigResponse {
            node_id: node.id,
            config_revision: node.config_revision,
            user_revision: node.user_revision,
            template: Some(template),
            tls_profile: Some(tls_profile),
            singbox_config: None,
        },
        ConfigFormat::Singbox => {
            let users = load_authorized_credentials_for_node(&state, node.id).await?;
            let compiled = compile_singbox_config(
                &template,
                &tls_profile,
                &users,
                &aethergate_protocol::LocalAgentOverrides::default(),
            )
            .map_err(|e| AppError::Internal(anyhow::anyhow!("sing-box compile error: {e}")))?;
            NodeConfigResponse {
                node_id: node.id,
                config_revision: node.config_revision,
                user_revision: node.user_revision,
                template: None,
                tls_profile: None,
                singbox_config: Some(compiled),
            }
        }
    };

    let etag = compute_deterministic_etag(&payload)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("ETag computation error: {e}")))?;
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.trim().trim_matches('"') == etag)
    {
        return Ok(StatusCode::NOT_MODIFIED.into_response());
    }

    let mut resp = Json(payload).into_response();
    if let Ok(hv) = HeaderValue::from_str(&format!("\"{etag}\"")) {
        resp.headers_mut().insert(header::ETAG, hv);
    }
    Ok(resp)
}

/// Builds a [`NodeTemplate`] aggregating the physical node and any child logical nodes.
async fn build_node_template(state: &AppState, node: &VerifiedNodeRow) -> AppResult<NodeTemplate> {
    let outbounds: Vec<OutboundSpec> =
        serde_json::from_value(node.outbounds.clone()).unwrap_or_default();

    let db_inbounds = sqlx::query_as::<_, DbInboundRow>(
        r"
        SELECT id, node_id, tag, listen, listen_port, port_range, outbound_tag, protocol_config, enabled
        FROM node_inbounds
        WHERE enabled = TRUE
          AND (node_id = $1 OR node_id IN (SELECT id FROM nodes WHERE parent_node_id = $1))
        ORDER BY sort_order ASC, listen_port ASC
        ",
    )
    .bind(node.id)
    .fetch_all(&state.db)
    .await?;

    let has_logical_children = db_inbounds.iter().any(|r| r.node_id != node.id);
    let mut per_node_allowed: HashMap<Uuid, Vec<String>> = HashMap::new();
    if has_logical_children {
        for row in &db_inbounds {
            if let std::collections::hash_map::Entry::Vacant(e) =
                per_node_allowed.entry(row.node_id)
            {
                let creds = load_authorized_credentials_for_exact_node(state, row.node_id).await?;
                let names = creds.into_iter().map(|c| c.proxy_username).collect();
                e.insert(names);
            }
        }
    }

    let mut inbounds = Vec::with_capacity(db_inbounds.len());
    for (idx, row) in db_inbounds.into_iter().enumerate() {
        let protocol_config: InboundProtocolConfig = serde_json::from_value(row.protocol_config)
            .map_err(|e| {
                AppError::Internal(anyhow::anyhow!("invalid inbound protocol_config JSON: {e}"))
            })?;
        let allowed_usernames = if has_logical_children {
            per_node_allowed.get(&row.node_id).cloned()
        } else {
            None
        };
        inbounds.push(NodeInboundSpec {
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
            allowed_usernames,
        });
    }

    let adaptive_outbounds = build_adaptive_outbounds(state, node.id, &outbounds).await?;

    Ok(NodeTemplate {
        inbounds,
        dns_route: node.dns_route.clone(),
        outbounds,
        adaptive_outbounds,
    })
}

/// Stored inbound row used when building adaptive relay outbounds.
#[derive(Debug, sqlx::FromRow)]
struct DbAdaptiveInboundRow {
    /// Inbound listen port.
    listen_port: i32,
    /// Protocol-specific inbound configuration JSON.
    protocol_config: Value,
}

/// Relay service account credential authorized for a target node.
#[derive(Debug, sqlx::FromRow)]
struct DbRelayCredentialRow {
    /// Proxy UUID used by VLESS/TUIC.
    proxy_uuid: Uuid,
    /// Password used by AnyTLS/Shadowsocks/Hysteria2/TUIC.
    proxy_password: String,
}

/// Target physical node row.
#[derive(Debug, sqlx::FromRow)]
struct DbTargetNodeRow {
    /// Node UUID.
    id: Uuid,
    /// Node host.
    host: String,
}

/// Connection fields carried from an existing relay outbound into adaptive candidates.
struct RelaySeed<'a> {
    /// Original outbound tag (becomes the adaptive group tag).
    tag: &'a str,
    /// Upstream server host.
    server: &'a str,
    /// Optional interface binding.
    bind_interface: Option<String>,
    /// Optional routing mark.
    routing_mark: Option<u32>,
    /// Preferred relay password used to select a matching relay account.
    preferred_password: Option<&'a str>,
    /// Original TLS server name (SNI).
    server_name: Option<String>,
    /// Original TLS verification mode.
    insecure: bool,
    /// Original ALPN list.
    alpn: Vec<String>,
}

/// Extracts relay connection settings from an outbound specification.
fn relay_seed(spec: &OutboundSpec) -> Option<RelaySeed<'_>> {
    match spec {
        OutboundSpec::Direct { .. } | OutboundSpec::UrlTest { .. } => None,
        OutboundSpec::Vless {
            tag,
            server,
            server_name,
            insecure,
            bind_interface,
            routing_mark,
            ..
        } => Some(RelaySeed {
            tag,
            server,
            bind_interface: bind_interface.clone(),
            routing_mark: *routing_mark,
            preferred_password: None,
            server_name: server_name.clone(),
            insecure: *insecure,
            alpn: Vec::new(),
        }),
        OutboundSpec::Hysteria2 {
            tag,
            server,
            password,
            server_name,
            insecure,
            alpn,
            bind_interface,
            routing_mark,
            ..
        }
        | OutboundSpec::Tuic {
            tag,
            server,
            password,
            server_name,
            insecure,
            alpn,
            bind_interface,
            routing_mark,
            ..
        }
        | OutboundSpec::Anytls {
            tag,
            server,
            password,
            server_name,
            insecure,
            alpn,
            bind_interface,
            routing_mark,
            ..
        } => Some(RelaySeed {
            tag,
            server,
            bind_interface: bind_interface.clone(),
            routing_mark: *routing_mark,
            preferred_password: Some(password),
            server_name: server_name.clone(),
            insecure: *insecure,
            alpn: alpn.clone(),
        }),
        OutboundSpec::Shadowsocks {
            tag,
            server,
            password,
            bind_interface,
            routing_mark,
            ..
        } => Some(RelaySeed {
            tag,
            server,
            bind_interface: bind_interface.clone(),
            routing_mark: *routing_mark,
            preferred_password: Some(password),
            server_name: None,
            insecure: false,
            alpn: Vec::new(),
        }),
    }
}

/// Returns the generated candidate suffix matching the original outbound protocol.
fn original_protocol_suffix(spec: &OutboundSpec) -> Option<&'static str> {
    match spec {
        OutboundSpec::Vless { .. } => Some("vless"),
        OutboundSpec::Anytls { .. } => Some("anytls"),
        OutboundSpec::Shadowsocks { .. } => Some("ss"),
        OutboundSpec::Direct { .. }
        | OutboundSpec::Hysteria2 { .. }
        | OutboundSpec::Tuic { .. }
        | OutboundSpec::UrlTest { .. } => None,
    }
}

/// Allocates a deterministic unique tag for a generated candidate outbound.
fn unique_outbound_tag(base: &str, suffix: &str, used: &mut HashSet<String>) -> String {
    let first = format!("{base}-{suffix}");
    if used.insert(first.clone()) {
        return first;
    }
    let mut index = 2_u32;
    loop {
        let candidate = format!("{base}-{suffix}-{index}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        index += 1;
    }
}

/// Loads a relay service account credential authorized for a target node.
async fn load_relay_credential_for_node(
    state: &AppState,
    node_id: Uuid,
    preferred_password: Option<&str>,
) -> AppResult<Option<DbRelayCredentialRow>> {
    let row = sqlx::query_as::<_, DbRelayCredentialRow>(
        r"
        SELECT u.proxy_uuid, u.proxy_password
        FROM users u
        WHERE u.deleted_at IS NULL
          AND u.panel_status = 'active'
          AND u.proxy_enabled = TRUE
          AND u.account_type = 'relay'
          AND (
              EXISTS (SELECT 1 FROM user_node_grants ung WHERE ung.user_id = u.id AND ung.node_id = $1)
              OR EXISTS (
                  SELECT 1
                  FROM user_node_group_grants ungg
                  JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
                  WHERE ungg.user_id = u.id AND ngm.node_id = $1
              )
          )
        ORDER BY (u.proxy_password = $2) DESC, u.proxy_username ASC
        LIMIT 1
        ",
    )
    .bind(node_id)
    .bind(preferred_password.unwrap_or(""))
    .fetch_optional(&state.db)
    .await?;
    Ok(row)
}

/// Builds one adaptive protocol candidate from a target node inbound.
fn build_adaptive_candidate(
    seed: &RelaySeed<'_>,
    host: &str,
    listen_port: u16,
    protocol_config: InboundProtocolConfig,
    relay: &DbRelayCredentialRow,
    used_tags: &mut HashSet<String>,
) -> Option<(String, OutboundSpec)> {
    match protocol_config {
        InboundProtocolConfig::VlessReality {
            server_name,
            public_key,
            short_ids,
            flow,
            fingerprint,
            ..
        } => {
            if public_key.trim().is_empty() {
                return None;
            }
            let short_id = short_ids.into_iter().find(|s| !s.trim().is_empty());
            let tag = unique_outbound_tag(seed.tag, "vless", used_tags);
            let candidate = OutboundSpec::Vless {
                tag: tag.clone(),
                server: host.to_string(),
                server_port: listen_port,
                uuid: relay.proxy_uuid,
                flow: (!flow.trim().is_empty()).then_some(flow),
                server_name: (!server_name.trim().is_empty()).then_some(server_name),
                insecure: false,
                fingerprint: (!fingerprint.trim().is_empty()).then_some(fingerprint),
                public_key: Some(public_key),
                short_id,
                bind_interface: seed.bind_interface.clone(),
                routing_mark: seed.routing_mark,
            };
            Some((tag, candidate))
        }
        InboundProtocolConfig::Anytls { .. } => {
            let tag = unique_outbound_tag(seed.tag, "anytls", used_tags);
            let candidate = OutboundSpec::Anytls {
                tag: tag.clone(),
                server: host.to_string(),
                server_port: listen_port,
                password: relay.proxy_password.clone(),
                server_name: seed.server_name.clone().or_else(|| Some(host.to_string())),
                insecure: seed.insecure,
                alpn: seed.alpn.clone(),
                bind_interface: seed.bind_interface.clone(),
                routing_mark: seed.routing_mark,
            };
            Some((tag, candidate))
        }
        InboundProtocolConfig::Shadowsocks { method, server_psk } => {
            if server_psk.trim().is_empty() {
                return None;
            }
            let tag = unique_outbound_tag(seed.tag, "ss", used_tags);
            let candidate = OutboundSpec::Shadowsocks {
                tag: tag.clone(),
                server: host.to_string(),
                server_port: listen_port,
                method,
                password: relay.proxy_password.clone(),
                server_psk,
                bind_interface: seed.bind_interface.clone(),
                routing_mark: seed.routing_mark,
            };
            Some((tag, candidate))
        }
        InboundProtocolConfig::Hysteria2 { .. } | InboundProtocolConfig::Tuic { .. } => None,
    }
}

/// Builds adaptive protocol candidates and `urltest` groups for relay outbounds.
///
/// Existing outbounds are kept verbatim when no matching parent node or fewer than two
/// compatible parent protocols are available. All generated candidates inherit the
/// original outbound's `bind_interface` and `routing_mark`.
async fn build_adaptive_outbounds(
    state: &AppState,
    physical_node_id: Uuid,
    outbounds: &[OutboundSpec],
) -> AppResult<Vec<OutboundSpec>> {
    if outbounds.is_empty() {
        return Ok(Vec::new());
    }

    let mut used_tags: HashSet<String> = outbounds
        .iter()
        .map(|spec| spec.tag().to_string())
        .collect();
    let mut result = Vec::new();
    let mut generated_any = false;

    for spec in outbounds {
        let Some(seed) = relay_seed(spec) else {
            result.push(spec.clone());
            continue;
        };

        let target = sqlx::query_as::<_, DbTargetNodeRow>(
            r"
            SELECT id, host
            FROM nodes
            WHERE host = $1 AND parent_node_id IS NULL
            LIMIT 1
            ",
        )
        .bind(seed.server)
        .fetch_optional(&state.db)
        .await?;

        let Some(target) = target.filter(|row| row.id != physical_node_id) else {
            result.push(spec.clone());
            continue;
        };

        let Some(relay) =
            load_relay_credential_for_node(state, target.id, seed.preferred_password).await?
        else {
            result.push(spec.clone());
            continue;
        };

        let inbound_rows = sqlx::query_as::<_, DbAdaptiveInboundRow>(
            r"
            SELECT listen_port, protocol_config
            FROM node_inbounds
            WHERE node_id = $1 AND enabled = TRUE
            ORDER BY sort_order ASC, listen_port ASC
            ",
        )
        .bind(target.id)
        .fetch_all(&state.db)
        .await?;

        let mut candidates: Vec<OutboundSpec> = Vec::new();
        let mut candidate_tags: Vec<String> = Vec::new();
        for row in inbound_rows {
            let Ok(protocol_config) =
                serde_json::from_value::<InboundProtocolConfig>(row.protocol_config)
            else {
                continue;
            };
            let Ok(listen_port) = u16::try_from(row.listen_port) else {
                continue;
            };
            if listen_port == 0 {
                continue;
            }
            let Some((tag, candidate)) = build_adaptive_candidate(
                &seed,
                &target.host,
                listen_port,
                protocol_config,
                &relay,
                &mut used_tags,
            ) else {
                continue;
            };
            candidate_tags.push(tag);
            candidates.push(candidate);
        }

        if candidates.len() < 2 {
            result.push(spec.clone());
            continue;
        }

        // Preserve the historical protocol as the first fallback when probes are unavailable.
        if let Some(suffix) = original_protocol_suffix(spec) {
            let preferred_tag = format!("{}-{suffix}", seed.tag);
            if let Some(pos) = candidate_tags.iter().position(|tag| tag == &preferred_tag) {
                let tag = candidate_tags.remove(pos);
                candidate_tags.insert(0, tag);
                let candidate = candidates.remove(pos);
                candidates.insert(0, candidate);
            }
        }

        result.extend(candidates);
        result.push(OutboundSpec::UrlTest {
            tag: seed.tag.to_string(),
            outbounds: candidate_tags,
            url: DEFAULT_URLTEST_PROBE_URL.to_string(),
            probe_interval_secs: MIN_URLTEST_PROBE_INTERVAL_SECS,
            tolerance_ms: 50,
        });
        generated_any = true;
    }

    Ok(if generated_any { result } else { Vec::new() })
}

/// Query params for `GET /api/open/v1/users`.
#[derive(Debug, Deserialize)]
pub struct OpenUsersQuery {
    /// Client's last applied `user_revision`.
    pub since_rev: Option<i64>,
}

/// Authorized user row loaded from PostgreSQL.
#[derive(Debug, sqlx::FromRow)]
struct DbAuthorizedUserRow {
    /// User UUID.
    id: Uuid,
    /// Immutable proxy username.
    proxy_username: String,
    /// Proxy UUID.
    proxy_uuid: Uuid,
    /// Proxy password.
    proxy_password: String,
}

/// Delta row loaded from `node_user_deltas`.
#[derive(Debug, sqlx::FromRow)]
struct DbUserDeltaRow {
    /// Revision number.
    rev: i64,
    /// Operation (`upsert` or `revoke`).
    op: String,
    /// User UUID.
    user_id: Uuid,
    /// Immutable proxy username.
    proxy_username: String,
}

/// Loads authorized credentials for an exact node UUID (used for per-logical-node inbound filtering).
async fn load_authorized_credentials_for_exact_node(
    state: &AppState,
    node_id: Uuid,
) -> AppResult<Vec<AuthorizedUserCredential>> {
    let rows = sqlx::query_as::<_, DbAuthorizedUserRow>(
        r"
        SELECT DISTINCT u.id, u.proxy_username, u.proxy_uuid, u.proxy_password
        FROM users u
        WHERE u.deleted_at IS NULL
          AND u.panel_status = 'active'
          AND u.proxy_enabled = TRUE
          AND (
              EXISTS (SELECT 1 FROM user_node_grants ung WHERE ung.user_id = u.id AND ung.node_id = $1)
              OR EXISTS (
                  SELECT 1
                  FROM user_node_group_grants ungg
                  JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
                  WHERE ungg.user_id = u.id AND ngm.node_id = $1
              )
          )
        ORDER BY u.proxy_username ASC
        ",
    )
    .bind(node_id)
    .fetch_all(&state.db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| AuthorizedUserCredential {
            user_id: r.id,
            proxy_username: r.proxy_username,
            proxy_uuid: r.proxy_uuid,
            proxy_password: r.proxy_password,
        })
        .collect())
}

/// Loads all currently authorized user credentials for `node_id` (and any logical child nodes).
async fn load_authorized_credentials_for_node(
    state: &AppState,
    node_id: Uuid,
) -> AppResult<Vec<AuthorizedUserCredential>> {
    let rows = sqlx::query_as::<_, DbAuthorizedUserRow>(
        r"
        SELECT DISTINCT u.id, u.proxy_username, u.proxy_uuid, u.proxy_password
        FROM users u
        WHERE u.deleted_at IS NULL
          AND u.panel_status = 'active'
          AND u.proxy_enabled = TRUE
          AND (
              EXISTS (
                  SELECT 1 FROM user_node_grants ung
                  WHERE ung.user_id = u.id
                    AND (ung.node_id = $1 OR ung.node_id IN (SELECT id FROM nodes WHERE parent_node_id = $1))
              )
              OR EXISTS (
                  SELECT 1
                  FROM user_node_group_grants ungg
                  JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
                  WHERE ungg.user_id = u.id
                    AND (ngm.node_id = $1 OR ngm.node_id IN (SELECT id FROM nodes WHERE parent_node_id = $1))
              )
          )
        ORDER BY u.proxy_username ASC
        ",
    )
    .bind(node_id)
    .fetch_all(&state.db)
    .await?;

    Ok(rows
        .into_iter()
        .map(|r| AuthorizedUserCredential {
            user_id: r.id,
            proxy_username: r.proxy_username,
            proxy_uuid: r.proxy_uuid,
            proxy_password: r.proxy_password,
        })
        .collect())
}

/// `GET /api/open/v1/users?since_rev=<rev>` - full snapshot or incremental delta sync.
pub async fn open_get_users(
    State(state): State<AppState>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    Query(query): Query<OpenUsersQuery>,
) -> AppResult<Json<NodeUsersSyncResponse>> {
    let node = authenticate_node(&state, &method, &uri, &headers, &[]).await?;

    if let Some(since_rev) = query.since_rev
        && since_rev >= 0
        && since_rev <= node.user_revision
    {
        if since_rev == node.user_revision {
            return Ok(Json(NodeUsersSyncResponse {
                mode: UserSyncMode::Delta,
                latest_rev: node.user_revision,
                users: Vec::new(),
                deltas: Vec::new(),
            }));
        }

        let delta_rows = sqlx::query_as::<_, DbUserDeltaRow>(
            r"
            SELECT rev, op, user_id, proxy_username
            FROM node_user_deltas
            WHERE node_id = $1 AND rev > $2
            ORDER BY rev ASC
            ",
        )
        .bind(node.id)
        .bind(since_rev)
        .fetch_all(&state.db)
        .await?;

        if !delta_rows.is_empty() && delta_rows.len() <= 500 {
            let active_users = load_authorized_credentials_for_node(&state, node.id).await?;
            let mut entries = Vec::with_capacity(delta_rows.len());
            for row in delta_rows {
                let op = if row.op == "revoke" {
                    UserDeltaOpKind::Revoke
                } else {
                    UserDeltaOpKind::Upsert
                };
                let credential = if op == UserDeltaOpKind::Upsert {
                    active_users
                        .iter()
                        .find(|u| u.user_id == row.user_id)
                        .cloned()
                } else {
                    None
                };
                entries.push(UserDeltaEntry {
                    rev: row.rev,
                    op,
                    user_id: row.user_id,
                    proxy_username: row.proxy_username,
                    credential,
                });
            }
            return Ok(Json(NodeUsersSyncResponse {
                mode: UserSyncMode::Delta,
                latest_rev: node.user_revision,
                users: Vec::new(),
                deltas: entries,
            }));
        }
    }

    let users = load_authorized_credentials_for_node(&state, node.id).await?;
    Ok(Json(NodeUsersSyncResponse {
        mode: UserSyncMode::Full,
        latest_rev: node.user_revision,
        users,
        deltas: Vec::new(),
    }))
}

/// Pending command row from `node_commands`.
#[derive(Debug, sqlx::FromRow)]
struct PendingCommandRow {
    /// Command UUID.
    id: Uuid,
    /// Action name.
    action: String,
    /// Action JSON payload.
    payload: Value,
}

/// Converts a persisted `kick_user` command payload into a wire [`ReportAckAction`].
fn build_kick_user_ack_action(command_id: Uuid, payload: &Value) -> Option<ReportAckAction> {
    let username = payload.get("proxy_username").and_then(Value::as_str)?;
    let target_ips: Vec<String> = payload
        .get("target_ips")
        .and_then(Value::as_array)
        .map_or_default(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        });
    let target_inbounds: Option<Vec<String>> = payload
        .get("target_inbounds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        });
    let proxy_username = if target_inbounds.is_some() {
        encode_scoped_kick_proxy_username(username)
    } else {
        username.to_owned()
    };
    Some(ReportAckAction::KickUser {
        command_id,
        proxy_username,
        target_ips,
        target_inbounds,
    })
}

/// Collects pending actions for a node to piggyback on `200 OK` report responses.
async fn collect_pending_actions(
    state: &AppState,
    node: &VerifiedNodeRow,
    reported_config_rev: i64,
    reported_user_rev: i64,
    reported_cadence: ReportCadenceMode,
) -> AppResult<Vec<ReportAckAction>> {
    let mut actions = Vec::new();

    let desired_cadence = state.desired_cadence_mode();
    if desired_cadence != reported_cadence {
        actions.push(ReportAckAction::SwitchCadence {
            mode: desired_cadence,
        });
    }
    if reported_config_rev < node.config_revision {
        actions.push(ReportAckAction::SyncConfig {
            target_revision: node.config_revision,
        });
    }
    if reported_user_rev < node.user_revision {
        actions.push(ReportAckAction::SyncUsers {
            target_revision: node.user_revision,
        });
    }

    let cmds = sqlx::query_as::<_, PendingCommandRow>(
        "SELECT id, action, payload FROM node_commands WHERE node_id = $1 AND status = 'pending' ORDER BY created_at ASC LIMIT 16",
    )
    .bind(node.id)
    .fetch_all(&state.db)
    .await?;

    for cmd in cmds {
        match cmd.action.as_str() {
            "kick_user" => {
                if let Some(action) = build_kick_user_ack_action(cmd.id, &cmd.payload) {
                    actions.push(action);
                }
            }
            "trim_user_connections" => {
                if let (Some(username), Some(max_conns)) = (
                    cmd.payload.get("proxy_username").and_then(Value::as_str),
                    cmd.payload
                        .get("max_connections")
                        .and_then(Value::as_u64)
                        .and_then(|v| u32::try_from(v).ok()),
                ) {
                    actions.push(ReportAckAction::TrimUserConnections {
                        command_id: cmd.id,
                        proxy_username: username.to_owned(),
                        max_connections: max_conns,
                    });
                }
            }
            "reload_singbox" => {
                actions.push(ReportAckAction::ReloadSingbox { command_id: cmd.id });
            }
            _ => {}
        }
    }

    Ok(actions)
}

/// Resolved user row for live presence sync and limit checks.
#[derive(Debug, sqlx::FromRow)]
struct PresenceUserRow {
    /// User UUID.
    id: Uuid,
    /// Immutable proxy username.
    proxy_username: String,
    /// Account type (`user` or `relay`).
    account_type: String,
    /// Optional concurrent device limit (`NULL` = unlimited).
    max_devices: Option<i32>,
    /// Optional concurrent connection limit (`NULL` = unlimited).
    max_connections: Option<i32>,
}

/// Aggregated active client IP across all online nodes for one user.
#[derive(Debug, sqlx::FromRow)]
struct GlobalActiveIpRow {
    /// Normalized client IP.
    client_ip: String,
    /// Nodes where this IP was observed.
    node_ids: Vec<Uuid>,
}

/// Aggregated per-node connection total for one user.
#[derive(Debug, sqlx::FromRow)]
struct GlobalNodeConnRow {
    /// Physical node UUID.
    node_id: Uuid,
    /// Current connection count on this node.
    conns: i64,
}

/// Inserts a limit-enforcement command if an identical pending/recent command does not exist, and pushes SSE.
async fn dispatch_limit_command(
    state: &AppState,
    node_id: Uuid,
    action: &str,
    proxy_username: &str,
    target_ips: Vec<String>,
    max_connections: Option<u32>,
) -> AppResult<bool> {
    let recently_dispatched: bool = sqlx::query_scalar(
        r"
        SELECT EXISTS (
            SELECT 1
            FROM node_commands
            WHERE node_id = $1
              AND action = $2
              AND payload->>'proxy_username' = $3
              AND (status = 'pending' OR created_at >= NOW() - INTERVAL '5 seconds')
        )
        ",
    )
    .bind(node_id)
    .bind(action)
    .bind(proxy_username)
    .fetch_one(&state.db)
    .await?;

    if recently_dispatched {
        return Ok(false);
    }

    let cmd_id = Uuid::new_v4();
    let payload = match action {
        "trim_user_connections" => json!({
            "proxy_username": proxy_username,
            "max_connections": max_connections.unwrap_or(0),
        }),
        _ => {
            if target_ips.is_empty() {
                json!({ "proxy_username": proxy_username })
            } else {
                json!({
                    "proxy_username": proxy_username,
                    "target_ips": target_ips,
                })
            }
        }
    };

    sqlx::query("INSERT INTO node_commands (id, node_id, action, payload) VALUES ($1, $2, $3, $4)")
        .bind(cmd_id)
        .bind(node_id)
        .bind(action)
        .bind(payload)
        .execute(&state.db)
        .await?;

    state.push_node_event(
        node_id,
        NodeSseEvent::CommandIssued {
            command_id: cmd_id,
            action: action.to_owned(),
            proxy_username: Some(proxy_username.to_owned()),
            target_ips,
            target_inbounds: None,
            max_connections,
        },
    );

    Ok(true)
}

/// A user/IP presence row assigned to its physical or logical node.
#[derive(Debug, Clone, PartialEq, Eq)]
struct AttributedUserSession {
    /// Immutable proxy username.
    proxy_username: String,
    /// Logical or physical node that owns the inbound.
    node_id: Uuid,
    /// Normalized client IP, or empty when unavailable.
    client_ip: String,
    /// Active connections for this user, node, and IP.
    connection_count: u32,
}

/// Distributes per-user connection/IP presence by inbound tag, preserving legacy reports.
fn distribute_user_presence(
    physical_node_id: Uuid,
    inbound_owners: &HashMap<String, Uuid>,
    user_presence: &[UserPresenceReport],
) -> Vec<AttributedUserSession> {
    let mut grouped: HashMap<(String, Uuid, String), u32> = HashMap::new();

    for user in user_presence {
        let mut add = |target_node: Uuid, ip: String, count: u32| {
            if count > 0 {
                let entry = grouped
                    .entry((user.proxy_username.clone(), target_node, ip))
                    .or_insert(0);
                *entry = entry.saturating_add(count);
            }
        };

        if user.active_inbounds.is_empty() {
            // Older agents do not report inbound attribution; keep their sessions on the agent node.
            add_legacy_user_presence(
                physical_node_id,
                &mut add,
                user.active_connections,
                &user.active_ips,
            );
            continue;
        }

        for inbound in &user.active_inbounds {
            let target_node = inbound
                .inbound_tag
                .as_ref()
                .and_then(|tag| inbound_owners.get(tag))
                .copied()
                .unwrap_or(physical_node_id);
            let ip_connection_total = inbound
                .active_ips
                .iter()
                .fold(0_u32, |total, ip| total.saturating_add(ip.connections));
            for ip in &inbound.active_ips {
                add(target_node, ip.ip.clone(), ip.connections);
            }
            // Keep connections whose source IP the core did not expose in the device-independent bucket.
            add(
                target_node,
                String::new(),
                inbound
                    .active_connections
                    .saturating_sub(ip_connection_total),
            );
        }
    }

    grouped
        .into_iter()
        .map(
            |((proxy_username, node_id, client_ip), connection_count)| AttributedUserSession {
                proxy_username,
                node_id,
                client_ip,
                connection_count,
            },
        )
        .collect()
}

/// Adds a legacy aggregate presence report to the physical agent node.
fn add_legacy_user_presence(
    physical_node_id: Uuid,
    add: &mut impl FnMut(Uuid, String, u32),
    active_connections: u32,
    active_ips: &[UserActiveIp],
) {
    if active_ips.is_empty() {
        add(physical_node_id, String::new(), active_connections);
        return;
    }
    let ip_connection_total = active_ips
        .iter()
        .fold(0_u32, |total, ip| total.saturating_add(ip.connections));
    for ip in active_ips {
        add(physical_node_id, ip.ip.clone(), ip.connections);
    }
    add(
        physical_node_id,
        String::new(),
        active_connections.saturating_sub(ip_connection_total),
    );
}

/// Subtracts `relay` service-account connections from node-wide totals and inbound counts.
fn subtract_relay_connections(
    total_connections: u32,
    inbound_connections: &HashMap<String, u32>,
    user_presence: &[UserPresenceReport],
    relay_usernames: &HashSet<&str>,
) -> (u32, HashMap<String, u32>) {
    if relay_usernames.is_empty() {
        return (total_connections, inbound_connections.clone());
    }

    let mut relay_total = 0_u32;
    let mut adjusted_inbounds = inbound_connections.clone();
    for entry in user_presence {
        if !relay_usernames.contains(entry.proxy_username.as_str()) {
            continue;
        }
        relay_total = relay_total.saturating_add(entry.active_connections);
        for inbound in &entry.active_inbounds {
            if let Some(tag) = inbound.inbound_tag.as_ref()
                && let Some(cnt) = adjusted_inbounds.get_mut(tag)
            {
                *cnt = cnt.saturating_sub(inbound.active_connections);
            }
        }
    }

    (
        total_connections.saturating_sub(relay_total),
        adjusted_inbounds,
    )
}

/// Counts distinct active end-user (`account_type = 'user'`) accounts per node in a host family.
fn compute_active_users_per_node(
    physical_node_id: Uuid,
    child_ids: &[Uuid],
    inbound_owners: &HashMap<String, Uuid>,
    user_presence: &[UserPresenceReport],
    relay_usernames: &HashSet<&str>,
) -> HashMap<Uuid, i32> {
    let mut sets: HashMap<Uuid, HashSet<&str>> =
        HashMap::with_capacity(child_ids.len().saturating_add(1));
    sets.insert(physical_node_id, HashSet::new());
    for &cid in child_ids {
        sets.insert(cid, HashSet::new());
    }

    for entry in user_presence {
        if entry.active_connections == 0 || relay_usernames.contains(entry.proxy_username.as_str())
        {
            continue;
        }
        if entry.active_inbounds.is_empty() {
            sets.entry(physical_node_id)
                .or_default()
                .insert(entry.proxy_username.as_str());
            continue;
        }
        for inbound in &entry.active_inbounds {
            if inbound.active_connections == 0 {
                continue;
            }
            let target = inbound
                .inbound_tag
                .as_ref()
                .and_then(|tag| inbound_owners.get(tag))
                .copied()
                .unwrap_or(physical_node_id);
            sets.entry(target)
                .or_default()
                .insert(entry.proxy_username.as_str());
        }
    }

    sets.into_iter()
        .map(|(nid, users)| (nid, i32::try_from(users.len()).unwrap_or(i32::MAX)))
        .collect()
}

/// Synchronizes live sessions across a physical node and its logical children, then enforces limits.
async fn sync_user_node_sessions_and_enforce_limits(
    state: &AppState,
    node_id: Uuid,
    user_presence: &[UserPresenceReport],
    user_by_name: &HashMap<&str, &PresenceUserRow>,
    inbound_owners: &HashMap<String, Uuid>,
) -> AppResult<()> {
    // Presence is reported by the physical agent, while a tagged inbound may belong to a logical
    // child such as "JP-HND-01 via CN-SHA-02". Reset the entire family before applying this snapshot.
    sqlx::query(
        "UPDATE user_node_sessions SET connection_count = 0 WHERE node_id = $1 OR node_id IN (SELECT id FROM nodes WHERE parent_node_id = $1)",
    )
    .bind(node_id)
    .execute(&state.db)
    .await?;

    let attributed = distribute_user_presence(node_id, inbound_owners, user_presence);

    let mut upsert_user_ids: Vec<Uuid> = Vec::new();
    let mut upsert_node_ids: Vec<Uuid> = Vec::new();
    let mut upsert_ips: Vec<String> = Vec::new();
    let mut upsert_conns: Vec<i32> = Vec::new();
    let mut limited_users: HashMap<Uuid, &PresenceUserRow> = HashMap::new();

    for session in attributed {
        let Some(&user) = user_by_name.get(session.proxy_username.as_str()) else {
            continue;
        };
        if user.account_type == "user"
            && (user.max_devices.is_some() || user.max_connections.is_some())
        {
            limited_users.insert(user.id, user);
        }
        upsert_user_ids.push(user.id);
        upsert_node_ids.push(session.node_id);
        upsert_ips.push(session.client_ip);
        upsert_conns.push(i32::try_from(session.connection_count).unwrap_or(i32::MAX));
    }

    if !upsert_user_ids.is_empty() {
        sqlx::query(
            r"
            INSERT INTO user_node_sessions (
                user_id, node_id, client_ip, connection_count, first_seen_at, last_seen_at
            )
            SELECT v.uid, v.nid, v.ip, v.cnt, NOW(), NOW()
            FROM UNNEST($1::uuid[], $2::uuid[], $3::text[], $4::int4[]) AS v(uid, nid, ip, cnt)
            ON CONFLICT (user_id, node_id, client_ip)
            DO UPDATE SET
                connection_count = EXCLUDED.connection_count,
                last_seen_at = NOW()
            ",
        )
        .bind(&upsert_user_ids)
        .bind(&upsert_node_ids)
        .bind(&upsert_ips)
        .bind(&upsert_conns)
        .execute(&state.db)
        .await?;
    }

    for user in limited_users.into_values() {
        enforce_user_limits(state, user).await?;
    }

    Ok(())
}

/// Checks global cross-node device and connection caps for a single user and dispatches kicks/trims.
async fn enforce_user_limits(state: &AppState, user: &PresenceUserRow) -> AppResult<()> {
    if let Some(max_devices) = user.max_devices.filter(|&v| v >= 1) {
        enforce_user_device_limit(state, user, max_devices).await?;
    }
    if let Some(max_connections) = user.max_connections.filter(|&v| v >= 1) {
        enforce_user_connection_limit(state, user, max_connections).await?;
    }
    Ok(())
}

/// Enforces `max_devices` across all online nodes by rejecting newest excess client IPs.
async fn enforce_user_device_limit(
    state: &AppState,
    user: &PresenceUserRow,
    max_devices: i32,
) -> AppResult<()> {
    let active_ips = sqlx::query_as::<_, GlobalActiveIpRow>(
        r"
        SELECT
            s.client_ip,
            ARRAY_AGG(DISTINCT COALESCE(n.parent_node_id, n.id)) AS node_ids
        FROM user_node_sessions s
        JOIN nodes n ON n.id = s.node_id
        WHERE s.user_id = $1
          AND n.status = 'online'
          AND s.client_ip <> ''
          AND s.connection_count > 0
          AND s.last_seen_at >= NOW() - INTERVAL '90 seconds'
        GROUP BY s.client_ip
        ORDER BY MIN(s.first_seen_at) ASC, s.client_ip ASC
        ",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;

    let limit = usize::try_from(max_devices).unwrap_or(usize::MAX);
    if active_ips.len() <= limit {
        return Ok(());
    }

    let mut kicked_ips: HashSet<String> = HashSet::new();
    let mut per_node_targets: HashMap<Uuid, Vec<String>> = HashMap::new();
    for excess in active_ips.into_iter().skip(limit) {
        kicked_ips.insert(excess.client_ip.clone());
        for nid in excess.node_ids {
            per_node_targets
                .entry(nid)
                .or_default()
                .push(excess.client_ip.clone());
        }
    }

    let mut dispatched_nodes = 0_usize;
    for (nid, ips) in &per_node_targets {
        if dispatch_limit_command(
            state,
            *nid,
            "kick_user",
            &user.proxy_username,
            ips.clone(),
            None,
        )
        .await?
        {
            dispatched_nodes = dispatched_nodes.saturating_add(1);
        }
    }

    let kicked_list: Vec<String> = kicked_ips.into_iter().collect();
    if !kicked_list.is_empty() {
        sqlx::query("DELETE FROM user_node_sessions WHERE user_id = $1 AND client_ip = ANY($2)")
            .bind(user.id)
            .bind(&kicked_list)
            .execute(&state.db)
            .await?;
    }

    if dispatched_nodes > 0 {
        let _ = sqlx::query(
            r"
            INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, detail)
            VALUES ($1, NULL, 'user.limit.devices_exceeded', 'user', $2, $3)
            ",
        )
        .bind(Uuid::new_v4())
        .bind(user.id.to_string())
        .bind(json!({
            "proxy_username": user.proxy_username,
            "max_devices": max_devices,
            "kicked_ips": kicked_list,
            "dispatched_nodes": dispatched_nodes,
        }))
        .execute(&state.db)
        .await;
    }

    Ok(())
}

/// Enforces `max_connections` across all online nodes by trimming newest excess connections.
async fn enforce_user_connection_limit(
    state: &AppState,
    user: &PresenceUserRow,
    max_connections: i32,
) -> AppResult<()> {
    let node_conns = sqlx::query_as::<_, GlobalNodeConnRow>(
        r"
        SELECT
            COALESCE(n.parent_node_id, n.id) AS node_id,
            COALESCE(SUM(s.connection_count), 0)::bigint AS conns
        FROM user_node_sessions s
        JOIN nodes n ON n.id = s.node_id
        WHERE s.user_id = $1
          AND n.status = 'online'
        GROUP BY COALESCE(n.parent_node_id, n.id)
        HAVING SUM(s.connection_count) > 0
        ORDER BY conns DESC
        ",
    )
    .bind(user.id)
    .fetch_all(&state.db)
    .await?;

    let total_conns: i64 = node_conns.iter().map(|r| r.conns).sum();
    let cap = i64::from(max_connections);
    if total_conns <= cap {
        return Ok(());
    }

    let mut remaining_excess = total_conns.saturating_sub(cap);
    let mut dispatched_nodes = 0_usize;
    for row in node_conns {
        if remaining_excess <= 0 {
            break;
        }
        let trim_amount = row.conns.min(remaining_excess);
        let keep_on_node =
            u32::try_from(row.conns.saturating_sub(trim_amount).max(0)).unwrap_or(u32::MAX);
        remaining_excess = remaining_excess.saturating_sub(trim_amount);
        if dispatch_limit_command(
            state,
            row.node_id,
            "trim_user_connections",
            &user.proxy_username,
            Vec::new(),
            Some(keep_on_node),
        )
        .await?
        {
            dispatched_nodes = dispatched_nodes.saturating_add(1);
        }
    }

    if dispatched_nodes > 0 {
        let _ = sqlx::query(
            r"
            INSERT INTO audit_logs (id, actor_user_id, action, target_type, target_id, detail)
            VALUES ($1, NULL, 'user.limit.connections_exceeded', 'user', $2, $3)
            ",
        )
        .bind(Uuid::new_v4())
        .bind(user.id.to_string())
        .bind(json!({
            "proxy_username": user.proxy_username,
            "max_connections": max_connections,
            "observed_connections": total_conns,
            "dispatched_nodes": dispatched_nodes,
        }))
        .execute(&state.db)
        .await;
    }

    Ok(())
}

/// Distributes reported Clash API connection counts across a physical node and its logical children.
fn distribute_node_connections(
    physical_node_id: Uuid,
    child_ids: &[Uuid],
    owner_map: &HashMap<String, Uuid>,
    total_connections: u32,
    inbound_connections: &HashMap<String, u32>,
) -> HashMap<Uuid, i32> {
    let mut result = HashMap::with_capacity(child_ids.len().saturating_add(1));
    result.insert(physical_node_id, 0);
    for &cid in child_ids {
        result.insert(cid, 0);
    }

    if inbound_connections.is_empty() {
        result.insert(
            physical_node_id,
            i32::try_from(total_connections).unwrap_or(i32::MAX),
        );
        return result;
    }

    let mut attributed_total: u32 = 0;
    for (tag, &count) in inbound_connections {
        attributed_total = attributed_total.saturating_add(count);
        let target = owner_map.get(tag).copied().unwrap_or(physical_node_id);
        let entry = result.entry(target).or_insert(0);
        *entry = entry.saturating_add(i32::try_from(count).unwrap_or(i32::MAX));
    }

    if total_connections > attributed_total {
        let remainder = total_connections.saturating_sub(attributed_total);
        let entry = result.entry(physical_node_id).or_insert(0);
        *entry = entry.saturating_add(i32::try_from(remainder).unwrap_or(i32::MAX));
    }

    result
}

/// Updates `active_connections` and `active_users` independently for a physical host and logical children,
/// excluding `relay` service-account tunnel connections.
async fn update_node_live_counts(
    state: &AppState,
    physical_node_id: Uuid,
    child_ids: &[Uuid],
    inbound_owners: &HashMap<String, Uuid>,
    report: &NodeStatusReport,
    relay_usernames: &HashSet<&str>,
) -> AppResult<()> {
    let (effective_total_conns, effective_inbound_conns) = subtract_relay_connections(
        report.active_connections,
        &report.inbound_connections,
        &report.user_presence,
        relay_usernames,
    );

    let per_node_conns = distribute_node_connections(
        physical_node_id,
        child_ids,
        inbound_owners,
        effective_total_conns,
        &effective_inbound_conns,
    );
    let per_node_users = compute_active_users_per_node(
        physical_node_id,
        child_ids,
        inbound_owners,
        &report.user_presence,
        relay_usernames,
    );

    let mut ids = Vec::with_capacity(per_node_conns.len());
    let mut counts = Vec::with_capacity(per_node_conns.len());
    let mut user_counts = Vec::with_capacity(per_node_conns.len());
    for (nid, cnt) in per_node_conns {
        ids.push(nid);
        counts.push(cnt);
        user_counts.push(per_node_users.get(&nid).copied().unwrap_or(0));
    }

    sqlx::query(
        r"
        UPDATE nodes AS n
        SET active_connections = v.cnt,
            active_users = v.users
        FROM UNNEST($1::uuid[], $2::int4[], $3::int4[]) AS v(id, cnt, users)
        WHERE n.id = v.id
        ",
    )
    .bind(&ids)
    .bind(&counts)
    .bind(&user_counts)
    .execute(&state.db)
    .await?;

    Ok(())
}

/// Applies node-family liveness/connection/session updates from a status report.
async fn apply_node_status_report(
    state: &AppState,
    physical_node_id: Uuid,
    report: &NodeStatusReport,
) -> AppResult<()> {
    let child_ids: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM nodes WHERE parent_node_id = $1")
        .bind(physical_node_id)
        .fetch_all(&state.db)
        .await?;

    let inbound_owners_rows: Vec<(String, Uuid)> = sqlx::query_as(
        r"
        SELECT tag, node_id
        FROM node_inbounds
        WHERE node_id = $1 OR node_id = ANY($2)
        ",
    )
    .bind(physical_node_id)
    .bind(&child_ids)
    .fetch_all(&state.db)
    .await?;
    let inbound_owners: HashMap<String, Uuid> = inbound_owners_rows.into_iter().collect();

    let usernames: Vec<String> = report
        .user_presence
        .iter()
        .map(|entry| entry.proxy_username.clone())
        .collect();
    let resolved_users = if usernames.is_empty() {
        Vec::new()
    } else {
        sqlx::query_as::<_, PresenceUserRow>(
            r"
            SELECT id, proxy_username, account_type, max_devices, max_connections
            FROM users
            WHERE deleted_at IS NULL
              AND proxy_username = ANY($1)
            ",
        )
        .bind(&usernames)
        .fetch_all(&state.db)
        .await?
    };
    let user_by_name: HashMap<&str, &PresenceUserRow> = resolved_users
        .iter()
        .map(|u| (u.proxy_username.as_str(), u))
        .collect();
    let relay_usernames: HashSet<&str> = resolved_users
        .iter()
        .filter(|u| u.account_type != "user")
        .map(|u| u.proxy_username.as_str())
        .collect();

    update_node_live_counts(
        state,
        physical_node_id,
        &child_ids,
        &inbound_owners,
        report,
        &relay_usernames,
    )
    .await?;
    sync_user_node_sessions_and_enforce_limits(
        state,
        physical_node_id,
        &report.user_presence,
        &user_by_name,
        &inbound_owners,
    )
    .await
}

/// `POST /api/open/v1/report/status` - returns `204 No Content` when idle or `200 OK` with actions.
pub async fn open_report_status(
    State(state): State<AppState>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Response> {
    let node = authenticate_node(&state, &method, &uri, &headers, &body).await?;
    let report: NodeStatusReport = serde_json::from_slice(&body)
        .map_err(|e| AppError::BadRequest(format!("invalid status report JSON: {e}")))?;

    let cadence_str = match report.cadence_mode {
        ReportCadenceMode::Eco => "eco",
        ReportCadenceMode::Realtime => "realtime",
    };

    sqlx::query(
        r"
        UPDATE nodes
        SET status = 'online',
            cadence_mode = $2,
            agent_version = $3,
            singbox_version = $4,
            cpu_pct = CASE WHEN id = $1 THEN $5 ELSE cpu_pct END,
            mem_pct = CASE WHEN id = $1 THEN $6 ELSE mem_pct END,
            mem_used_mib = CASE WHEN id = $1 THEN $7 ELSE mem_used_mib END,
            uptime_secs = $8,
            last_seen_at = NOW(),
            updated_at = NOW()
        WHERE id = $1 OR parent_node_id = $1
        ",
    )
    .bind(node.id)
    .bind(cadence_str)
    .bind(&report.agent_version)
    .bind(&report.singbox_version)
    .bind(report.cpu_pct)
    .bind(report.mem_pct)
    .bind(i32::try_from(report.mem_used_mib).unwrap_or(i32::MAX))
    .bind(i64::try_from(report.uptime_secs).unwrap_or(i64::MAX))
    .execute(&state.db)
    .await?;

    apply_node_status_report(&state, node.id, &report).await?;

    state.mark_ws_dirty();

    let actions = collect_pending_actions(
        &state,
        &node,
        report.config_revision,
        report.user_revision,
        report.cadence_mode,
    )
    .await?;

    if actions.is_empty() {
        return Ok(StatusCode::NO_CONTENT.into_response());
    }

    Ok(Json(ReportAckResponse {
        latest_config_revision: node.config_revision,
        latest_user_revision: node.user_revision,
        actions,
    })
    .into_response())
}

/// `POST /api/open/v1/report/telemetry` - idempotent batch ingestion returning `204` or `200`.
pub async fn open_report_telemetry(
    State(state): State<AppState>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<Response> {
    let node = authenticate_node(&state, &method, &uri, &headers, &body).await?;
    let batch: TelemetryBatchRequest = serde_json::from_slice(&body)
        .map_err(|e| AppError::BadRequest(format!("invalid telemetry batch JSON: {e}")))?;

    let _ = ingest_telemetry_batch(&state, node.id, &batch).await?;

    sqlx::query("UPDATE nodes SET status = 'online', last_seen_at = NOW() WHERE id = $1 OR parent_node_id = $1")
        .bind(node.id)
        .execute(&state.db)
        .await?;

    let actions = collect_pending_actions(
        &state,
        &node,
        batch.config_revision,
        batch.user_revision,
        state.desired_cadence_mode(),
    )
    .await?;

    if actions.is_empty() {
        return Ok(StatusCode::NO_CONTENT.into_response());
    }

    Ok(Json(ReportAckResponse {
        latest_config_revision: node.config_revision,
        latest_user_revision: node.user_revision,
        actions,
    })
    .into_response())
}

/// `GET /api/open/v1/events` - persistent SSE stream for instant node push notifications.
pub async fn open_sse_events(
    State(state): State<AppState>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> AppResult<Response> {
    let node = authenticate_node(&state, &method, &uri, &headers, &[]).await?;
    let rx = state.node_sse_sender(node.id).subscribe();

    let stream = unfold(rx, |mut rx| async move {
        loop {
            match rx.recv().await {
                Ok(ev) => {
                    let name = ev.event_name();
                    if let Ok(data) = serde_json::to_string(&ev) {
                        return Some((
                            Ok::<Event, std::convert::Infallible>(
                                Event::default().event(name).data(data),
                            ),
                            rx,
                        ));
                    }
                }
                Err(RecvError::Lagged(_)) => {}
                Err(RecvError::Closed) => return None,
            }
        }
    });

    Ok((
        [
            (
                header::HeaderName::from_static("x-accel-buffering"),
                HeaderValue::from_static("no"),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
        ],
        Sse::new(stream).keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(25))
                .text("keep-alive"),
        ),
    )
        .into_response())
}

/// `POST /api/open/v1/commands/{id}/ack` - marks an executed command acknowledged (`204 No Content`).
pub async fn open_ack_command(
    State(state): State<AppState>,
    Path(command_id): Path<Uuid>,
    method: Method,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<StatusCode> {
    let node = authenticate_node(&state, &method, &uri, &headers, &body).await?;
    let payload: CommandAckRequest = serde_json::from_slice(&body)
        .map_err(|e| AppError::BadRequest(format!("invalid command ack JSON: {e}")))?;

    let status = if payload.success { "acked" } else { "failed" };
    sqlx::query(
        r"
        UPDATE node_commands
        SET status = $3, result_message = $4, acked_at = NOW()
        WHERE id = $1 AND node_id = $2
        ",
    )
    .bind(command_id)
    .bind(node.id)
    .bind(status)
    .bind(payload.message)
    .execute(&state.db)
    .await?;

    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use aethergate_protocol::UserInboundPresence;

    #[test]
    fn distribute_node_connections_assigns_logical_nodes_independently() {
        let physical = Uuid::new_v4();
        let logical_a = Uuid::new_v4();
        let logical_b = Uuid::new_v4();

        let owner_map = HashMap::from([
            ("in-phys".to_owned(), physical),
            ("in-cernet-vless".to_owned(), logical_a),
            ("in-cernet-hy2".to_owned(), logical_a),
            ("in-relay-tuic".to_owned(), logical_b),
        ]);
        let inbound_conns = HashMap::from([
            ("in-phys".to_owned(), 2),
            ("in-cernet-vless".to_owned(), 3),
            ("in-cernet-hy2".to_owned(), 4),
            ("in-relay-tuic".to_owned(), 5),
        ]);

        let result = distribute_node_connections(
            physical,
            &[logical_a, logical_b],
            &owner_map,
            14,
            &inbound_conns,
        );
        assert_eq!(result.get(&physical), Some(&2));
        assert_eq!(result.get(&logical_a), Some(&7));
        assert_eq!(result.get(&logical_b), Some(&5));
    }

    #[test]
    fn distribute_node_connections_falls_back_for_legacy_agent() {
        let physical = Uuid::new_v4();
        let logical = Uuid::new_v4();
        let result =
            distribute_node_connections(physical, &[logical], &HashMap::new(), 9, &HashMap::new());
        assert_eq!(result.get(&physical), Some(&9));
        assert_eq!(result.get(&logical), Some(&0));
    }

    #[test]
    fn distribute_user_presence_assigns_relay_inbound_to_logical_node() {
        let physical = Uuid::new_v4();
        let logical_via = Uuid::new_v4();
        let logical_direct = Uuid::new_v4();
        let owners = HashMap::from([
            ("in-hy2-relay".to_owned(), logical_via),
            ("in-vless-relay".to_owned(), logical_via),
            ("in-hy2-cernet".to_owned(), logical_direct),
        ]);
        let presence = vec![UserPresenceReport {
            proxy_username: "ag_alice".to_owned(),
            active_connections: 6,
            active_ips: vec![UserActiveIp {
                ip: "203.0.113.10".to_owned(),
                connections: 6,
            }],
            active_inbounds: vec![
                UserInboundPresence {
                    inbound_tag: Some("in-hy2-relay".to_owned()),
                    active_connections: 2,
                    active_ips: vec![UserActiveIp {
                        ip: "203.0.113.10".to_owned(),
                        connections: 2,
                    }],
                },
                UserInboundPresence {
                    inbound_tag: Some("in-vless-relay".to_owned()),
                    active_connections: 3,
                    active_ips: vec![UserActiveIp {
                        ip: "203.0.113.10".to_owned(),
                        connections: 3,
                    }],
                },
                UserInboundPresence {
                    inbound_tag: Some("in-hy2-cernet".to_owned()),
                    active_connections: 1,
                    active_ips: vec![UserActiveIp {
                        ip: "198.51.100.8".to_owned(),
                        connections: 1,
                    }],
                },
            ],
        }];

        let sessions = distribute_user_presence(physical, &owners, &presence);
        assert_eq!(sessions.len(), 2);
        assert!(sessions.contains(&AttributedUserSession {
            proxy_username: "ag_alice".to_owned(),
            node_id: logical_via,
            client_ip: "203.0.113.10".to_owned(),
            connection_count: 5,
        }));
        assert!(sessions.contains(&AttributedUserSession {
            proxy_username: "ag_alice".to_owned(),
            node_id: logical_direct,
            client_ip: "198.51.100.8".to_owned(),
            connection_count: 1,
        }));
        assert_eq!(sessions.iter().map(|s| s.connection_count).sum::<u32>(), 6);
    }

    #[test]
    fn distribute_user_presence_preserves_legacy_reports_on_physical_node() {
        let physical = Uuid::new_v4();
        let presence = vec![UserPresenceReport {
            proxy_username: "ag_legacy".to_owned(),
            active_connections: 2,
            active_ips: vec![UserActiveIp {
                ip: "192.0.2.10".to_owned(),
                connections: 2,
            }],
            active_inbounds: Vec::new(),
        }];
        let sessions = distribute_user_presence(physical, &HashMap::new(), &presence);
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].node_id, physical);
        assert_eq!(sessions[0].client_ip, "192.0.2.10");
        assert_eq!(sessions[0].connection_count, 2);
    }

    #[test]
    fn build_kick_user_ack_action_encodes_scoped_username_only_when_inbounds_present() {
        let cmd_id = Uuid::new_v4();
        let scoped = build_kick_user_ack_action(
            cmd_id,
            &json!({
                "proxy_username": "ag_alice",
                "target_ips": ["203.0.113.10"],
                "target_inbounds": ["in-hy2-relay"]
            }),
        );
        assert_eq!(
            scoped,
            Some(ReportAckAction::KickUser {
                command_id: cmd_id,
                proxy_username: encode_scoped_kick_proxy_username("ag_alice"),
                target_ips: vec!["203.0.113.10".to_owned()],
                target_inbounds: Some(vec!["in-hy2-relay".to_owned()]),
            })
        );

        let unrestricted = build_kick_user_ack_action(
            cmd_id,
            &json!({
                "proxy_username": "ag_alice",
                "target_ips": ["203.0.113.10"]
            }),
        );
        assert_eq!(
            unrestricted,
            Some(ReportAckAction::KickUser {
                command_id: cmd_id,
                proxy_username: "ag_alice".to_owned(),
                target_ips: vec!["203.0.113.10".to_owned()],
                target_inbounds: None,
            })
        );
    }

    #[test]
    fn relay_connections_are_excluded_from_node_live_counts() {
        let physical = Uuid::new_v4();
        let logical_via = Uuid::new_v4();
        let inbound_owners = HashMap::from([
            ("in-hy2-443".to_owned(), physical),
            ("in-vless-443".to_owned(), physical),
            ("in-hy2-relay".to_owned(), logical_via),
        ]);
        let inbound_conns = HashMap::from([
            ("in-hy2-443".to_owned(), 40),
            ("in-vless-443".to_owned(), 30),
        ]);
        let presence = vec![
            UserPresenceReport {
                proxy_username: "ag_relay".to_owned(),
                active_connections: 38,
                active_ips: Vec::new(),
                active_inbounds: vec![UserInboundPresence {
                    inbound_tag: Some("in-hy2-443".to_owned()),
                    active_connections: 38,
                    active_ips: Vec::new(),
                }],
            },
            UserPresenceReport {
                proxy_username: "ag_alice".to_owned(),
                active_connections: 32,
                active_ips: Vec::new(),
                active_inbounds: vec![
                    UserInboundPresence {
                        inbound_tag: Some("in-hy2-443".to_owned()),
                        active_connections: 2,
                        active_ips: Vec::new(),
                    },
                    UserInboundPresence {
                        inbound_tag: Some("in-vless-443".to_owned()),
                        active_connections: 30,
                        active_ips: Vec::new(),
                    },
                ],
            },
        ];
        let relays = HashSet::from(["ag_relay"]);

        let (eff_total, eff_inbounds) =
            subtract_relay_connections(70, &inbound_conns, &presence, &relays);
        assert_eq!(eff_total, 32);
        assert_eq!(eff_inbounds.get("in-hy2-443"), Some(&2));
        assert_eq!(eff_inbounds.get("in-vless-443"), Some(&30));

        let active_users = compute_active_users_per_node(
            physical,
            &[logical_via],
            &inbound_owners,
            &presence,
            &relays,
        );
        assert_eq!(active_users.get(&physical), Some(&1));
        assert_eq!(active_users.get(&logical_via), Some(&0));
    }

    #[test]
    fn adaptive_candidate_generation_covers_enabled_parent_protocols() {
        let relay = DbRelayCredentialRow {
            proxy_uuid: Uuid::new_v4(),
            proxy_password: "relay-password".to_owned(),
        };
        let seed = RelaySeed {
            tag: "jp-anytls",
            server: "arts-jp-hnd-01.proxy.restart.org.cn",
            bind_interface: Some("pppoe-wan".to_owned()),
            routing_mark: None,
            preferred_password: Some("relay-password"),
            server_name: Some("arts-jp-hnd-01.proxy.restart.org.cn".to_owned()),
            insecure: false,
            alpn: Vec::new(),
        };
        let mut used = HashSet::from(["jp-anytls".to_owned()]);

        let vless = build_adaptive_candidate(
            &seed,
            "arts-jp-hnd-01.proxy.restart.org.cn",
            40000,
            InboundProtocolConfig::VlessReality {
                server_name: "www.yahoo.co.jp".to_owned(),
                handshake_server: "www.yahoo.co.jp".to_owned(),
                handshake_port: 443,
                private_key: "private".to_owned(),
                public_key: "public-key".to_owned(),
                short_ids: vec!["0123456789abcdef".to_owned()],
                flow: "xtls-rprx-vision".to_owned(),
                fingerprint: "chrome".to_owned(),
                alpn: Vec::new(),
                max_time_difference: None,
            },
            &relay,
            &mut used,
        );
        assert!(vless.is_some());
        if let Some((tag, candidate)) = vless {
            assert_eq!(tag, "jp-anytls-vless");
            assert!(matches!(candidate, OutboundSpec::Vless { .. }));
            if let OutboundSpec::Vless {
                uuid,
                server_port,
                bind_interface,
                public_key,
                ..
            } = candidate
            {
                assert_eq!(uuid, relay.proxy_uuid);
                assert_eq!(server_port, 40000);
                assert_eq!(bind_interface.as_deref(), Some("pppoe-wan"));
                assert_eq!(public_key.as_deref(), Some("public-key"));
            }
        }

        let ss = build_adaptive_candidate(
            &seed,
            "arts-jp-hnd-01.proxy.restart.org.cn",
            40009,
            InboundProtocolConfig::Shadowsocks {
                method: "2022-blake3-aes-128-gcm".to_owned(),
                server_psk: "AAAAAAAAAAAAAAAAAAAAAA==".to_owned(),
            },
            &relay,
            &mut used,
        );
        assert!(ss.is_some());
        if let Some((tag, candidate)) = ss {
            assert_eq!(tag, "jp-anytls-ss");
            assert!(matches!(candidate, OutboundSpec::Shadowsocks { .. }));
        }
    }
}
