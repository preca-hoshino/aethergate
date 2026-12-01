//! Natural calendar month statistics and idempotent telemetry ingestion.
//!
//! All monthly traffic resets naturally on the 1st of each month (`stat_month = YYYY-MM-01`)
//! in `[stats].timezone`. No billing, multiplier, or quota logic exists here.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, Datelike, NaiveDate, TimeZone, Utc};
use chrono_tz::Tz;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use aethergate_protocol::TelemetryBatchRequest;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// Computes the 1st-of-month `DATE` for `timestamp` in the configured `stats_tz`.
#[must_use]
pub fn stat_month_for_timestamp(timestamp: DateTime<Utc>, tz: Tz) -> NaiveDate {
    let local = timestamp.with_timezone(&tz);
    NaiveDate::from_ymd_opt(local.year(), local.month(), 1)
        .unwrap_or_else(|| NaiveDate::from_ymd_opt(2026, 1, 1).unwrap_or(NaiveDate::MIN))
}

/// Parses an optional `YYYY-MM` query string into the 1st-of-month `NaiveDate`.
/// Defaults to the current calendar month in `tz`.
///
/// # Errors
/// Returns [`AppError::BadRequest`] if the supplied month string is not valid `YYYY-MM`.
pub fn parse_stat_month(month_param: Option<&str>, tz: Tz) -> AppResult<NaiveDate> {
    let Some(raw) = month_param.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(stat_month_for_timestamp(Utc::now(), tz));
    };

    let full = format!("{raw}-01");
    NaiveDate::parse_from_str(&full, "%Y-%m-%d").map_err(|_| {
        AppError::BadRequest("month parameter must be formatted as YYYY-MM".to_owned())
    })
}

/// Computes `[start_utc, end_utc)` boundaries for a calendar month `stat_month` in `tz`.
#[must_use]
pub fn month_utc_bounds(stat_month: NaiveDate, tz: Tz) -> (DateTime<Utc>, DateTime<Utc>) {
    let (next_year, next_month) = if stat_month.month() == 12 {
        (stat_month.year() + 1, 1)
    } else {
        (stat_month.year(), stat_month.month() + 1)
    };

    let start_utc = stat_month
        .and_hms_opt(0, 0, 0)
        .and_then(|dt| tz.from_local_datetime(&dt).earliest())
        .map_or_else(Utc::now, |dt| dt.with_timezone(&Utc));

    let end_utc = NaiveDate::from_ymd_opt(next_year, next_month, 1)
        .and_then(|d| d.and_hms_opt(0, 0, 0))
        .and_then(|dt| tz.from_local_datetime(&dt).earliest())
        .map_or(start_utc, |dt| dt.with_timezone(&Utc));

    (start_utc, end_utc)
}

/// Ingests an idempotent telemetry batch inside a single PostgreSQL transaction.
///
/// Returns `Ok(true)` if newly ingested, `Ok(false)` if `batch_id` was already processed.
///
/// # Errors
/// Returns an error if database writes fail.
pub async fn ingest_telemetry_batch(
    state: &AppState,
    node_id: Uuid,
    batch: &TelemetryBatchRequest,
) -> AppResult<bool> {
    let mut tx: Transaction<'_, Postgres> = state.db.begin().await?;

    let inserted = sqlx::query(
        "INSERT INTO telemetry_batch_dedup (batch_id, node_id) VALUES ($1, $2) ON CONFLICT (batch_id) DO NOTHING",
    )
    .bind(batch.batch_id)
    .bind(node_id)
    .execute(&mut *tx)
    .await?;

    if inserted.rows_affected() == 0 {
        tx.commit().await?;
        return Ok(false);
    }

    let stat_month = stat_month_for_timestamp(batch.window_end, state.stats_tz);
    let lookups = load_telemetry_lookups(&mut tx, node_id, batch).await?;

    let per_logical_node =
        ingest_inbound_slices(&mut tx, stat_month, node_id, batch, &lookups.owner_map).await?;
    let end_user_per_node = ingest_user_samples(
        &mut tx,
        stat_month,
        node_id,
        batch,
        &lookups,
        &per_logical_node,
    )
    .await?;
    persist_node_monthly_totals(&mut tx, stat_month, end_user_per_node).await?;

    tx.commit().await?;
    state.mark_ws_dirty();
    Ok(true)
}

/// Aggregated end-user `(uplink_bytes, downlink_bytes, peak_uplink_bps, peak_downlink_bps)` per node.
type EndUserPerNodeTotals = HashMap<Uuid, (i64, i64, i64, i64)>;

/// Processes `inbound_slices`, updates inbound monthly/raw tables, and returns per-node byte totals.
async fn ingest_inbound_slices(
    tx: &mut Transaction<'_, Postgres>,
    stat_month: NaiveDate,
    physical_node_id: Uuid,
    batch: &TelemetryBatchRequest,
    owner_map: &HashMap<String, Uuid>,
) -> Result<HashMap<Uuid, (i64, i64)>, sqlx::Error> {
    let mut per_logical_node: HashMap<Uuid, (i64, i64)> = HashMap::new();
    for slice in &batch.inbound_slices {
        let target_node_id = owner_map
            .get(&slice.inbound_tag)
            .copied()
            .unwrap_or(physical_node_id);
        let up = i64::try_from(slice.uplink_bytes).unwrap_or(i64::MAX);
        let down = i64::try_from(slice.downlink_bytes).unwrap_or(i64::MAX);
        let entry = per_logical_node.entry(target_node_id).or_insert((0, 0));
        entry.0 = entry.0.saturating_add(up);
        entry.1 = entry.1.saturating_add(down);

        upsert_inbound_monthly_and_raw(tx, stat_month, batch.window_end, target_node_id, slice)
            .await?;
    }
    Ok(per_logical_node)
}

