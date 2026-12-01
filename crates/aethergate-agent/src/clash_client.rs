//! Local `sing-box` Clash REST API client for connection counting, IP probing, and kicks.

use std::collections::{HashMap, HashSet};
use std::net::IpAddr;

use anyhow::{Context, Result};
use serde::Deserialize;

/// Minimal Clash `/connections` response schema.
#[derive(Debug, Deserialize)]
struct ClashConnectionsResponse {
    /// Active connections list.
    #[serde(default)]
    connections: Vec<ClashConnectionEntry>,
}

/// Single active connection entry from Clash API.
#[derive(Debug, Deserialize)]
struct ClashConnectionEntry {
    /// Connection UUID/identifier.
    id: String,
    /// RFC3339 connection start timestamp if emitted by Clash API.
    #[serde(default)]
    start: String,
    /// Connection metadata.
    metadata: ClashConnectionMetadata,
}

/// Metadata attached to a Clash connection.
#[derive(Debug, Deserialize)]
struct ClashConnectionMetadata {
    /// Authenticated proxy user (`users[].name`) if available.
    #[serde(default)]
    user: Option<String>,
    /// Client source IP emitted by Clash API.
    #[serde(default, rename = "sourceIP", alias = "source_ip")]
    source_ip: Option<String>,
    /// Combined `inbound_type/inbound_tag` string emitted by `sing-box` Clash API.
    #[serde(default, rename = "type")]
    conn_type: Option<String>,
    /// Explicit inbound tag field if emitted by Clash-compatible cores.
    #[serde(default, rename = "inboundName")]
    inbound_name: Option<String>,
    /// Fallback inbound tag field.
    #[serde(default)]
    inbound: Option<String>,
}

/// Per-user connection counts for one inbound on the local sing-box instance.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct UserInboundSnapshot {
    /// Active connection count on this inbound.
    pub active_connections: u32,
    /// Active connection counts grouped by normalized client source IP.
    pub active_ips: HashMap<String, u32>,
}

/// Aggregated active connection counts and per-user source IPs from Clash `/connections`.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct ConnectionSnapshot {
    /// Total active connections across all inbounds.
    pub total: u32,
    /// Active connection counts grouped by `proxy_username`.
    pub per_user: HashMap<String, u32>,
    /// Active connection counts grouped by `(proxy_username, normalized_source_ip)`.
    pub per_user_ips: HashMap<String, HashMap<String, u32>>,
    /// Active connection counts grouped by `sing-box` inbound tag.
    pub per_inbound: HashMap<String, u32>,
    /// Active counts per `(proxy_username, inbound_tag)`; `None` means the inbound was unidentified.
    pub per_user_inbounds: HashMap<String, HashMap<Option<String>, UserInboundSnapshot>>,
}

/// Normalizes a Clash `sourceIP` string (strips brackets/port/zone and unwraps IPv4-mapped IPv6).
#[must_use]
pub fn normalize_client_ip(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_zone = trimmed.split('%').next().unwrap_or(trimmed);
    let candidate = if let Some(rest) = without_zone.strip_prefix('[') {
        rest.split(']').next().unwrap_or(without_zone)
    } else if without_zone.matches(':').count() == 1 {
        without_zone
            .split_once(':')
            .map_or(without_zone, |(host, _)| host)
    } else {
        without_zone
    };

    if let Ok(ip) = candidate.parse::<IpAddr>() {
        return Some(match ip {
            IpAddr::V4(v4) => v4.to_string(),
            IpAddr::V6(v6) => v6
                .to_ipv4_mapped()
                .map_or_else(|| v6.to_string(), |v4| v4.to_string()),
        });
    }

    Some(candidate.to_owned())
}

