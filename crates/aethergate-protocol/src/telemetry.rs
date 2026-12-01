//! Telemetry reporting DTOs shared between `aethergate-agent` and `aethergate-server`.
//!
//! Supports adaptive `Eco` (30s) / `Realtime` (5s) reporting cadences, idempotent batch
//! deduplication via `batch_id`, and `204 No Content` / `200 OK` control-plane responses.

use std::collections::HashMap;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::protocol::ProtocolType;

/// Reporting cadence requested by the control plane or selected by the node agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ReportCadenceMode {
    /// Low-bandwidth mode (default 30s intervals, zero-traffic silence).
    #[default]
    Eco,
    /// High-frequency mode (5s intervals while an admin is watching live metrics).
    Realtime,
}

/// Active client source IP and connection count observed for a user on a node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserActiveIp {
    /// Normalized client source IP address.
    pub ip: String,
    /// Active connection count originating from this IP.
    pub connections: u32,
}

/// Active user presence attributed to one sing-box inbound.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserInboundPresence {
    /// Inbound tag, or `None` when the Clash API did not identify the inbound.
    #[serde(default)]
    pub inbound_tag: Option<String>,
    /// Active connections for this user on this inbound.
    pub active_connections: u32,
    /// Per-client-IP counts for this user on this inbound.
    #[serde(default)]
    pub active_ips: Vec<UserActiveIp>,
}

/// Per-user real-time connection and source-IP presence reported in [`NodeStatusReport`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UserPresenceReport {
    /// Immutable proxy username (`users.proxy_username`).
    pub proxy_username: String,
    /// Current active connections observed for this user across the node.
    pub active_connections: u32,
    /// Deduplicated active client source IPs observed for this user across the node.
    #[serde(default)]
    pub active_ips: Vec<UserActiveIp>,
    /// Per-inbound counts and IPs, allowing the server to attribute logical-node sessions.
    #[serde(default)]
    pub active_inbounds: Vec<UserInboundPresence>,
}

/// Periodic node health and resource status payload sent to `POST /api/open/v1/report/status`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NodeStatusReport {
    /// Report creation timestamp in UTC.
    pub reported_at: DateTime<Utc>,
    /// Agent binary version string.
    pub agent_version: String,
    /// Managed `sing-box` binary version string.
    pub singbox_version: String,
    /// Current `sing-box` child process uptime in seconds.
    pub uptime_secs: u64,
    /// CPU utilization percentage (`0.0..=100.0`).
    pub cpu_pct: f32,
    /// Memory utilization percentage (`0.0..=100.0`).
    pub mem_pct: f32,
    /// Resident memory used in MiB.
    pub mem_used_mib: u32,
    /// Current active TCP/UDP proxy connections count from Clash API.
    pub active_connections: u32,
    /// Active TCP/UDP proxy connections grouped by inbound tag (`inbound_tag -> count`).
    #[serde(default)]
    pub inbound_connections: HashMap<String, u32>,
    /// Currently active user count on the node.
    pub active_users: u32,
    /// Per-user live connection counts and source IPs from Clash API.
    #[serde(default)]
    pub user_presence: Vec<UserPresenceReport>,
    /// Currently applied config revision on the node.
    pub config_revision: i64,
    /// Currently applied user sync revision on the node.
    pub user_revision: i64,
    /// Current agent reporting cadence mode.
    pub cadence_mode: ReportCadenceMode,
}

/// Per-user traffic and instantaneous bandwidth delta sample for a reporting window.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TelemetrySample {
    /// Immutable proxy username (`users.proxy_username`), matching `sing-box` user identity.
    pub proxy_username: String,
    /// Uplink bytes delta during this window (client -> node).
    pub uplink_bytes: u64,
    /// Downlink bytes delta during this window (node -> client).
    pub downlink_bytes: u64,
    /// Average uplink rate in bytes/sec during this window.
    pub uplink_bps: u64,
    /// Average downlink rate in bytes/sec during this window.
    pub downlink_bps: u64,
    /// Active connections observed for this user at window end.
    pub active_connections: u32,
    /// Inbound tags where this user had active connections during this reporting window.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub active_inbounds: Vec<String>,
}