/// Processes `user_samples` and attributes per-node usage to physical or logical nodes.
///
/// Traffic is recorded for all matching accounts (including `relay` accounts) in
/// `user_monthly_traffic` and `user_node_monthly_traffic`, while only `account_type = 'user'`
/// traffic is returned for `node_monthly_traffic` so relay hop traffic is not double-counted
/// on landing nodes or polluted by unauthenticated port scans.
async fn ingest_user_samples(
    tx: &mut Transaction<'_, Postgres>,
    stat_month: NaiveDate,
    physical_node_id: Uuid,
    batch: &TelemetryBatchRequest,
    lookups: &TelemetryLookups,
    per_logical_node: &HashMap<Uuid, (i64, i64)>,
) -> Result<EndUserPerNodeTotals, sqlx::Error> {
    let mut end_user_per_node: EndUserPerNodeTotals = HashMap::new();

    for sample in &batch.user_samples {
        let up = i64::try_from(sample.uplink_bytes).unwrap_or(i64::MAX);
        let down = i64::try_from(sample.downlink_bytes).unwrap_or(i64::MAX);
        let up_bps = i64::try_from(sample.uplink_bps).unwrap_or(i64::MAX);
        let down_bps = i64::try_from(sample.downlink_bps).unwrap_or(i64::MAX);

        if let Some(&(user_id, is_end_user)) = lookups.user_map.get(&sample.proxy_username) {
            let empty_nodes = Vec::new();
            let granted = lookups
                .user_family_grants
                .get(&user_id)
                .unwrap_or(&empty_nodes);
            let sample_active_nodes =
                resolve_sample_active_nodes(&sample.active_inbounds, &lookups.owner_map);
            let active_nodes: &[Uuid] = if sample_active_nodes.is_empty() {
                lookups
                    .user_recent_session_nodes
                    .get(&user_id)
                    .map_or(&[], Vec::as_slice)
            } else {
                &sample_active_nodes
            };

            let allocations = distribute_user_traffic_to_nodes(
                physical_node_id,
                lookups.has_child_logical_nodes,
                granted,
                active_nodes,
                per_logical_node,
                up,
                down,
                up_bps,
                down_bps,
            );

            if is_end_user {
                for &(target_node_id, alloc_up, alloc_down, alloc_up_bps, alloc_down_bps) in
                    &allocations
                {
                    if alloc_up > 0 || alloc_down > 0 {
                        let entry = end_user_per_node
                            .entry(target_node_id)
                            .or_insert((0, 0, 0, 0));
                        entry.0 = entry.0.saturating_add(alloc_up);
                        entry.1 = entry.1.saturating_add(alloc_down);
                        entry.2 = entry.2.max(alloc_up_bps);
                        entry.3 = entry.3.max(alloc_down_bps);
                    }
                }
            }

            upsert_user_monthly(tx, stat_month, user_id, up, down, up_bps, down_bps).await?;
            for (target_node_id, alloc_up, alloc_down, alloc_up_bps, alloc_down_bps) in allocations
            {
                if alloc_up > 0 || alloc_down > 0 {
                    upsert_user_node_monthly_and_raw(
                        tx,
                        stat_month,
                        batch.window_end,
                        target_node_id,
                        user_id,
                        alloc_up,
                        alloc_down,
                        alloc_up_bps,
                        alloc_down_bps,
                    )
                    .await?;
                }
            }
        }
    }

    Ok(end_user_per_node)
}

/// Resolves per-sample Clash inbound tags into deduplicated owning node UUIDs.
fn resolve_sample_active_nodes(
    active_inbounds: &[String],
    owner_map: &HashMap<String, Uuid>,
) -> Vec<Uuid> {
    let mut nodes = Vec::new();
    for tag in active_inbounds {
        if let Some(&nid) = owner_map.get(tag)
            && !nodes.contains(&nid)
        {
            nodes.push(nid);
        }
    }
    nodes
}

/// Persists `node_monthly_traffic` exclusively from end-user (`account_type = 'user'`) allocations.
async fn persist_node_monthly_totals(
    tx: &mut Transaction<'_, Postgres>,
    stat_month: NaiveDate,
    end_user_per_node: EndUserPerNodeTotals,
) -> Result<(), sqlx::Error> {
    for (target_node_id, (up, down, peak_up, peak_down)) in end_user_per_node {
        if up > 0 || down > 0 {
            upsert_node_monthly(tx, stat_month, target_node_id, up, down, peak_up, peak_down)
                .await?;
        }
    }
    Ok(())
}

/// Resolved user, inbound-owner, session-node, and family-grant lookup maps for telemetry ingestion.
struct TelemetryLookups {
    /// `proxy_username -> (user_id, is_end_user)`.
    user_map: HashMap<String, (Uuid, bool)>,
    /// `inbound_tag -> owning_node_id` (physical or logical child).
    owner_map: HashMap<String, Uuid>,
    /// `user_id -> granted node IDs within the physical host family`.
    user_family_grants: HashMap<Uuid, Vec<Uuid>>,
    /// `user_id -> recently active session node IDs within the physical host family`.
    user_recent_session_nodes: HashMap<Uuid, Vec<Uuid>>,
    /// Whether this physical host has any child logical nodes.
    has_child_logical_nodes: bool,
}

/// Splits `total` proportionally across `(node_id, weight)` pairs with exact byte conservation.
fn split_bytes_proportionally(total: i64, weights: &[(Uuid, i64)]) -> Vec<(Uuid, i64)> {
    if weights.is_empty() || total <= 0 {
        return weights.iter().map(|&(id, _)| (id, 0)).collect();
    }
    if weights.len() == 1 {
        return vec![(weights[0].0, total)];
    }

    let total_weight: i128 = weights.iter().map(|(_, w)| i128::from((*w).max(0))).sum();
    if total_weight <= 0 {
        let count = i128::try_from(weights.len()).unwrap_or(1);
        let base = i64::try_from(i128::from(total) / count).unwrap_or(0);
        let rem =
            total.saturating_sub(base.saturating_mul(i64::try_from(weights.len()).unwrap_or(1)));
        return weights
            .iter()
            .enumerate()
            .map(|(idx, &(id, _))| {
                (
                    id,
                    if idx == 0 {
                        base.saturating_add(rem)
                    } else {
                        base
                    },
                )
            })
            .collect();
    }

    let mut out: Vec<(Uuid, i64)> = Vec::with_capacity(weights.len());
    let mut allocated: i64 = 0;
    let mut best_idx = 0usize;
    let mut best_weight = i64::MIN;

    for (idx, &(id, w)) in weights.iter().enumerate() {
        let clamped = w.max(0);
        if clamped > best_weight {
            best_weight = clamped;
            best_idx = idx;
        }
        let share =
            i64::try_from((i128::from(total) * i128::from(clamped)) / total_weight).unwrap_or(0);
        allocated = allocated.saturating_add(share);
        out.push((id, share));
    }

    let remainder = total.saturating_sub(allocated);
    if remainder > 0
        && let Some((_, val)) = out.get_mut(best_idx)
    {
        *val = val.saturating_add(remainder);
    }

    out
}

