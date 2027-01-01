//! Monthly billing calculation shared by statement snapshots and admin recalculation.
//!
//! The formula mirrors the user portal: per-node traffic cost uses `price_per_gb`, and
//! monthly fixed fees are amortized across the active (traffic > 0) authorized users of
//! each physical machine and logical add-on node.

use chrono::NaiveDate;
use sqlx::FromRow;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

use super::to_units;

/// Decimal gigabyte divisor (1 GB = 1,000,000,000 bytes), matching the portal.
const BYTES_PER_GB: f64 = 1_000_000_000.0;

/// One snapshotted charge line of a monthly statement.
#[derive(Debug, Clone)]
pub struct BillingLine {
    /// Line kind (`traffic`, `machine_fee`, or `logical_fee`).
    pub kind: &'static str,
    /// Node UUID when the line originates from a node.
    pub node_id: Option<Uuid>,
    /// Node display name at snapshot time.
    pub node_name: String,
    /// Traffic bytes for `traffic` lines, or payer count for fee lines.
    pub quantity: i64,
    /// Per-GB price or full monthly fee at snapshot time.
    pub unit_price: f64,
    /// Line amount in integer billing units.
    pub amount_units: i64,
}

/// Full computed charge breakdown for one user and month.
#[derive(Debug, Clone, Default)]
pub struct BillingBreakdown {
    /// Total traffic cost in billing units.
    pub traffic_units: i64,
    /// Total amortized fixed fees in billing units.
    pub fixed_units: i64,
    /// Grand total (`traffic_units + fixed_units`).
    pub total_units: i64,
    /// Itemized lines that make up the total.
    pub lines: Vec<BillingLine>,
}

/// Computes total traffic cost from combined uplink and downlink bytes.
#[must_use]
#[allow(clippy::cast_precision_loss)]
pub fn calc_traffic_cost(uplink_bytes: i64, downlink_bytes: i64, price_per_gb: f64) -> f64 {
    if !price_per_gb.is_finite() || price_per_gb <= 0.0 {
        return 0.0;
    }
    let total_bytes = uplink_bytes.max(0).saturating_add(downlink_bytes.max(0));
    (total_bytes as f64 / BYTES_PER_GB) * price_per_gb
}

/// Splits a monthly fee across paying (traffic > 0) authorized users.
#[must_use]
#[allow(clippy::cast_precision_loss)]
pub fn calc_fixed_fee_share(fee_monthly: f64, payer_count: i64) -> f64 {
    if !fee_monthly.is_finite() || fee_monthly <= 0.0 || payer_count <= 0 {
        return 0.0;
    }
    fee_monthly / payer_count as f64
}

/// Account context required for billing calculation.
#[derive(Debug, FromRow)]
struct UserBillingContext {
    /// Account type (`user` or `relay`).
    account_type: String,
    /// Whether the user had any traffic in the month.
    has_traffic: bool,
}

/// Per-node traffic row for a user and month.
#[derive(Debug, FromRow)]
struct TrafficUsageRow {
    /// Node UUID.
    node_id: Uuid,
    /// Node display name.
    node_name: String,
    /// Monthly uplink bytes.
    uplink_bytes: i64,
    /// Monthly downlink bytes.
    downlink_bytes: i64,
    /// Per-GB price.
    price_per_gb: f64,
}

/// Amortized fixed-fee row before computing the user's share.
#[derive(Debug, FromRow)]
struct FeeRow {
    /// Node UUID (physical machine or logical node).
    node_id: Uuid,
    /// Node display name.
    node_name: String,
    /// Full monthly fee.
    fixed_fee_monthly: f64,
    /// Number of active paying users sharing this fee.
    payer_count: i64,
}