/// Extracts the `sing-box` inbound tag from Clash connection metadata.
fn extract_inbound_tag(meta: &ClashConnectionMetadata) -> Option<&str> {
    if let Some(name) = meta.inbound_name.as_deref().filter(|s| !s.is_empty()) {
        return Some(name);
    }
    if let Some(inbound) = meta.inbound.as_deref().filter(|s| !s.is_empty()) {
        return Some(inbound);
    }
    if let Some((_, tag)) = meta.conn_type.as_deref().and_then(|t| t.split_once('/'))
        && !tag.is_empty()
    {
        return Some(tag);
    }
    None
}

/// Returns whether a Clash connection matches all requested kick filters.
fn matches_kick_target(
    metadata: &ClashConnectionMetadata,
    proxy_username: &str,
    target_ips: &HashSet<String>,
    filter_ips: bool,
    target_inbounds: Option<&HashSet<&str>>,
) -> bool {
    if metadata.user.as_deref() != Some(proxy_username) {
        return false;
    }
    if filter_ips
        && !metadata
            .source_ip
            .as_deref()
            .and_then(normalize_client_ip)
            .is_some_and(|ip| target_ips.contains(&ip))
    {
        return false;
    }
    if let Some(inbounds) = target_inbounds
        && !extract_inbound_tag(metadata).is_some_and(|tag| inbounds.contains(tag))
    {
        return false;
    }
    true
}

/// Parses a Clash `/connections` response into [`ConnectionSnapshot`].
fn aggregate_connections(resp: ClashConnectionsResponse) -> ConnectionSnapshot {
    let total = u32::try_from(resp.connections.len()).unwrap_or(u32::MAX);
    let mut per_user = HashMap::new();
    let mut per_user_ips: HashMap<String, HashMap<String, u32>> = HashMap::new();
    let mut per_user_inbounds: HashMap<String, HashMap<Option<String>, UserInboundSnapshot>> =
        HashMap::new();
    let mut per_inbound = HashMap::new();
    for conn in resp.connections {
        if let Some(tag) = extract_inbound_tag(&conn.metadata) {
            let entry = per_inbound.entry(tag.to_owned()).or_insert(0_u32);
            *entry = entry.saturating_add(1);
        }
        let inbound_tag = extract_inbound_tag(&conn.metadata).map(str::to_owned);
        let source_ip = conn
            .metadata
            .source_ip
            .as_deref()
            .and_then(normalize_client_ip);
        if let Some(user) = conn.metadata.user.filter(|s| !s.is_empty()) {
            let entry = per_user.entry(user.clone()).or_insert(0_u32);
            *entry = entry.saturating_add(1);
            let inbound_entry = per_user_inbounds
                .entry(user.clone())
                .or_default()
                .entry(inbound_tag)
                .or_default();
            inbound_entry.active_connections = inbound_entry.active_connections.saturating_add(1);
            if let Some(ip) = source_ip {
                let ip_entry = per_user_ips
                    .entry(user.clone())
                    .or_default()
                    .entry(ip.clone())
                    .or_insert(0);
                *ip_entry = ip_entry.saturating_add(1);
                let inbound_ip_entry = inbound_entry.active_ips.entry(ip).or_insert(0);
                *inbound_ip_entry = inbound_ip_entry.saturating_add(1);
            }
        }
    }
    ConnectionSnapshot {
        total,
        per_user,
        per_user_ips,
        per_inbound,
        per_user_inbounds,
    }
}

/// HTTP client talking to `sing-box`'s local Clash API (`127.0.0.1:9090`).
#[derive(Debug, Clone)]
pub struct ClashClient {
    /// Base URL (e.g. `http://127.0.0.1:9090`).
    base_url: String,
    /// Optional bearer secret.
    secret: String,
    /// Shared HTTP client.
    http: reqwest::Client,
}