/// Selects the candidate node(s) in a host family that should receive a user's traffic sample.
fn select_candidate_traffic_nodes(
    physical_node_id: Uuid,
    granted_family_nodes: &[Uuid],
    active_session_nodes: &[Uuid],
    per_logical_node: &HashMap<Uuid, (i64, i64)>,
) -> Vec<Uuid> {
    let scoped_nodes: Vec<Uuid> = if active_session_nodes.is_empty() {
        granted_family_nodes.to_vec()
    } else if granted_family_nodes.is_empty() {
        active_session_nodes.to_vec()
    } else {
        let intersection: Vec<Uuid> = granted_family_nodes
            .iter()
            .copied()
            .filter(|nid| active_session_nodes.contains(nid))
            .collect();
        if intersection.is_empty() {
            active_session_nodes.to_vec()
        } else {
            intersection
        }
    };

    if scoped_nodes.len() == 1 {
        return scoped_nodes;
    }

    if scoped_nodes.is_empty() {
        let active: Vec<Uuid> = per_logical_node
            .iter()
            .filter_map(|(&nid, &(u, d))| (u > 0 || d > 0).then_some(nid))
            .collect();
        return if active.is_empty() {
            vec![physical_node_id]
        } else {
            active
        };
    }

    let active: Vec<Uuid> = scoped_nodes
        .iter()
        .copied()
        .filter(|nid| {
            per_logical_node
                .get(nid)
                .is_some_and(|&(u, d)| u > 0 || d > 0)
        })
        .collect();
    if !active.is_empty() {
        active
    } else if !active_session_nodes.is_empty() {
        scoped_nodes
    } else if scoped_nodes.contains(&physical_node_id) {
        vec![physical_node_id]
    } else {
        vec![scoped_nodes[0]]
    }
}

/// Distributes a user's traffic sample across the appropriate physical/logical node(s).
#[expect(clippy::too_many_arguments)]
fn distribute_user_traffic_to_nodes(
    physical_node_id: Uuid,
    has_child_logical_nodes: bool,
    granted_family_nodes: &[Uuid],
    active_session_nodes: &[Uuid],
    per_logical_node: &HashMap<Uuid, (i64, i64)>,
    up: i64,
    down: i64,
    up_bps: i64,
    down_bps: i64,
) -> Vec<(Uuid, i64, i64, i64, i64)> {
    if !has_child_logical_nodes {
        return vec![(physical_node_id, up, down, up_bps, down_bps)];
    }

    let candidate_nodes = select_candidate_traffic_nodes(
        physical_node_id,
        granted_family_nodes,
        active_session_nodes,
        per_logical_node,
    );

    if candidate_nodes.len() == 1 {
        return vec![(candidate_nodes[0], up, down, up_bps, down_bps)];
    }

    let mut ordered = candidate_nodes;
    ordered.sort();

    let total_up_weight: i64 = ordered
        .iter()
        .map(|nid| per_logical_node.get(nid).map_or(0, |&(u, _)| u.max(0)))
        .sum();
    let total_down_weight: i64 = ordered
        .iter()
        .map(|nid| per_logical_node.get(nid).map_or(0, |&(_, d)| d.max(0)))
        .sum();

    let up_weights: Vec<(Uuid, i64)> = ordered
        .iter()
        .map(|&nid| {
            let (u, d) = per_logical_node.get(&nid).copied().unwrap_or((0, 0));
            let w = if total_up_weight > 0 {
                u.max(0)
            } else {
                u.max(0).saturating_add(d.max(0))
            };
            (nid, w)
        })
        .collect();
    let down_weights: Vec<(Uuid, i64)> = ordered
        .iter()
        .map(|&nid| {
            let (u, d) = per_logical_node.get(&nid).copied().unwrap_or((0, 0));
            let w = if total_down_weight > 0 {
                d.max(0)
            } else {
                u.max(0).saturating_add(d.max(0))
            };
            (nid, w)
        })
        .collect();

    let alloc_ups = split_bytes_proportionally(up, &up_weights);
    let alloc_downs = split_bytes_proportionally(down, &down_weights);
    let alloc_up_rates = split_bytes_proportionally(up_bps, &up_weights);
    let alloc_down_rates = split_bytes_proportionally(down_bps, &down_weights);

    ordered
        .into_iter()
        .enumerate()
        .map(|(idx, nid)| {
            (
                nid,
                alloc_ups.get(idx).map_or(0, |x| x.1),
                alloc_downs.get(idx).map_or(0, |x| x.1),
                alloc_up_rates.get(idx).map_or(0, |x| x.1),
                alloc_down_rates.get(idx).map_or(0, |x| x.1),
            )
        })
        .collect()
}

/// Loads user account mappings, inbound-to-logical-node mappings, and user family grants inside the transaction.
async fn load_telemetry_lookups(
    tx: &mut Transaction<'_, Postgres>,
    node_id: Uuid,
    batch: &TelemetryBatchRequest,
) -> Result<TelemetryLookups, sqlx::Error> {
    let usernames: Vec<String> = batch
        .user_samples
        .iter()
        .map(|s| s.proxy_username.clone())
        .collect();

    let user_rows = if usernames.is_empty() {
        Vec::new()
    } else {
        sqlx::query_as::<_, (Uuid, String, bool)>(
            r"
            SELECT id, proxy_username, (account_type = 'user') AS is_end_user
            FROM users
            WHERE proxy_username = ANY($1)
            ORDER BY (deleted_at IS NULL) ASC, deleted_at ASC NULLS LAST
            ",
        )
        .bind(&usernames)
        .fetch_all(&mut **tx)
        .await?
    };
    let user_map: HashMap<String, (Uuid, bool)> = user_rows
        .into_iter()
        .map(|(id, name, is_end_user)| (name, (id, is_end_user)))
        .collect();

    let child_ids: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM nodes WHERE parent_node_id = $1")
        .bind(node_id)
        .fetch_all(&mut **tx)
        .await?;

    let mut family_ids = Vec::with_capacity(child_ids.len().saturating_add(1));
    family_ids.push(node_id);
    family_ids.extend(&child_ids);

    let inbound_owners = sqlx::query_as::<_, (String, Uuid)>(
        r"
        SELECT tag, node_id
        FROM node_inbounds
        WHERE node_id = ANY($1)
        ORDER BY enabled ASC, updated_at ASC
        ",
    )
    .bind(&family_ids)
    .fetch_all(&mut **tx)
    .await?;
    let owner_map: HashMap<String, Uuid> = inbound_owners.into_iter().collect();
    let has_child_logical_nodes =
        !child_ids.is_empty() || owner_map.values().any(|&owner| owner != node_id);

    let (user_family_grants, user_recent_session_nodes) =
        if has_child_logical_nodes && !user_map.is_empty() {
            let user_ids: Vec<Uuid> = user_map.values().map(|&(uid, _)| uid).collect();
            let grants = load_family_user_grants(tx, &family_ids, Some(&user_ids)).await?;
            let sessions = load_recent_family_session_nodes(tx, &family_ids, &user_ids).await?;
            (grants, sessions)
        } else {
            (HashMap::new(), HashMap::new())
        };

    Ok(TelemetryLookups {
        user_map,
        owner_map,
        user_family_grants,
        user_recent_session_nodes,
        has_child_logical_nodes,
    })
}

