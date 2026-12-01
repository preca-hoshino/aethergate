//! Server-Sent Events (SSE) push payload definitions for `GET /api/open/v1/events`.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::telemetry::ReportCadenceMode;

/// Typed SSE event emitted by the control plane to connected node agents.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "event", content = "data", rename_all = "snake_case")]
pub enum NodeSseEvent {
    /// Node configuration or TLS profile changed; agent should pull `/api/open/v1/config`.
    ConfigChanged {
        /// Latest config revision on the control plane.
        config_revision: i64,
    },
    /// One or more user grants/credentials changed; agent should pull `/api/open/v1/users`.
    UserDeltaAvailable {
        /// Latest user sync revision on the control plane.
        user_revision: i64,
    },
    /// Administrative command queued for immediate execution.
    CommandIssued {
        /// Command identifier to acknowledge after execution.
        command_id: Uuid,
        /// Command action kind (`kick_user`, `trim_user_connections`, `reload_singbox`, `sync_now`).
        action: String,
        /// Optional target `proxy_username` for `kick_user` or `trim_user_connections`.
        proxy_username: Option<String>,
        /// Optional client source IP filter for targeted `kick_user`.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        target_ips: Vec<String>,
        /// Optional inbound tags restricting `kick_user` to specific logical-node inbounds.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        target_inbounds: Option<Vec<String>>,
        /// Optional connection cap for `trim_user_connections`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        max_connections: Option<u32>,
    },
    /// Control plane requests switching between `eco` and `realtime` cadence.
    SwitchCadence {
        /// Target reporting cadence mode.
        mode: ReportCadenceMode,
    },
    /// Lightweight keep-alive heartbeat.
    Heartbeat {
        /// Server UTC timestamp.
        server_time: DateTime<Utc>,
    },
}

impl NodeSseEvent {
    /// Returns the SSE event name (`event:` line) matching the variant.
    #[must_use]
    pub const fn event_name(&self) -> &'static str {
        match self {
            Self::ConfigChanged { .. } => "config_changed",
            Self::UserDeltaAvailable { .. } => "user_delta_available",
            Self::CommandIssued { .. } => "command_issued",
            Self::SwitchCadence { .. } => "switch_cadence",
            Self::Heartbeat { .. } => "heartbeat",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sse_event_names_match_variants() {
        let ev = NodeSseEvent::SwitchCadence {
            mode: ReportCadenceMode::Realtime,
        };
        assert_eq!(ev.event_name(), "switch_cadence");
        let serialized = serde_json::to_string(&ev);
        assert!(serialized.is_ok());
    }

    #[test]
    fn command_issued_roundtrips_with_and_without_target_inbounds() {
        let scoped = NodeSseEvent::CommandIssued {
            command_id: Uuid::new_v4(),
            action: "kick_user".to_owned(),
            proxy_username: Some("__aethergate_scoped_kick_v1__:ag_u01".to_owned()),
            target_ips: vec!["203.0.113.10".to_owned()],
            target_inbounds: Some(vec!["in-relay".to_owned()]),
            max_connections: None,
        };
        let encoded = serde_json::to_string(&scoped);
        assert!(encoded.is_ok());
        if let Ok(json) = encoded {
            let decoded: Result<NodeSseEvent, _> = serde_json::from_str(&json);
            assert_eq!(decoded.ok(), Some(scoped));
        }

        let legacy_json = r#"{"event":"command_issued","data":{"command_id":"00000000-0000-0000-0000-000000000001","action":"kick_user","proxy_username":"ag_u01"}}"#;
        let decoded_legacy: Result<NodeSseEvent, _> = serde_json::from_str(legacy_json);
        assert_eq!(
            decoded_legacy.ok(),
            Some(NodeSseEvent::CommandIssued {
                command_id: Uuid::from_u128(1),
                action: "kick_user".to_owned(),
                proxy_username: Some("ag_u01".to_owned()),
                target_ips: Vec::new(),
                target_inbounds: None,
                max_connections: None,
            })
        );
    }
}