impl ClashClient {
    /// Creates a new [`ClashClient`].
    #[must_use]
    pub fn new(base_url: &str, secret: &str) -> Self {
        Self {
            base_url: base_url.trim_end_matches('/').to_owned(),
            secret: secret.to_owned(),
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(3))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new()),
        }
    }

    /// Fetches the raw Clash `/connections` response.
    async fn fetch_connections(&self) -> Result<ClashConnectionsResponse> {
        let url = format!("{}/connections", self.base_url);
        let mut req = self.http.get(&url);
        if !self.secret.is_empty() {
            req = req.bearer_auth(&self.secret);
        }

        req.send()
            .await
            .context("Clash GET /connections failed")?
            .error_for_status()?
            .json::<ClashConnectionsResponse>()
            .await
            .map_err(Into::into)
    }

    /// Deletes a single active connection by ID via Clash `DELETE /connections/{id}`.
    async fn close_connection(&self, conn_id: &str) -> bool {
        let del_url = format!("{}/connections/{conn_id}", self.base_url);
        let mut del_req = self.http.delete(&del_url);
        if !self.secret.is_empty() {
            del_req = del_req.bearer_auth(&self.secret);
        }
        del_req
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .is_ok()
    }

    /// Counts total active connections, per-user connections, per-user IPs, and per-inbound connections.
    ///
    /// # Errors
    /// Returns an error if the Clash API request fails.
    pub async fn snapshot_connections(&self) -> Result<ConnectionSnapshot> {
        let resp = self.fetch_connections().await?;
        Ok(aggregate_connections(resp))
    }

    /// Terminates active connections for a user, optionally restricted by source IP and inbound.
    ///
    /// `target_inbounds == None` targets all local inbounds; `Some([])` safely targets none.
    /// Non-empty IP filters that cannot be normalized also target none, never all connections.
    ///
    /// # Errors
    /// Returns an error if listing connections fails.
    pub async fn kick_user_scoped(
        &self,
        proxy_username: &str,
        target_ips: &[String],
        target_inbounds: Option<&[String]>,
    ) -> Result<u32> {
        let filter_ips: HashSet<String> = target_ips
            .iter()
            .filter_map(|ip| normalize_client_ip(ip))
            .collect();
        if (!target_ips.is_empty() && filter_ips.is_empty())
            || target_inbounds.is_some_and(<[String]>::is_empty)
        {
            return Ok(0);
        }

        let filter_inbounds: Option<HashSet<&str>> =
            target_inbounds.map(|tags| tags.iter().map(String::as_str).collect());
        let resp = self.fetch_connections().await?;

        let mut closed = 0_u32;
        for conn in resp.connections {
            if !matches_kick_target(
                &conn.metadata,
                proxy_username,
                &filter_ips,
                !target_ips.is_empty(),
                filter_inbounds.as_ref(),
            ) {
                continue;
            }
            if self.close_connection(&conn.id).await {
                closed = closed.saturating_add(1);
            }
        }
        Ok(closed)
    }

    /// Closes the newest excess connections for `proxy_username` until at most `max_connections` remain.
    ///
    /// # Errors
    /// Returns an error if listing connections fails.
    pub async fn trim_user_connections(
        &self,
        proxy_username: &str,
        max_connections: u32,
    ) -> Result<u32> {
        let resp = self.fetch_connections().await?;
        let mut user_conns: Vec<ClashConnectionEntry> = resp
            .connections
            .into_iter()
            .filter(|c| c.metadata.user.as_deref() == Some(proxy_username))
            .collect();

        let keep = usize::try_from(max_connections).unwrap_or(usize::MAX);
        if user_conns.len() <= keep {
            return Ok(0);
        }

        // Preserve earliest-established streams and close newest burst connections.
        user_conns.sort_by(|a, b| a.start.cmp(&b.start));
        let mut closed = 0_u32;
        for conn in user_conns.into_iter().skip(keep) {
            if self.close_connection(&conn.id).await {
                closed = closed.saturating_add(1);
            }
        }
        Ok(closed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregate_connections_groups_by_user_ip_and_inbound_tag() {
        let raw = r#"{
            "connections": [
                {
                    "id": "1",
                    "metadata": {
                        "type": "vless/in-cernet-vless",
                        "user": "ag_alice",
                        "sourceIP": "::ffff:203.0.113.10"
                    }
                },
                {
                    "id": "2",
                    "metadata": {
                        "type": "hysteria2/in-cernet-hy2",
                        "user": "ag_alice",
                        "sourceIP": "203.0.113.10"
                    }
                },
                {
                    "id": "3",
                    "metadata": {
                        "inboundName": "in-phys-tuic",
                        "type": "tuic/in-phys-tuic",
                        "user": "ag_bob",
                        "sourceIP": "2001:db8::1"
                    }
                }
            ]
        }"#;
        let parsed: Result<ClashConnectionsResponse, _> = serde_json::from_str(raw);
        assert!(parsed.is_ok());
        if let Ok(resp) = parsed {
            let snap = aggregate_connections(resp);
            assert_eq!(snap.total, 3);
            assert_eq!(snap.per_user.get("ag_alice"), Some(&2));
            assert_eq!(
                snap.per_user_ips
                    .get("ag_alice")
                    .and_then(|m| m.get("203.0.113.10")),
                Some(&2)
            );
            assert_eq!(snap.per_user.get("ag_bob"), Some(&1));
            assert_eq!(
                snap.per_user_ips
                    .get("ag_bob")
                    .and_then(|m| m.get("2001:db8::1")),
                Some(&1)
            );
            assert_eq!(snap.per_inbound.get("in-cernet-vless"), Some(&1));
            assert_eq!(snap.per_inbound.get("in-cernet-hy2"), Some(&1));
            assert_eq!(snap.per_inbound.get("in-phys-tuic"), Some(&1));
            assert_eq!(
                snap.per_user_inbounds
                    .get("ag_alice")
                    .and_then(|inbounds| inbounds.get(&Some("in-cernet-vless".to_owned())))
                    .map(|entry| entry.active_connections),
                Some(1)
            );
            assert_eq!(
                snap.per_user_inbounds
                    .get("ag_alice")
                    .and_then(|inbounds| inbounds.get(&Some("in-cernet-vless".to_owned())))
                    .and_then(|entry| entry.active_ips.get("203.0.113.10")),
                Some(&1)
            );
        }
    }

    #[test]
    fn kick_target_requires_matching_user_ip_and_inbound() {
        let raw = r#"{
            "user": "ag_alice",
            "sourceIP": "::ffff:203.0.113.10",
            "type": "hysteria2/in-hy2-relay"
        }"#;
        let metadata: Result<ClashConnectionMetadata, _> = serde_json::from_str(raw);
        assert!(metadata.is_ok());
        let Ok(metadata) = metadata else {
            return;
        };

        let target_ips = HashSet::from(["203.0.113.10".to_owned()]);
        let relay_inbounds = HashSet::from(["in-hy2-relay"]);
        let direct_inbounds = HashSet::from(["in-hy2-direct"]);
        assert!(matches_kick_target(
            &metadata,
            "ag_alice",
            &target_ips,
            true,
            Some(&relay_inbounds),
        ));
        assert!(!matches_kick_target(
            &metadata,
            "ag_alice",
            &target_ips,
            true,
            Some(&direct_inbounds),
        ));
        assert!(!matches_kick_target(
            &metadata,
            "ag_bob",
            &target_ips,
            true,
            Some(&relay_inbounds),
        ));
        assert!(!matches_kick_target(
            &metadata,
            "ag_alice",
            &HashSet::new(),
            true,
            Some(&relay_inbounds),
        ));
    }

    #[test]
    fn normalizes_various_source_ip_formats() {
        assert_eq!(
            normalize_client_ip("::ffff:192.0.2.15"),
            Some("192.0.2.15".to_owned())
        );
        assert_eq!(
            normalize_client_ip("198.51.100.7:54321"),
            Some("198.51.100.7".to_owned())
        );
        assert_eq!(
            normalize_client_ip("[2001:db8::42]:443"),
            Some("2001:db8::42".to_owned())
        );
        assert_eq!(
            normalize_client_ip("fe80::1%eth0"),
            Some("fe80::1".to_owned())
        );
        assert_eq!(normalize_client_ip("   "), None);
    }
}
