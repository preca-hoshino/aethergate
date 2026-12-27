//! Shared protocol contracts, 4-protocol `sing-box` 1.12+ compiler, HMAC auth,
//! and Hysteria 2-inspired Open API DTOs for Æthergate.

pub mod compiler;
pub mod hmac;
pub mod open_api;
pub mod protocol;
pub mod sse;
pub mod telemetry;

pub use compiler::{
    CompileError, LocalAgentOverrides, compile_singbox_config, compute_deterministic_etag,
    validate_inbound_ports,
};
pub use hmac::{
    DEFAULT_MAX_TIMESTAMP_SKEW_SECS, HEADER_NODE_ID, HEADER_NONCE, HEADER_SIGNATURE,
    HEADER_TIMESTAMP, HmacAuthError, VerifyRequestParams, build_canonical_string, sha256_hex,
    sign_request, verify_request,
};
pub use open_api::{
    ClientAuthRequest, ClientAuthResponse, CommandAckRequest, ConfigFormat, NodeAuthVerifyResponse,
    NodeConfigResponse, NodeUsersSyncResponse, UserDeltaEntry, UserDeltaOpKind, UserSyncMode,
};
pub use protocol::{
    AuthorizedUserCredential, DEFAULT_URLTEST_PROBE_URL, DnsRouteProfile, Hy2ObfsConfig,
    InboundProtocolConfig, MIN_URLTEST_PROBE_INTERVAL_SECS, NodeInboundSpec, NodeTemplate,
    OutboundSpec, ProtocolType, SS2022_METHODS, TlsProfile, TransportLayer, derive_ss2022_user_psk,
    ss2022_client_password, ss2022_key_len,
};
pub use sse::NodeSseEvent;
pub use telemetry::{
    InboundTelemetrySlice, NodeStatusReport, ReportAckAction, ReportAckResponse, ReportCadenceMode,
    SCOPED_KICK_PROXY_USERNAME_PREFIX, TelemetryBatchRequest, TelemetrySample, UserActiveIp,
    UserInboundPresence, UserPresenceReport, decode_scoped_kick_proxy_username,
    encode_scoped_kick_proxy_username,
};

/// Returns the shared Open API / protocol contract version.
#[must_use]
pub const fn protocol_version() -> &'static str {
    "v1"
}