/// Computes the itemized breakdown for one user and calendar month.
///
/// # Errors
/// Returns a database error if queries fail, or `404 Not Found` when the user does not exist.
#[allow(clippy::too_many_lines)]
pub async fn compute_breakdown(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<BillingBreakdown> {
    let context = sqlx::query_as::<_, UserBillingContext>(
        r"
        SELECT
            u.account_type,
            (COALESCE(t.uplink_bytes, 0) + COALESCE(t.downlink_bytes, 0) > 0) AS has_traffic
        FROM users u
        LEFT JOIN user_monthly_traffic t
            ON t.user_id = u.id AND t.stat_month = $2
        WHERE u.id = $1
        ",
    )
    .bind(user_id)
    .bind(stat_month)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("user not found".to_owned()))?;

    let traffic_rows = sqlx::query_as::<_, TrafficUsageRow>(
        r"
        SELECT
            n.id AS node_id,
            n.name AS node_name,
            COALESCE(unm.uplink_bytes, 0) AS uplink_bytes,
            COALESCE(unm.downlink_bytes, 0) AS downlink_bytes,
            n.price_per_gb
        FROM nodes n
        JOIN user_node_monthly_traffic unm
            ON unm.node_id = n.id AND unm.user_id = $1 AND unm.stat_month = $2
        WHERE (unm.uplink_bytes + unm.downlink_bytes) > 0
          AND n.id IN (
              SELECT node_id FROM user_node_grants WHERE user_id = $1
              UNION
              SELECT ngm.node_id
              FROM user_node_group_grants g
              JOIN node_group_members ngm ON ngm.group_id = g.group_id
              WHERE g.user_id = $1
          )
        ORDER BY n.name ASC
        ",
    )
    .bind(user_id)
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;

    let mut lines = Vec::new();
    let mut traffic_units = 0_i64;
    for row in traffic_rows {
        let total_bytes = row
            .uplink_bytes
            .max(0)
            .saturating_add(row.downlink_bytes.max(0));
        let amount_units = to_units(calc_traffic_cost(
            row.uplink_bytes,
            row.downlink_bytes,
            row.price_per_gb,
        ));
        traffic_units = traffic_units.saturating_add(amount_units);
        lines.push(BillingLine {
            kind: "traffic",
            node_id: Some(row.node_id),
            node_name: row.node_name,
            quantity: total_bytes,
            unit_price: row.price_per_gb,
            amount_units,
        });
    }

    let mut fixed_units = 0_i64;
    if context.account_type == "user" && context.has_traffic {
        let machine_rows = load_machine_fee_rows(state, user_id, stat_month).await?;
        for row in machine_rows {
            let share = calc_fixed_fee_share(row.fixed_fee_monthly, row.payer_count);
            let amount_units = to_units(share);
            fixed_units = fixed_units.saturating_add(amount_units);
            lines.push(BillingLine {
                kind: "machine_fee",
                node_id: Some(row.node_id),
                node_name: row.node_name,
                quantity: row.payer_count,
                unit_price: row.fixed_fee_monthly,
                amount_units,
            });
        }

        let logical_rows = load_logical_fee_rows(state, user_id, stat_month).await?;
        for row in logical_rows {
            let share = calc_fixed_fee_share(row.fixed_fee_monthly, row.payer_count);
            let amount_units = to_units(share);
            fixed_units = fixed_units.saturating_add(amount_units);
            lines.push(BillingLine {
                kind: "logical_fee",
                node_id: Some(row.node_id),
                node_name: row.node_name,
                quantity: row.payer_count,
                unit_price: row.fixed_fee_monthly,
                amount_units,
            });
        }
    }

    let total_units = traffic_units.saturating_add(fixed_units);
    Ok(BillingBreakdown {
        traffic_units,
        fixed_units,
        total_units,
        lines,
    })
}

/// Loads physical machine fixed-fee rows authorized to the user with active payer counts.
async fn load_machine_fee_rows(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<Vec<FeeRow>> {
    let rows = sqlx::query_as::<_, FeeRow>(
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
    Ok(rows)
}

/// Loads logical-node add-on fee rows authorized to the user with active payer counts.
async fn load_logical_fee_rows(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<Vec<FeeRow>> {
    let rows = sqlx::query_as::<_, FeeRow>(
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
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn traffic_cost_matches_portal_formula() {
        let cost = calc_traffic_cost(500_000_000, 500_000_000, 2.0);
        assert!((cost - 2.0).abs() < 1e-9);
        assert!((calc_traffic_cost(1_000_000_000, 0, 0.0)).abs() < f64::EPSILON);
        assert!((calc_traffic_cost(1_000_000_000, 0, f64::NAN)).abs() < f64::EPSILON);
    }

    #[test]
    fn fixed_fee_share_splits_evenly_and_guards_zero() {
        let share = calc_fixed_fee_share(30.0, 3);
        assert!((share - 10.0).abs() < 1e-9);
        assert!((calc_fixed_fee_share(30.0, 0)).abs() < f64::EPSILON);
        assert!((calc_fixed_fee_share(0.0, 2)).abs() < f64::EPSILON);
    }

    #[test]
    fn units_preserve_fractional_fees() {
        let share = calc_fixed_fee_share(100.0, 3);
        assert_eq!(to_units(share), 333_333);
    }
}