/// Per-inbound protocol traffic delta slice for protocol analytics.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct InboundTelemetrySlice {
    /// Inbound tag (e.g., `"in-vless-443"`).
    pub inbound_tag: String,
    /// Protocol family for this inbound.
    pub protocol: ProtocolType,
    /// Uplink bytes delta across all users on this inbound.
    pub uplink_bytes: u64,
    /// Downlink bytes delta across all users on this inbound.
    pub downlink_bytes: u64,
}

/// Idempotent telemetry batch sent to `POST /api/open/v1/report/telemetry`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TelemetryBatchRequest {
    /// Unique idempotency key for WAL replay deduplication.
    pub batch_id: Uuid,
    /// Reporting interval start timestamp (UTC).
    pub window_start: DateTime<Utc>,
    /// Reporting interval end timestamp (UTC).
    pub window_end: DateTime<Utc>,
    /// Elapsed window duration in milliseconds.
    pub window_ms: u32,
    /// Currently applied config revision.
    pub config_revision: i64,
    /// Currently applied user revision.
    pub user_revision: i64,
    /// Per-user traffic samples (zero-byte users are omitted).
    pub user_samples: Vec<TelemetrySample>,
    /// Per-inbound traffic slices (zero-byte inbounds are omitted).
    #[serde(default)]
    pub inbound_slices: Vec<InboundTelemetrySlice>,
}

/// Marker used to encode inbound-scoped kicks without old Agents mistaking them for global kicks.
pub const SCOPED_KICK_PROXY_USERNAME_PREFIX: &str = "__aethergate_scoped_kick_v1__:";

/// Encodes a username for a scoped kick so older Agents safely treat it as an unknown username.
#[must_use]
pub fn encode_scoped_kick_proxy_username(proxy_username: &str) -> String {
    if proxy_username.starts_with(SCOPED_KICK_PROXY_USERNAME_PREFIX) {
        proxy_username.to_owned()
    } else {
        format!("{SCOPED_KICK_PROXY_USERNAME_PREFIX}{proxy_username}")
    }
}

/// Decodes a scoped-kick username marker, returning the real proxy username when present.
#[must_use]
pub fn decode_scoped_kick_proxy_username(encoded: &str) -> Option<&str> {
    encoded
        .strip_prefix(SCOPED_KICK_PROXY_USERNAME_PREFIX)
        .filter(|username| !username.is_empty())
}

/// Control-plane action piggybacked on `200 OK` report acknowledgements when work is pending.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum ReportAckAction {
    /// Switch the agent's telemetry cadence mode (`eco` or `realtime`).
    SwitchCadence {
        /// Target cadence mode.
        mode: ReportCadenceMode,
    },
    /// Fetch updated node configuration (`GET /api/open/v1/config`).
    SyncConfig {
        /// Latest server config revision.
        target_revision: i64,
    },
    /// Fetch incremental user delta (`GET /api/open/v1/users?since_rev=...`).
    SyncUsers {
        /// Latest server user revision.
        target_revision: i64,
    },
    /// Immediately kick a user's active connections via local Clash API (optionally scoped by IP/inbound).
    KickUser {
        /// Command identifier to ack on `/commands/{id}/ack`.
        command_id: Uuid,
        /// Immutable proxy username (or scoped marker-encoded username) to disconnect.
        proxy_username: String,
        /// Optional source IPs to disconnect; empty disconnects all matching user connections.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        target_ips: Vec<String>,
        /// Optional inbound tags to restrict this kick to; `None` targets all local inbounds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_inbounds: Option<Vec<String>>,
    },
    /// Trim excess active connections for a user down to `max_connections` via local Clash API.
    TrimUserConnections {
        /// Command identifier to ack on `/commands/{id}/ack`.
        command_id: Uuid,
        /// Immutable proxy username to trim.
        proxy_username: String,
        /// Maximum active connections to retain on this node.
        max_connections: u32,
    },
    /// Trigger an immediate `sing-box` reload.
    ReloadSingbox {
        /// Command identifier to ack on `/commands/{id}/ack`.
        command_id: Uuid,
    },
}