/// Loads recently active session node IDs per user within a physical host family.
async fn load_recent_family_session_nodes(
    tx: &mut Transaction<'_, Postgres>,
    family_ids: &[Uuid],
    user_ids: &[Uuid],
) -> Result<HashMap<Uuid, Vec<Uuid>>, sqlx::Error> {
    let rows = sqlx::query_as::<_, (Uuid, Uuid)>(
        r"
        SELECT DISTINCT user_id, node_id
        FROM user_node_sessions
        WHERE user_id = ANY($1)
          AND node_id = ANY($2)
          AND connection_count > 0
          AND last_seen_at >= NOW() - INTERVAL '90 seconds'
        ",
    )
    .bind(user_ids)
    .bind(family_ids)
    .fetch_all(&mut **tx)
    .await?;

    let mut out: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for (uid, nid) in rows {
        out.entry(uid).or_default().push(nid);
    }
    Ok(out)
}

/// Loads `user_id -> granted node IDs` within `family_ids` (optionally filtered to `user_ids`).
async fn load_family_user_grants(
    tx: &mut Transaction<'_, Postgres>,
    family_ids: &[Uuid],
    user_ids: Option<&[Uuid]>,
) -> Result<HashMap<Uuid, Vec<Uuid>>, sqlx::Error> {
    let grant_rows = sqlx::query_as::<_, (Uuid, Uuid)>(
        r"
        SELECT DISTINCT uid, nid FROM (
            SELECT ung.user_id AS uid, ung.node_id AS nid
            FROM user_node_grants ung
            WHERE ($1::uuid[] IS NULL OR ung.user_id = ANY($1))
              AND ung.node_id = ANY($2)
            UNION
            SELECT ungg.user_id AS uid, ngm.node_id AS nid
            FROM user_node_group_grants ungg
            JOIN node_group_members ngm ON ngm.group_id = ungg.group_id
            WHERE ($1::uuid[] IS NULL OR ungg.user_id = ANY($1))
              AND ngm.node_id = ANY($2)
        ) g
        ",
    )
    .bind(user_ids)
    .bind(family_ids)
    .fetch_all(&mut **tx)
    .await?;

    let mut grants: HashMap<Uuid, Vec<Uuid>> = HashMap::new();
    for (uid, nid) in grant_rows {
        grants.entry(uid).or_default().push(nid);
    }
    Ok(grants)
}