/// Optional `200 OK` JSON response body returned by report endpoints when actions are queued.
/// When no actions are needed, the server returns `204 No Content` (0 bytes) to save egress.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReportAckResponse {
    /// Server-side latest config revision.
    pub latest_config_revision: i64,
    /// Server-side latest user revision.
    pub latest_user_revision: i64,
    /// Pending actions for the agent to execute.
    #[serde(default)]
    pub actions: Vec<ReportAckAction>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telemetry_batch_serializes_cleanly() {
        let now = Utc::now();
        let batch = TelemetryBatchRequest {
            batch_id: Uuid::new_v4(),
            window_start: now,
            window_end: now,
            window_ms: 5000,
            config_revision: 3,
            user_revision: 12,
            user_samples: vec![TelemetrySample {
                proxy_username: "ag_u01".to_owned(),
                uplink_bytes: 1024,
                downlink_bytes: 4096,
                uplink_bps: 204,
                downlink_bps: 819,
                active_connections: 2,
                active_inbounds: vec!["in-hy2-8443".to_owned()],
            }],
            inbound_slices: vec![InboundTelemetrySlice {
                inbound_tag: "in-hy2-8443".to_owned(),
                protocol: ProtocolType::Hysteria2,
                uplink_bytes: 1024,
                downlink_bytes: 4096,
            }],
        };

        let json = serde_json::to_string(&batch);
        assert!(json.is_ok());
        let Ok(encoded) = json else {
            return;
        };
        let decoded: Result<TelemetryBatchRequest, _> = serde_json::from_str(&encoded);
        assert!(decoded.is_ok());
        if let Ok(value) = decoded {
            assert_eq!(value, batch);
        }
    }

    #[test]
    fn node_status_and_ack_actions_roundtrip_presence_and_limits() {
        let report = NodeStatusReport {
            reported_at: Utc::now(),
            agent_version: "0.1.0".to_owned(),
            singbox_version: "1.12.0".to_owned(),
            uptime_secs: 42,
            cpu_pct: 12.5,
            mem_pct: 40.0,
            mem_used_mib: 256,
            active_connections: 3,
            inbound_connections: HashMap::new(),
            active_users: 1,
            user_presence: vec![UserPresenceReport {
                proxy_username: "ag_u01".to_owned(),
                active_connections: 3,
                active_ips: vec![UserActiveIp {
                    ip: "203.0.113.10".to_owned(),
                    connections: 3,
                }],
                active_inbounds: vec![UserInboundPresence {
                    inbound_tag: Some("in-jp-via-cn".to_owned()),
                    active_connections: 3,
                    active_ips: vec![UserActiveIp {
                        ip: "203.0.113.10".to_owned(),
                        connections: 3,
                    }],
                }],
            }],
            config_revision: 1,
            user_revision: 2,
            cadence_mode: ReportCadenceMode::Realtime,
        };
        let encoded = serde_json::to_string(&report);
        assert!(encoded.is_ok());
        if let Ok(json) = encoded {
            let decoded: Result<NodeStatusReport, _> = serde_json::from_str(&json);
            assert!(decoded.is_ok());
            if let Ok(val) = decoded {
                assert_eq!(val.user_presence, report.user_presence);
            }
        }

        let ack = ReportAckResponse {
            latest_config_revision: 1,
            latest_user_revision: 2,
            actions: vec![
                ReportAckAction::KickUser {
                    command_id: Uuid::new_v4(),
                    proxy_username: encode_scoped_kick_proxy_username("ag_u01"),
                    target_ips: vec!["203.0.113.10".to_owned()],
                    target_inbounds: Some(vec!["in-relay".to_owned()]),
                },
                ReportAckAction::TrimUserConnections {
                    command_id: Uuid::new_v4(),
                    proxy_username: "ag_u01".to_owned(),
                    max_connections: 50,
                },
            ],
        };
        let ack_json = serde_json::to_string(&ack);
        assert!(ack_json.is_ok());
        if let Ok(encoded_ack) = ack_json {
            let decoded_ack: Result<ReportAckResponse, _> = serde_json::from_str(&encoded_ack);
            assert_eq!(decoded_ack.ok(), Some(ack));
        }
    }

    #[test]
    fn scoped_kick_username_marker_roundtrips_safely() {
        let encoded = encode_scoped_kick_proxy_username("ag_alice");
        assert_eq!(
            decode_scoped_kick_proxy_username(&encoded),
            Some("ag_alice")
        );
        assert_eq!(encode_scoped_kick_proxy_username(&encoded), encoded);
        assert_eq!(decode_scoped_kick_proxy_username("ag_alice"), None);
        assert_eq!(
            decode_scoped_kick_proxy_username(SCOPED_KICK_PROXY_USERNAME_PREFIX),
            None
        );
    }
}