/// Upserts `user_monthly_traffic` for a single user sample.
async fn upsert_user_monthly(
    tx: &mut Transaction<'_, Postgres>,
    stat_month: NaiveDate,
    user_id: Uuid,
    up: i64,
    down: i64,
    up_bps: i64,
    down_bps: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r"
        INSERT INTO user_monthly_traffic (
            stat_month, user_id, uplink_bytes, downlink_bytes, peak_uplink_bps, peak_downlink_bps, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (stat_month, user_id) DO UPDATE SET
            uplink_bytes = user_monthly_traffic.uplink_bytes + EXCLUDED.uplink_bytes,
            downlink_bytes = user_monthly_traffic.downlink_bytes + EXCLUDED.downlink_bytes,
            peak_uplink_bps = GREATEST(user_monthly_traffic.peak_uplink_bps, EXCLUDED.peak_uplink_bps),
            peak_downlink_bps = GREATEST(user_monthly_traffic.peak_downlink_bps, EXCLUDED.peak_downlink_bps),
            updated_at = NOW()
        ",
    )
    .bind(stat_month)
    .bind(user_id)
    .bind(up)
    .bind(down)
    .bind(up_bps)
    .bind(down_bps)
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Upserts `user_node_monthly_traffic` and inserts a raw sample for a resolved physical or logical node.
#[expect(clippy::too_many_arguments)]
async fn upsert_user_node_monthly_and_raw(
    tx: &mut Transaction<'_, Postgres>,
    stat_month: NaiveDate,
    window_end: DateTime<Utc>,
    node_id: Uuid,
    user_id: Uuid,
    up: i64,
    down: i64,
    up_bps: i64,
    down_bps: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r"
        INSERT INTO user_node_monthly_traffic (
            stat_month, user_id, node_id, uplink_bytes, downlink_bytes, peak_uplink_bps, peak_downlink_bps, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
        ON CONFLICT (stat_month, user_id, node_id) DO UPDATE SET
            uplink_bytes = user_node_monthly_traffic.uplink_bytes + EXCLUDED.uplink_bytes,
            downlink_bytes = user_node_monthly_traffic.downlink_bytes + EXCLUDED.downlink_bytes,
            peak_uplink_bps = GREATEST(user_node_monthly_traffic.peak_uplink_bps, EXCLUDED.peak_uplink_bps),
            peak_downlink_bps = GREATEST(user_node_monthly_traffic.peak_downlink_bps, EXCLUDED.peak_downlink_bps),
            updated_at = NOW()
        ",
    )
    .bind(stat_month)
    .bind(user_id)
    .bind(node_id)
    .bind(up)
    .bind(down)
    .bind(up_bps)
    .bind(down_bps)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        r"
        INSERT INTO traffic_samples_raw (
            time, node_id, user_id, uplink_bytes, downlink_bytes, uplink_bps, downlink_bps
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ",
    )
    .bind(window_end)
    .bind(node_id)
    .bind(user_id)
    .bind(up)
    .bind(down)
    .bind(up_bps)
    .bind(down_bps)
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Upserts `node_monthly_traffic` for the natural calendar month.
async fn upsert_node_monthly(
    tx: &mut Transaction<'_, Postgres>,
    stat_month: NaiveDate,
    node_id: Uuid,
    node_uplink: i64,
    node_downlink: i64,
    node_peak_up: i64,
    node_peak_down: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r"
        INSERT INTO node_monthly_traffic (
            stat_month, node_id, uplink_bytes, downlink_bytes, peak_uplink_bps, peak_downlink_bps, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (stat_month, node_id) DO UPDATE SET
            uplink_bytes = node_monthly_traffic.uplink_bytes + EXCLUDED.uplink_bytes,
            downlink_bytes = node_monthly_traffic.downlink_bytes + EXCLUDED.downlink_bytes,
            peak_uplink_bps = GREATEST(node_monthly_traffic.peak_uplink_bps, EXCLUDED.peak_uplink_bps),
            peak_downlink_bps = GREATEST(node_monthly_traffic.peak_downlink_bps, EXCLUDED.peak_downlink_bps),
            updated_at = NOW()
        ",
    )
    .bind(stat_month)
    .bind(node_id)
    .bind(node_uplink)
    .bind(node_downlink)
    .bind(node_peak_up)
    .bind(node_peak_down)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Upserts `node_inbound_monthly_traffic` and inserts a raw inbound sample.
async fn upsert_inbound_monthly_and_raw(
    tx: &mut Transaction<'_, Postgres>,
    stat_month: NaiveDate,
    window_end: DateTime<Utc>,
    node_id: Uuid,
    slice: &aethergate_protocol::InboundTelemetrySlice,
) -> Result<(), sqlx::Error> {
    let up = i64::try_from(slice.uplink_bytes).unwrap_or(i64::MAX);
    let down = i64::try_from(slice.downlink_bytes).unwrap_or(i64::MAX);
    let proto = serde_json::to_value(slice.protocol)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| "vless_reality".to_owned());

    sqlx::query(
        r"
        INSERT INTO node_inbound_monthly_traffic (
            stat_month, node_id, inbound_tag, protocol, uplink_bytes, downlink_bytes, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, NOW())
        ON CONFLICT (stat_month, node_id, inbound_tag) DO UPDATE SET
            protocol = EXCLUDED.protocol,
            uplink_bytes = node_inbound_monthly_traffic.uplink_bytes + EXCLUDED.uplink_bytes,
            downlink_bytes = node_inbound_monthly_traffic.downlink_bytes + EXCLUDED.downlink_bytes,
            updated_at = NOW()
        ",
    )
    .bind(stat_month)
    .bind(node_id)
    .bind(&slice.inbound_tag)
    .bind(&proto)
    .bind(up)
    .bind(down)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        r"
        INSERT INTO node_inbound_samples_raw (
            time, node_id, inbound_tag, protocol, uplink_bytes, downlink_bytes
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ",
    )
    .bind(window_end)
    .bind(node_id)
    .bind(&slice.inbound_tag)
    .bind(&proto)
    .bind(up)
    .bind(down)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// One-time repair job identifier recorded in `telemetry_repair_jobs`.
const LOGICAL_NODE_REPAIR_JOB: &str = "repair_logical_node_traffic_v1";
/// One-time repair job that removes relay double-counting from `node_monthly_traffic`.
const NODE_MONTHLY_RELAY_REPAIR_JOB: &str = "repair_node_monthly_end_user_v2";

/// Batch size for `UNNEST` array inserts during historical telemetry repair.
const REPAIR_INSERT_CHUNK_SIZE: usize = 5000;

/// Historical raw sample row loaded from `traffic_samples_raw`.
#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
struct RawSampleRow {
    /// Sample timestamp (`window_end`).
    time: DateTime<Utc>,
    /// Physical or logical node ID.
    node_id: Uuid,
    /// User UUID.
    user_id: Uuid,
    /// Uplink bytes delta.
    uplink_bytes: i64,
    /// Downlink bytes delta.
    downlink_bytes: i64,
    /// Instantaneous uplink bps.
    uplink_bps: i64,
    /// Instantaneous downlink bps.
    downlink_bps: i64,
}

/// One-time startup repair that retroactively moves historical logical child node traffic
/// out of physical host records in `traffic_samples_raw` and rebuilds `user_node_monthly_traffic`.
///
/// Guarded by `telemetry_repair_jobs` so it runs atomically at most once.
///
/// # Errors
/// Returns an error if database reads or writes fail.
pub async fn repair_logical_node_traffic_once(db: &PgPool, stats_tz: Tz) -> AppResult<()> {
    let mut tx: Transaction<'_, Postgres> = db.begin().await?;

    let inserted = sqlx::query(
        "INSERT INTO telemetry_repair_jobs (job_name) VALUES ($1) ON CONFLICT (job_name) DO NOTHING",
    )
    .bind(LOGICAL_NODE_REPAIR_JOB)
    .execute(&mut *tx)
    .await?;

    if inserted.rows_affected() > 0 {
        let physical_hosts: Vec<Uuid> = sqlx::query_scalar(
            "SELECT DISTINCT parent_node_id FROM nodes WHERE parent_node_id IS NOT NULL",
        )
        .fetch_all(&mut *tx)
        .await?;

        let mut repaired_families = 0usize;
        let mut rewritten_rows = 0usize;
        for physical_id in physical_hosts {
            let count = repair_physical_host_family(&mut tx, physical_id, stats_tz).await?;
            if count > 0 {
                repaired_families += 1;
                rewritten_rows += count;
            }
        }

        tracing::info!(
            job = LOGICAL_NODE_REPAIR_JOB,
            repaired_families,
            rewritten_rows,
            "historical logical node traffic repair completed"
        );
    }

    tx.commit().await?;

    repair_node_monthly_and_relay_sessions_once(db, stats_tz).await?;
    Ok(())
}

/// Rebuilds `node_monthly_traffic` exclusively from `account_type = 'user'` raw samples.
async fn repair_node_monthly_and_relay_sessions_once(db: &PgPool, stats_tz: Tz) -> AppResult<()> {
    let mut tx: Transaction<'_, Postgres> = db.begin().await?;

    let inserted = sqlx::query(
        "INSERT INTO telemetry_repair_jobs (job_name) VALUES ($1) ON CONFLICT (job_name) DO NOTHING",
    )
    .bind(NODE_MONTHLY_RELAY_REPAIR_JOB)
    .execute(&mut *tx)
    .await?;

    if inserted.rows_affected() == 0 {
        tx.commit().await?;
        return Ok(());
    }

    let has_raw_samples: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM traffic_samples_raw)")
            .fetch_one(&mut *tx)
            .await?;

    let rebuilt_rows = if has_raw_samples {
        sqlx::query("DELETE FROM node_monthly_traffic")
            .execute(&mut *tx)
            .await?;

        sqlx::query(
            r"
            INSERT INTO node_monthly_traffic (
                stat_month, node_id, uplink_bytes, downlink_bytes,
                peak_uplink_bps, peak_downlink_bps, updated_at
            )
            SELECT
                date_trunc('month', r.time AT TIME ZONE $1)::date AS stat_month,
                r.node_id,
                COALESCE(SUM(r.uplink_bytes), 0)::bigint,
                COALESCE(SUM(r.downlink_bytes), 0)::bigint,
                COALESCE(MAX(r.uplink_bps), 0)::bigint,
                COALESCE(MAX(r.downlink_bps), 0)::bigint,
                NOW()
            FROM traffic_samples_raw r
            JOIN users u ON u.id = r.user_id
            WHERE u.account_type = 'user'
            GROUP BY date_trunc('month', r.time AT TIME ZONE $1)::date, r.node_id
            HAVING COALESCE(SUM(r.uplink_bytes), 0) > 0
                OR COALESCE(SUM(r.downlink_bytes), 0) > 0
            ",
        )
        .bind(stats_tz.name())
        .execute(&mut *tx)
        .await?
        .rows_affected()
    } else {
        0
    };

    tx.commit().await?;
    tracing::info!(
        job = NODE_MONTHLY_RELAY_REPAIR_JOB,
        rebuilt_rows,
        "rebuilt node_monthly_traffic from end-user samples"
    );
    Ok(())
}

/// Repairs historical `traffic_samples_raw` and `user_node_monthly_traffic` for one host family.
async fn repair_physical_host_family(
    tx: &mut Transaction<'_, Postgres>,
    physical_id: Uuid,
    stats_tz: Tz,
) -> Result<usize, sqlx::Error> {
    let child_ids: Vec<Uuid> = sqlx::query_scalar("SELECT id FROM nodes WHERE parent_node_id = $1")
        .bind(physical_id)
        .fetch_all(&mut **tx)
        .await?;
    if child_ids.is_empty() {
        return Ok(0);
    }

    let mut family_ids = Vec::with_capacity(child_ids.len().saturating_add(1));
    family_ids.push(physical_id);
    family_ids.extend(&child_ids);

    let physical_rows = sqlx::query_as::<_, RawSampleRow>(
        r"
        SELECT time, node_id, user_id, uplink_bytes, downlink_bytes, uplink_bps, downlink_bps
        FROM traffic_samples_raw
        WHERE node_id = $1
        ORDER BY time ASC
        ",
    )
    .bind(physical_id)
    .fetch_all(&mut **tx)
    .await?;
    if physical_rows.is_empty() {
        return Ok(0);
    }

    let user_family_grants = load_family_user_grants(tx, &family_ids, None).await?;
    let inbound_by_time = load_inbound_samples_by_time(tx, &family_ids).await?;
    let already_split_rows = sqlx::query_as::<_, (DateTime<Utc>, Uuid)>(
        "SELECT DISTINCT time, user_id FROM traffic_samples_raw WHERE node_id = ANY($1)",
    )
    .bind(&child_ids)
    .fetch_all(&mut **tx)
    .await?;
    let already_split_child_keys: HashSet<(DateTime<Utc>, Uuid)> =
        already_split_rows.into_iter().collect();

    let (repaired_rows, changed) = reattribute_samples_in_memory(
        physical_id,
        &physical_rows,
        &user_family_grants,
        &inbound_by_time,
        &already_split_child_keys,
    );
    if !changed {
        return Ok(0);
    }

    sqlx::query("DELETE FROM traffic_samples_raw WHERE node_id = $1")
        .bind(physical_id)
        .execute(&mut **tx)
        .await?;
    batch_insert_raw_samples(tx, &repaired_rows).await?;
    rebuild_family_monthly_traffic(tx, &family_ids, stats_tz).await?;

    Ok(repaired_rows.len())
}

/// Loads `node_inbound_samples_raw` grouped by `(time, node_id)` for a node family.
async fn load_inbound_samples_by_time(
    tx: &mut Transaction<'_, Postgres>,
    family_ids: &[Uuid],
) -> Result<HashMap<DateTime<Utc>, HashMap<Uuid, (i64, i64)>>, sqlx::Error> {
    let rows = sqlx::query_as::<_, (DateTime<Utc>, Uuid, i64, i64)>(
        r"
        SELECT
            time,
            node_id,
            COALESCE(SUM(uplink_bytes), 0)::bigint,
            COALESCE(SUM(downlink_bytes), 0)::bigint
        FROM node_inbound_samples_raw
        WHERE node_id = ANY($1)
        GROUP BY time, node_id
        ",
    )
    .bind(family_ids)
    .fetch_all(&mut **tx)
    .await?;

    let mut by_time: HashMap<DateTime<Utc>, HashMap<Uuid, (i64, i64)>> = HashMap::new();
    for (ts, nid, up, down) in rows {
        by_time.entry(ts).or_default().insert(nid, (up, down));
    }
    Ok(by_time)
}

/// Reattributes historical `physical_id` raw samples to logical child nodes with byte conservation.
fn reattribute_samples_in_memory(
    physical_id: Uuid,
    physical_rows: &[RawSampleRow],
    user_family_grants: &HashMap<Uuid, Vec<Uuid>>,
    inbound_by_time: &HashMap<DateTime<Utc>, HashMap<Uuid, (i64, i64)>>,
    already_split_child_keys: &HashSet<(DateTime<Utc>, Uuid)>,
) -> (Vec<RawSampleRow>, bool) {
    let empty_grants = Vec::new();
    let empty_inbound = HashMap::new();
    let mut out = Vec::with_capacity(physical_rows.len());
    let mut changed = false;

    for row in physical_rows {
        if already_split_child_keys.contains(&(row.time, row.user_id)) {
            out.push(row.clone());
            continue;
        }

        let granted = user_family_grants
            .get(&row.user_id)
            .unwrap_or(&empty_grants);
        let per_logical_node = inbound_by_time.get(&row.time).unwrap_or(&empty_inbound);
        let allocations = distribute_user_traffic_to_nodes(
            physical_id,
            true,
            granted,
            &[],
            per_logical_node,
            row.uplink_bytes,
            row.downlink_bytes,
            row.uplink_bps,
            row.downlink_bps,
        );

        if row.uplink_bytes <= 0 && row.downlink_bytes <= 0 {
            let target = allocations.first().map_or(physical_id, |a| a.0);
            if target != row.node_id {
                changed = true;
            }
            out.push(RawSampleRow {
                node_id: target,
                ..row.clone()
            });
            continue;
        }

        for (target_node_id, alloc_up, alloc_down, alloc_up_bps, alloc_down_bps) in allocations {
            if alloc_up > 0 || alloc_down > 0 {
                if target_node_id != row.node_id
                    || alloc_up != row.uplink_bytes
                    || alloc_down != row.downlink_bytes
                {
                    changed = true;
                }
                out.push(RawSampleRow {
                    time: row.time,
                    node_id: target_node_id,
                    user_id: row.user_id,
                    uplink_bytes: alloc_up,
                    downlink_bytes: alloc_down,
                    uplink_bps: alloc_up_bps,
                    downlink_bps: alloc_down_bps,
                });
            }
        }
    }

    (out, changed)
}

/// Inserts repaired `traffic_samples_raw` rows in bounded `UNNEST` batches.
async fn batch_insert_raw_samples(
    tx: &mut Transaction<'_, Postgres>,
    rows: &[RawSampleRow],
) -> Result<(), sqlx::Error> {
    for chunk in rows.chunks(REPAIR_INSERT_CHUNK_SIZE) {
        let mut times = Vec::with_capacity(chunk.len());
        let mut node_ids = Vec::with_capacity(chunk.len());
        let mut user_ids = Vec::with_capacity(chunk.len());
        let mut uplinks = Vec::with_capacity(chunk.len());
        let mut downlinks = Vec::with_capacity(chunk.len());
        let mut up_bps = Vec::with_capacity(chunk.len());
        let mut down_bps = Vec::with_capacity(chunk.len());

        for r in chunk {
            times.push(r.time);
            node_ids.push(r.node_id);
            user_ids.push(r.user_id);
            uplinks.push(r.uplink_bytes);
            downlinks.push(r.downlink_bytes);
            up_bps.push(r.uplink_bps);
            down_bps.push(r.downlink_bps);
        }

        sqlx::query(
            r"
            INSERT INTO traffic_samples_raw (
                time, node_id, user_id, uplink_bytes, downlink_bytes, uplink_bps, downlink_bps
            )
            SELECT * FROM UNNEST(
                $1::timestamptz[], $2::uuid[], $3::uuid[],
                $4::bigint[], $5::bigint[], $6::bigint[], $7::bigint[]
            )
            ",
        )
        .bind(&times)
        .bind(&node_ids)
        .bind(&user_ids)
        .bind(&uplinks)
        .bind(&downlinks)
        .bind(&up_bps)
        .bind(&down_bps)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

/// Composite `(stat_month, user_id, node_id)` key for monthly traffic aggregation.
type MonthlyNodeKey = (NaiveDate, Uuid, Uuid);

/// Aggregated `(uplink_bytes, downlink_bytes, peak_uplink_bps, peak_downlink_bps)` totals.
type MonthlyNodeTotals = (i64, i64, i64, i64);

/// Aggregates repaired `traffic_samples_raw` rows into `(stat_month, user_id, node_id)` totals.
fn aggregate_raw_samples_monthly(
    rows: &[RawSampleRow],
    stats_tz: Tz,
) -> BTreeMap<MonthlyNodeKey, MonthlyNodeTotals> {
    let mut monthly: BTreeMap<MonthlyNodeKey, MonthlyNodeTotals> = BTreeMap::new();
    for r in rows {
        let month = stat_month_for_timestamp(r.time, stats_tz);
        let entry = monthly
            .entry((month, r.user_id, r.node_id))
            .or_insert((0, 0, 0, 0));
        entry.0 = entry.0.saturating_add(r.uplink_bytes);
        entry.1 = entry.1.saturating_add(r.downlink_bytes);
        entry.2 = entry.2.max(r.uplink_bps);
        entry.3 = entry.3.max(r.downlink_bps);
    }
    monthly
}

/// Rebuilds `user_node_monthly_traffic` for a node family directly from repaired `traffic_samples_raw`.
async fn rebuild_family_monthly_traffic(
    tx: &mut Transaction<'_, Postgres>,
    family_ids: &[Uuid],
    stats_tz: Tz,
) -> Result<(), sqlx::Error> {
    let family_rows = sqlx::query_as::<_, RawSampleRow>(
        r"
        SELECT time, node_id, user_id, uplink_bytes, downlink_bytes, uplink_bps, downlink_bps
        FROM traffic_samples_raw
        WHERE node_id = ANY($1)
        ",
    )
    .bind(family_ids)
    .fetch_all(&mut **tx)
    .await?;

    let monthly = aggregate_raw_samples_monthly(&family_rows, stats_tz);

    sqlx::query("DELETE FROM user_node_monthly_traffic WHERE node_id = ANY($1)")
        .bind(family_ids)
        .execute(&mut **tx)
        .await?;

    let entries: Vec<(MonthlyNodeKey, MonthlyNodeTotals)> = monthly.into_iter().collect();
    for chunk in entries.chunks(REPAIR_INSERT_CHUNK_SIZE) {
        let mut months = Vec::with_capacity(chunk.len());
        let mut user_ids = Vec::with_capacity(chunk.len());
        let mut node_ids = Vec::with_capacity(chunk.len());
        let mut uplinks = Vec::with_capacity(chunk.len());
        let mut downlinks = Vec::with_capacity(chunk.len());
        let mut peak_ups = Vec::with_capacity(chunk.len());
        let mut peak_downs = Vec::with_capacity(chunk.len());

        for &((month, uid, nid), (up, down, p_up, p_down)) in chunk {
            months.push(month);
            user_ids.push(uid);
            node_ids.push(nid);
            uplinks.push(up);
            downlinks.push(down);
            peak_ups.push(p_up);
            peak_downs.push(p_down);
        }

        sqlx::query(
            r"
            INSERT INTO user_node_monthly_traffic (
                stat_month, user_id, node_id, uplink_bytes, downlink_bytes,
                peak_uplink_bps, peak_downlink_bps, updated_at
            )
            SELECT stat_month, user_id, node_id, uplink_bytes, downlink_bytes,
                   peak_uplink_bps, peak_downlink_bps, NOW()
            FROM UNNEST(
                $1::date[], $2::uuid[], $3::uuid[],
                $4::bigint[], $5::bigint[], $6::bigint[], $7::bigint[]
            ) AS t(
                stat_month, user_id, node_id, uplink_bytes, downlink_bytes,
                peak_uplink_bps, peak_downlink_bps
            )
            ",
        )
        .bind(&months)
        .bind(&user_ids)
        .bind(&node_ids)
        .bind(&uplinks)
        .bind(&downlinks)
        .bind(&peak_ups)
        .bind(&peak_downs)
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stat_month_respects_timezone_boundary() {
        // 2026-11-30 16:30:00 UTC is 2026-12-01 00:30:00 Asia/Shanghai
        let ts = Utc.with_ymd_and_hms(2026, 11, 30, 16, 30, 0).single();
        assert!(ts.is_some());
        if let Some(dt) = ts {
            let shanghai = stat_month_for_timestamp(dt, chrono_tz::Asia::Shanghai);
            let utc = stat_month_for_timestamp(dt, chrono_tz::UTC);
            assert_eq!(shanghai.to_string(), "2026-12-01");
            assert_eq!(utc.to_string(), "2026-11-01");
        }
    }

    #[test]
    fn parse_stat_month_validates_format() {
        let ok = parse_stat_month(Some("2026-11"), chrono_tz::UTC);
        assert!(ok.is_ok());
        let bad = parse_stat_month(Some("2026/11"), chrono_tz::UTC);
        assert!(bad.is_err());
    }

    #[test]
    fn month_utc_bounds_handles_timezone_and_year_rollover() {
        let Some(nov) = NaiveDate::from_ymd_opt(2026, 11, 1) else {
            return;
        };
        let (start, end) = month_utc_bounds(nov, chrono_tz::Asia::Shanghai);
        assert_eq!(start.to_rfc3339(), "2026-10-31T16:00:00+00:00");
        assert_eq!(end.to_rfc3339(), "2026-11-30T16:00:00+00:00");

        let Some(dec) = NaiveDate::from_ymd_opt(2026, 12, 1) else {
            return;
        };
        let (dec_start, dec_end) = month_utc_bounds(dec, chrono_tz::UTC);
        assert_eq!(dec_start.to_rfc3339(), "2026-12-01T00:00:00+00:00");
        assert_eq!(dec_end.to_rfc3339(), "2027-01-01T00:00:00+00:00");
    }

    #[test]
    fn distribute_user_traffic_credits_logical_child_only_grant() {
        let physical = Uuid::new_v4();
        let logical_via = Uuid::new_v4();
        let per_node = HashMap::from([(physical, (1000, 2000)), (logical_via, (500, 1500))]);

        let out = distribute_user_traffic_to_nodes(
            physical,
            true,
            &[logical_via],
            &[],
            &per_node,
            500,
            1500,
            100,
            300,
        );
        assert_eq!(out, vec![(logical_via, 500, 1500, 100, 300)]);
    }

    #[test]
    fn distribute_user_traffic_picks_active_logical_child_when_both_granted() {
        let physical = Uuid::new_v4();
        let logical_via = Uuid::new_v4();
        let per_node = HashMap::from([(logical_via, (400, 1200))]);

        let out = distribute_user_traffic_to_nodes(
            physical,
            true,
            &[physical, logical_via],
            &[],
            &per_node,
            400,
            1200,
            80,
            240,
        );
        assert_eq!(out, vec![(logical_via, 400, 1200, 80, 240)]);
    }

    #[test]
    fn distribute_user_traffic_ignores_probe_noise_on_idle_sibling_when_active_inbound_known() {
        let physical = Uuid::new_v4();
        let logical_via = Uuid::new_v4();
        let per_node = HashMap::from([
            (physical, (14_883, 5_006)),
            (logical_via, (347_248, 77_867)),
        ]);

        let out = distribute_user_traffic_to_nodes(
            physical,
            true,
            &[physical, logical_via],
            &[logical_via],
            &per_node,
            347_248,
            77_867,
            10_000,
            2_000,
        );
        assert_eq!(out, vec![(logical_via, 347_248, 77_867, 10_000, 2_000)]);
    }

    #[test]
    fn distribute_user_traffic_splits_proportionally_with_exact_conservation() {
        let physical = Uuid::new_v4();
        let logical_via = Uuid::new_v4();
        let per_node = HashMap::from([(physical, (1, 3)), (logical_via, (3, 7))]);

        let out = distribute_user_traffic_to_nodes(
            physical,
            true,
            &[physical, logical_via],
            &[],
            &per_node,
            1001,
            2003,
            200,
            400,
        );
        assert_eq!(out.len(), 2);
        let total_up: i64 = out.iter().map(|x| x.1).sum();
        let total_down: i64 = out.iter().map(|x| x.2).sum();
        assert_eq!(total_up, 1001);
        assert_eq!(total_down, 2003);
        let logical_row = out.iter().find(|x| x.0 == logical_via);
        assert!(logical_row.is_some());
        if let Some(row) = logical_row {
            assert!(row.1 > 700);
            assert!(row.2 > 1300);
        }
    }

    #[test]
    fn reattribute_samples_moves_historical_child_traffic_and_skips_already_split() {
        let physical = Uuid::new_v4();
        let logical_via = Uuid::new_v4();
        let user_via_only = Uuid::new_v4();
        let user_already_split = Uuid::new_v4();

        let t1 = Utc
            .with_ymd_and_hms(2026, 11, 29, 12, 0, 0)
            .single()
            .unwrap_or_else(Utc::now);
        let t2 = Utc
            .with_ymd_and_hms(2026, 11, 30, 3, 0, 0)
            .single()
            .unwrap_or_else(Utc::now);

        let physical_rows = vec![
            RawSampleRow {
                time: t1,
                node_id: physical,
                user_id: user_via_only,
                uplink_bytes: 500,
                downlink_bytes: 1500,
                uplink_bps: 100,
                downlink_bps: 300,
            },
            RawSampleRow {
                time: t2,
                node_id: physical,
                user_id: user_already_split,
                uplink_bytes: 200,
                downlink_bytes: 400,
                uplink_bps: 20,
                downlink_bps: 40,
            },
        ];

        let grants = HashMap::from([
            (user_via_only, vec![logical_via]),
            (user_already_split, vec![physical, logical_via]),
        ]);
        let inbound_by_time = HashMap::from([(
            t1,
            HashMap::from([(physical, (1000, 2000)), (logical_via, (500, 1500))]),
        )]);
        let already_split = HashSet::from([(t2, user_already_split)]);

        let (repaired, changed) = reattribute_samples_in_memory(
            physical,
            &physical_rows,
            &grants,
            &inbound_by_time,
            &already_split,
        );

        assert!(changed);
        assert_eq!(repaired.len(), 2);
        assert_eq!(repaired[0].node_id, logical_via);
        assert_eq!(repaired[0].uplink_bytes, 500);
        assert_eq!(repaired[0].downlink_bytes, 1500);
        assert_eq!(repaired[1].node_id, physical);
        assert_eq!(repaired[1].uplink_bytes, 200);

        let monthly = aggregate_raw_samples_monthly(&repaired, chrono_tz::Asia::Shanghai);
        let Some(nov) = NaiveDate::from_ymd_opt(2026, 11, 1) else {
            return;
        };
        assert_eq!(
            monthly.get(&(nov, user_via_only, logical_via)),
            Some(&(500, 1500, 100, 300))
        );
        assert_eq!(
            monthly.get(&(nov, user_already_split, physical)),
            Some(&(200, 400, 20, 40))
        );
    }
}
