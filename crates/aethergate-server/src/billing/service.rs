//! Billing statement lifecycle, checkout creation, and payment settlement.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, NaiveDate, Utc};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::telemetry::month_utc_bounds;

use super::calc;
use super::fastspring::{self, WebhookEvent};
use super::settings::{self, BillingPaymentSettings};
use super::{
    BILLING_CURRENCY, from_units, month_for_timestamp, month_range, next_month, previous_month,
    to_units,
};

/// `panel_settings` key storing the last month for which bills were closed.
const CLOSED_THROUGH_KEY: &str = "billing_closed_through";

/// Manual payment expiry window in days.
const MANUAL_PAYMENT_TTL_DAYS: i64 = 30;

/// Due-date offset from the first day of the following month (14 days → the 15th).
const DUE_DAY_OFFSET_DAYS: i64 = 14;

/// Stored monthly statement row.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct StatementRow {
    /// Statement UUID.
    pub id: Uuid,
    /// Owner user UUID.
    pub user_id: Uuid,
    /// First day of the billed calendar month.
    pub stat_month: NaiveDate,
    /// Billing currency code.
    pub currency: String,
    /// Traffic cost in integer billing units.
    pub traffic_units: i64,
    /// Fixed fee total in integer billing units.
    pub fixed_units: i64,
    /// Total amount due in integer billing units.
    pub total_units: i64,
    /// Amount paid in integer billing units.
    pub paid_units: i64,
    /// Statement status (`pending`, `paid`, `void`, `refunded`).
    pub status: String,
    /// Payment due timestamp.
    pub due_at: DateTime<Utc>,
    /// Issue timestamp.
    pub issued_at: DateTime<Utc>,
    /// Snapshot freeze timestamp (`None` while the month is still open).
    pub closed_at: Option<DateTime<Utc>>,
}

/// Statement DTO returned to the portal and admin UI.
#[derive(Debug, Clone, Serialize)]
pub struct StatementDto {
    /// Statement UUID.
    pub id: Uuid,
    /// First day of the billed calendar month.
    pub stat_month: NaiveDate,
    /// Billing currency code.
    pub currency: String,
    /// Traffic cost in currency units.
    pub traffic_cost: f64,
    /// Fixed fee total in currency units.
    pub fixed_fee: f64,
    /// Total amount due in currency units.
    pub total_cost: f64,
    /// Amount paid in currency units.
    pub paid_cost: f64,
    /// Exact amount required to settle this bill in a single payment.
    pub amount_due: f64,
    /// Statement status.
    pub status: String,
    /// Payment due timestamp.
    pub due_at: DateTime<Utc>,
    /// Issue timestamp.
    pub issued_at: DateTime<Utc>,
    /// Snapshot freeze timestamp.
    pub closed_at: Option<DateTime<Utc>>,
    /// Whether this statement covers the still-open current month.
    pub is_live: bool,
    /// Whether the statement is unpaid and past due.
    pub overdue: bool,
    /// Whether an unexpired payment attempt exists.
    pub pending_payment: bool,
}

/// Statement line item DTO.
#[derive(Debug, Clone, Serialize)]
pub struct StatementItemDto {
    /// Line kind (`traffic`, `machine_fee`, `logical_fee`).
    pub kind: String,
    /// Node UUID when applicable.
    pub node_id: Option<Uuid>,
    /// Node display name snapshot.
    pub node_name: String,
    /// Traffic bytes or payer count.
    pub quantity: i64,
    /// Per-GB price or full monthly fee.
    pub unit_price: f64,
    /// Line amount in currency units.
    pub amount: f64,
}

/// Payment attempt DTO.
#[derive(Debug, Clone, Serialize)]
pub struct PaymentDto {
    /// Payment UUID.
    pub id: Uuid,
    /// Merchant order number.
    pub out_trade_no: String,
    /// Payment provider (`manual` or `fastspring`).
    pub provider: String,
    /// Payment amount in currency units.
    pub amount: f64,
    /// Payment currency.
    pub currency: String,
    /// Payment status.
    pub status: String,
    /// Hosted checkout URL for redirect providers.
    pub checkout_url: Option<String>,
    /// Creation timestamp.
    pub created_at: DateTime<Utc>,
    /// Settlement timestamp.
    pub paid_at: Option<DateTime<Utc>>,
    /// Expiry timestamp.
    pub expires_at: DateTime<Utc>,
}

/// Statement detail DTO including items and payment attempts.
#[derive(Debug, Clone, Serialize)]
pub struct StatementDetailDto {
    /// Statement summary.
    pub statement: StatementDto,
    /// Itemized charge lines.
    pub items: Vec<StatementItemDto>,
    /// Payment attempts ordered newest first.
    pub payments: Vec<PaymentDto>,
}

/// Portal billing overview DTO.
#[derive(Debug, Clone, Serialize)]
pub struct BillingListDto {
    /// Billing currency code.
    pub currency: String,
    /// First month the user is billed for (registration month).
    pub registration_month: NaiveDate,
    /// Current calendar month in the stats timezone.
    pub current_month: NaiveDate,
    /// Outstanding amount across all unpaid statements.
    pub outstanding_total: f64,
    /// Total paid amount across all statements.
    pub paid_total: f64,
    /// Statements ordered newest month first.
    pub statements: Vec<StatementDto>,
}

/// Available payment method DTO.
#[derive(Debug, Clone, Serialize)]
pub struct PaymentMethodDto {
    /// Provider identifier.
    pub id: String,
    /// Whether the method can be used right now.
    pub enabled: bool,
    /// Whether the provider is fully configured.
    pub configured: bool,
}

/// Payment methods response DTO.
#[derive(Debug, Clone, Serialize)]
pub struct PaymentMethodsDto {
    /// Billing currency code.
    pub currency: String,
    /// Whether offline/manual payment is enabled.
    pub manual_enabled: bool,
    /// Offline payment instructions.
    pub manual_instructions: String,
    /// Available providers.
    pub methods: Vec<PaymentMethodDto>,
}

/// Checkout creation response DTO.
#[derive(Debug, Clone, Serialize)]
pub struct CheckoutDto {
    /// Created or reused payment attempt.
    pub payment: PaymentDto,
    /// Checkout mode (`manual` or `redirect`).
    pub mode: String,
    /// Hosted checkout URL when redirecting to an external provider.
    pub checkout_url: Option<String>,
    /// Offline payment instructions for the manual flow.
    pub instructions: Option<String>,
}

/// Admin statement row including user summary fields.
#[derive(Debug, Clone, Serialize)]
pub struct AdminStatementDto {
    /// Statement summary.
    #[serde(flatten)]
    pub statement: StatementDto,
    /// Owner user UUID.
    pub user_id: Uuid,
    /// Owner display name.
    pub display_name: String,
    /// Owner email.
    pub email: Option<String>,
    /// Owner avatar URL.
    pub avatar_url: Option<String>,
    /// Owner proxy username.
    pub proxy_username: String,
}

/// Stored payment row (only the columns used by billing flows).
#[derive(Debug, Clone, sqlx::FromRow)]
struct PaymentRow {
    /// Payment UUID.
    id: Uuid,
    /// Statement UUID.
    statement_id: Uuid,
    /// Provider identifier.
    provider: String,
    /// Merchant order number.
    out_trade_no: String,
    /// Amount in billing units.
    amount_units: i64,
    /// Currency code.
    currency: String,
    /// Payment status.
    status: String,
    /// Hosted checkout URL.
    checkout_url: Option<String>,
    /// Expected currency for callback validation.
    expected_currency: Option<String>,
    /// Expected amount in billing units for callback validation.
    expected_amount_units: Option<i64>,
    /// Creation timestamp.
    created_at: DateTime<Utc>,
    /// Settlement timestamp.
    paid_at: Option<DateTime<Utc>>,
    /// Expiry timestamp.
    expires_at: DateTime<Utc>,
}

/// Raw admin list row.
#[derive(Debug, sqlx::FromRow)]
struct AdminStatementRow {
    /// Statement UUID.
    id: Uuid,
    /// Owner user UUID.
    user_id: Uuid,
    /// First day of the billed month.
    stat_month: NaiveDate,
    /// Currency code.
    currency: String,
    /// Traffic units.
    traffic_units: i64,
    /// Fixed fee units.
    fixed_units: i64,
    /// Total units.
    total_units: i64,
    /// Paid units.
    paid_units: i64,
    /// Statement status.
    status: String,
    /// Due timestamp.
    due_at: DateTime<Utc>,
    /// Issue timestamp.
    issued_at: DateTime<Utc>,
    /// Freeze timestamp.
    closed_at: Option<DateTime<Utc>>,
    /// Owner display name.
    display_name: String,
    /// Owner email.
    email: Option<String>,
    /// Owner avatar URL.
    avatar_url: Option<String>,
    /// Owner proxy username.
    proxy_username: String,
    /// Whether an unexpired pending payment exists.
    pending_payment: bool,
}

impl StatementRow {
    /// Only finalized past months can be collected, even from older clients.
    fn is_issued(&self, current_month: NaiveDate) -> bool {
        self.stat_month < current_month && self.closed_at.is_some()
    }

    /// Returns the collectible amount for totals and overdue status, excluding estimates.
    fn amount_due(&self, current_month: NaiveDate) -> i64 {
        if !self.is_issued(current_month) || matches!(self.status.as_str(), "void" | "paid") {
            return 0;
        }
        self.total_units.saturating_sub(self.paid_units).max(0)
    }

    /// Checks that a payment can be started or recorded and returns the remaining units.
    fn payable_balance(&self, current_month: NaiveDate) -> AppResult<i64> {
        if !self.is_issued(current_month) {
            return Err(AppError::Conflict(
                "statement has not been issued".to_owned(),
            ));
        }
        if self.status == "void" || self.total_units <= 0 {
            return Err(AppError::BadRequest(
                "statement has no amount due".to_owned(),
            ));
        }
        let balance = self.amount_due(current_month);
        if balance == 0 {
            return Err(AppError::Conflict("statement is already paid".to_owned()));
        }
        Ok(balance)
    }
}

/// Converts a stored statement row into its API DTO.
fn statement_to_dto(
    row: &StatementRow,
    current_month: NaiveDate,
    pending_payment: bool,
) -> StatementDto {
    let due = row.amount_due(current_month);
    StatementDto {
        id: row.id,
        stat_month: row.stat_month,
        currency: row.currency.clone(),
        traffic_cost: from_units(row.traffic_units),
        fixed_fee: from_units(row.fixed_units),
        total_cost: from_units(row.total_units),
        paid_cost: from_units(row.paid_units),
        amount_due: from_units(due),
        status: row.status.clone(),
        due_at: row.due_at,
        issued_at: row.issued_at,
        closed_at: row.closed_at,
        is_live: row.stat_month == current_month,
        overdue: due > 0 && row.due_at < Utc::now(),
        pending_payment: due > 0 && pending_payment,
    }
}

/// Converts a stored payment row into its API DTO.
fn payment_to_dto(row: &PaymentRow) -> PaymentDto {
    let expired =
        matches!(row.status.as_str(), "created" | "pending") && row.expires_at <= Utc::now();
    PaymentDto {
        id: row.id,
        out_trade_no: row.out_trade_no.clone(),
        provider: row.provider.clone(),
        amount: from_units(row.amount_units),
        currency: row.currency.clone(),
        status: if expired {
            "expired".to_owned()
        } else {
            row.status.clone()
        },
        checkout_url: if !expired && row.status == "pending" {
            row.checkout_url.clone()
        } else {
            None
        },
        created_at: row.created_at,
        paid_at: row.paid_at,
        expires_at: row.expires_at,
    }
}

/// Computes the payment due timestamp (15th of the following month in the stats timezone).
fn due_at_for(stat_month: NaiveDate, tz: chrono_tz::Tz) -> DateTime<Utc> {
    let (next_start, _) = month_utc_bounds(next_month(stat_month), tz);
    next_start + Duration::days(DUE_DAY_OFFSET_DAYS)
}

/// Loads a statement by primary key.
async fn load_statement_by_id(state: &AppState, statement_id: Uuid) -> AppResult<StatementRow> {
    sqlx::query_as::<_, StatementRow>(
        r"
        SELECT id, user_id, stat_month, currency, traffic_units, fixed_units, total_units,
               paid_units, status, due_at, issued_at, closed_at
        FROM billing_statements
        WHERE id = $1
        ",
    )
    .bind(statement_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("statement not found".to_owned()))
}

/// Loads the statement for a user and month, if it exists.
async fn find_statement(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<Option<StatementRow>> {
    let row = sqlx::query_as::<_, StatementRow>(
        r"
        SELECT id, user_id, stat_month, currency, traffic_units, fixed_units, total_units,
               paid_units, status, due_at, issued_at, closed_at
        FROM billing_statements
        WHERE user_id = $1 AND stat_month = $2
        ",
    )
    .bind(user_id)
    .bind(stat_month)
    .fetch_optional(&state.db)
    .await?;
    Ok(row)
}

/// Inserts statement items for a newly computed breakdown.
async fn insert_statement_items(
    tx: &mut Transaction<'_, Postgres>,
    statement_id: Uuid,
    lines: &[calc::BillingLine],
) -> Result<(), sqlx::Error> {
    for line in lines {
        sqlx::query(
            r"
            INSERT INTO billing_statement_items
                (statement_id, kind, node_id, node_name, quantity, unit_price, amount_units)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ",
        )
        .bind(statement_id)
        .bind(line.kind)
        .bind(line.node_id)
        .bind(&line.node_name)
        .bind(line.quantity)
        .bind(line.unit_price)
        .bind(line.amount_units)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

/// Creates the statement for a user and month if it does not exist yet.
///
/// # Errors
/// Returns a database error if the statement cannot be persisted.
pub async fn ensure_statement(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<StatementRow> {
    if let Some(existing) = find_statement(state, user_id, stat_month).await? {
        return Ok(existing);
    }

    let breakdown = calc::compute_breakdown(state, user_id, stat_month).await?;
    let now = Utc::now();
    let current_month = month_for_timestamp(now, state.stats_tz);
    let statement_id = Uuid::new_v4();
    let status = if breakdown.total_units > 0 {
        "pending"
    } else {
        "void"
    };
    let closed_at = (stat_month < current_month).then_some(now);

    let mut tx = state.db.begin().await?;
    let inserted: Option<Uuid> = sqlx::query_scalar(
        r"
        INSERT INTO billing_statements
            (id, user_id, stat_month, currency, traffic_units, fixed_units, total_units,
             paid_units, status, due_at, issued_at, closed_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $10, $11)
        ON CONFLICT (user_id, stat_month) DO NOTHING
        RETURNING id
        ",
    )
    .bind(statement_id)
    .bind(user_id)
    .bind(stat_month)
    .bind(BILLING_CURRENCY)
    .bind(breakdown.traffic_units)
    .bind(breakdown.fixed_units)
    .bind(breakdown.total_units)
    .bind(status)
    .bind(due_at_for(stat_month, state.stats_tz))
    .bind(now)
    .bind(closed_at)
    .fetch_optional(&mut *tx)
    .await?;

    if inserted.is_some() {
        insert_statement_items(&mut tx, statement_id, &breakdown.lines).await?;
    }
    tx.commit().await?;

    if let Some(existing) = find_statement(state, user_id, stat_month).await? {
        return Ok(existing);
    }
    Err(AppError::NotFound("statement not found".to_owned()))
}

/// Inserts a zero-amount closed statement without running the charge calculation.
async fn insert_zero_statement(
    state: &AppState,
    user_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<StatementRow> {
    let now = Utc::now();
    let statement_id = Uuid::new_v4();
    sqlx::query(
        r"
        INSERT INTO billing_statements
            (id, user_id, stat_month, currency, traffic_units, fixed_units, total_units,
             paid_units, status, due_at, issued_at, closed_at)
        VALUES ($1, $2, $3, $4, 0, 0, 0, 0, 'void', $5, $6, $6)
        ON CONFLICT (user_id, stat_month) DO NOTHING
        ",
    )
    .bind(statement_id)
    .bind(user_id)
    .bind(stat_month)
    .bind(BILLING_CURRENCY)
    .bind(due_at_for(stat_month, state.stats_tz))
    .bind(now)
    .execute(&state.db)
    .await?;
    find_statement(state, user_id, stat_month)
        .await?
        .ok_or_else(|| AppError::NotFound("statement not found".to_owned()))
}

/// Refreshes a live estimate or atomically freezes the final usage at rollover.
async fn refresh_open_statement(
    state: &AppState,
    row: &StatementRow,
    close: bool,
) -> AppResult<StatementRow> {
    if row.closed_at.is_some() || row.paid_units > 0 {
        return Ok(row.clone());
    }
    let breakdown = calc::compute_breakdown(state, row.user_id, row.stat_month).await?;
    let mut tx = state.db.begin().await?;
    let locked: Option<(Option<DateTime<Utc>>, i64)> = sqlx::query_as(
        "SELECT closed_at, paid_units FROM billing_statements WHERE id = $1 FOR UPDATE",
    )
    .bind(row.id)
    .fetch_optional(&mut *tx)
    .await?;

    let should_update = matches!(locked, Some((None, 0)));
    if should_update {
        sqlx::query("DELETE FROM billing_statement_items WHERE statement_id = $1")
            .bind(row.id)
            .execute(&mut *tx)
            .await?;
        insert_statement_items(&mut tx, row.id, &breakdown.lines).await?;
        let status = if breakdown.total_units > 0 {
            "pending"
        } else {
            "void"
        };
        sqlx::query(
            r"
            UPDATE billing_statements
            SET traffic_units = $2, fixed_units = $3, total_units = $4,
                status = $5, updated_at = NOW(),
                closed_at = CASE WHEN $6 THEN NOW() ELSE NULL END,
                issued_at = CASE WHEN $6 THEN NOW() ELSE issued_at END
            WHERE id = $1
            ",
        )
        .bind(row.id)
        .bind(breakdown.traffic_units)
        .bind(breakdown.fixed_units)
        .bind(breakdown.total_units)
        .bind(status)
        .bind(close)
        .execute(&mut *tx)
        .await?;
        if close {
            sqlx::query(
                "UPDATE billing_payments SET status = 'expired' WHERE statement_id = $1
                 AND status IN ('created', 'pending') AND amount_units <> $2",
            )
            .bind(row.id)
            .bind(breakdown.total_units)
            .execute(&mut *tx)
            .await?;
        }
    }
    tx.commit().await?;
    load_statement_by_id(state, row.id).await
}

/// Lists every month from registration to the current month for a user.
///
/// # Errors
/// Returns a database error if any query fails, or `404` when the user is missing.
#[allow(clippy::too_many_lines)]
pub async fn list_user_statements(state: &AppState, user_id: Uuid) -> AppResult<BillingListDto> {
    let user: Option<(DateTime<Utc>, String)> = sqlx::query_as(
        "SELECT created_at, account_type FROM users WHERE id = $1 AND deleted_at IS NULL",
    )
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?;
    let (created_at, account_type) =
        user.ok_or_else(|| AppError::NotFound("user not found".to_owned()))?;

    let now = Utc::now();
    let current_month = month_for_timestamp(now, state.stats_tz);
    let registration_month = month_for_timestamp(created_at, state.stats_tz);

    if account_type != "user" {
        return Ok(BillingListDto {
            currency: BILLING_CURRENCY.to_owned(),
            registration_month,
            current_month,
            outstanding_total: 0.0,
            paid_total: 0.0,
            statements: Vec::new(),
        });
    }

    let mut months = month_range(registration_month, current_month);
    months.reverse();

    let existing_rows = sqlx::query_as::<_, StatementRow>(
        r"
        SELECT id, user_id, stat_month, currency, traffic_units, fixed_units, total_units,
               paid_units, status, due_at, issued_at, closed_at
        FROM billing_statements
        WHERE user_id = $1
        ",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;
    let mut by_month: HashMap<NaiveDate, StatementRow> = existing_rows
        .into_iter()
        .map(|row| (row.stat_month, row))
        .collect();

    let traffic_months: HashSet<NaiveDate> = sqlx::query_scalar(
        r"
        SELECT stat_month FROM user_monthly_traffic
        WHERE user_id = $1 AND uplink_bytes + downlink_bytes > 0
        ",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();

    for month in &months {
        if let Some(row) = by_month.get(month).cloned() {
            if *month == current_month && row.closed_at.is_none() && row.paid_units == 0 {
                let refreshed = refresh_open_statement(state, &row, false).await?;
                by_month.insert(*month, refreshed);
            }
            continue;
        }
        let row = if *month != current_month && !traffic_months.contains(month) {
            insert_zero_statement(state, user_id, *month).await?
        } else {
            ensure_statement(state, user_id, *month).await?
        };
        by_month.insert(*month, row);
    }

    let pending_ids: HashSet<Uuid> = sqlx::query_scalar(
        r"
        SELECT DISTINCT statement_id FROM billing_payments
        WHERE user_id = $1 AND status IN ('created', 'pending') AND expires_at > NOW()
        ",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .collect();

    let mut outstanding_units = 0_i64;
    let mut paid_units_total = 0_i64;
    let mut statements = Vec::with_capacity(months.len());
    for month in &months {
        if let Some(row) = by_month.get(month) {
            outstanding_units = outstanding_units.saturating_add(row.amount_due(current_month));
            paid_units_total = paid_units_total.saturating_add(row.paid_units);
            statements.push(statement_to_dto(
                row,
                current_month,
                pending_ids.contains(&row.id),
            ));
        }
    }

    Ok(BillingListDto {
        currency: BILLING_CURRENCY.to_owned(),
        registration_month,
        current_month,
        outstanding_total: from_units(outstanding_units),
        paid_total: from_units(paid_units_total),
        statements,
    })
}

/// Loads a statement detail, optionally scoped to one user.
async fn load_statement_detail(
    state: &AppState,
    statement_id: Uuid,
    user_id: Option<Uuid>,
) -> AppResult<StatementDetailDto> {
    let row = match user_id {
        Some(owner_id) => {
            let found = sqlx::query_as::<_, StatementRow>(
                r"
                SELECT id, user_id, stat_month, currency, traffic_units, fixed_units, total_units,
                       paid_units, status, due_at, issued_at, closed_at
                FROM billing_statements
                WHERE id = $1 AND user_id = $2
                ",
            )
            .bind(statement_id)
            .bind(owner_id)
            .fetch_optional(&state.db)
            .await?;
            found.ok_or_else(|| AppError::NotFound("statement not found".to_owned()))?
        }
        None => load_statement_by_id(state, statement_id).await?,
    };

    let now = Utc::now();
    let current_month = month_for_timestamp(now, state.stats_tz);
    let row = if row.stat_month == current_month && row.closed_at.is_none() && row.paid_units == 0 {
        refresh_open_statement(state, &row, false).await?
    } else {
        row
    };

    let items = sqlx::query_as::<_, (String, Option<Uuid>, String, i64, f64, i64)>(
        r"
        SELECT kind, node_id, node_name, quantity, unit_price, amount_units
        FROM billing_statement_items
        WHERE statement_id = $1
        ORDER BY
            CASE kind WHEN 'traffic' THEN 0 WHEN 'machine_fee' THEN 1 ELSE 2 END,
            node_name ASC
        ",
    )
    .bind(row.id)
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(
        |(kind, node_id, node_name, quantity, unit_price, amount_units)| StatementItemDto {
            kind,
            node_id,
            node_name,
            quantity,
            unit_price,
            amount: from_units(amount_units),
        },
    )
    .collect();

    let payment_rows = load_payments_for_statement(state, row.id).await?;
    let pending_payment = payment_rows
        .iter()
        .any(|p| matches!(p.status.as_str(), "created" | "pending") && p.expires_at > now);
    let payments = payment_rows.iter().map(payment_to_dto).collect();

    Ok(StatementDetailDto {
        statement: statement_to_dto(&row, current_month, pending_payment),
        items,
        payments,
    })
}

/// Loads payment rows for a statement, newest first.
async fn load_payments_for_statement(
    state: &AppState,
    statement_id: Uuid,
) -> AppResult<Vec<PaymentRow>> {
    let rows = sqlx::query_as::<_, PaymentRow>(
        r"
        SELECT id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
               status, provider_session_id, provider_order_id, checkout_url, provider_trade_no,
               expected_currency, expected_amount_units, raw_notify, created_at, paid_at, expires_at
        FROM billing_payments
        WHERE statement_id = $1
        ORDER BY created_at DESC
        ",
    )
    .bind(statement_id)
    .fetch_all(&state.db)
    .await?;
    Ok(rows)
}

/// Loads a statement detail for its owner.
///
/// # Errors
/// Returns `404` when the statement does not exist for the user.
pub async fn get_user_statement(
    state: &AppState,
    user_id: Uuid,
    statement_id: Uuid,
) -> AppResult<StatementDetailDto> {
    load_statement_detail(state, statement_id, Some(user_id)).await
}

/// Returns the available payment methods and offline instructions.
///
/// # Errors
/// Returns a database error when loading settings fails.
pub async fn list_payment_methods(state: &AppState) -> AppResult<PaymentMethodsDto> {
    let cfg = settings::load(state).await?;
    let methods = vec![
        PaymentMethodDto {
            id: "manual".to_owned(),
            enabled: cfg.manual_enabled,
            configured: true,
        },
        PaymentMethodDto {
            id: "fastspring".to_owned(),
            enabled: cfg.fastspring.is_available(),
            configured: cfg.fastspring.is_configured(),
        },
    ];
    Ok(PaymentMethodsDto {
        currency: BILLING_CURRENCY.to_owned(),
        manual_enabled: cfg.manual_enabled,
        manual_instructions: cfg.manual_instructions,
        methods,
    })
}

/// Creates (or reuses) a checkout payment for an unpaid statement.
///
/// # Errors
/// Returns `400` when the provider is unavailable or the statement is not payable, `404`
/// when the statement does not belong to the user, or `409` when it is already paid.
pub async fn create_checkout(
    state: &AppState,
    user_id: Uuid,
    statement_id: Uuid,
    provider: &str,
) -> AppResult<CheckoutDto> {
    let cfg = settings::load(state).await?;
    let mut tx = state.db.begin().await?;
    let statement = lock_statement(&mut tx, statement_id).await?;
    if statement.user_id != user_id {
        return Err(AppError::NotFound("statement not found".to_owned()));
    }
    let balance = statement.payable_balance(month_for_timestamp(Utc::now(), state.stats_tz))?;
    let (prefix, status, ttl) = match provider {
        "manual" if cfg.manual_enabled => {
            ("MN", "pending", Duration::days(MANUAL_PAYMENT_TTL_DAYS))
        }
        "fastspring" if cfg.fastspring.is_available() => ("AG", "created", Duration::minutes(2)),
        _ => {
            return Err(AppError::BadRequest(
                "payment method is unavailable".to_owned(),
            ));
        }
    };
    // Concurrent requests for the same bill and method share one payment attempt.
    let existing = sqlx::query_as::<_, PaymentRow>(
        "SELECT * FROM billing_payments WHERE statement_id = $1 AND provider = $2
         AND status IN ('pending', 'created') AND expires_at > NOW() AND amount_units = $3
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(statement_id)
    .bind(provider)
    .bind(balance)
    .fetch_optional(&mut *tx)
    .await?;
    let needs_session = existing.is_none() && provider == "fastspring";
    let payment = if let Some(row) = existing {
        row
    } else {
        sqlx::query_as::<_, PaymentRow>(
            r"
            INSERT INTO billing_payments
                (id, statement_id, user_id, provider, out_trade_no, amount_units, currency, status, expires_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *
            ",
        )
        .bind(Uuid::new_v4())
        .bind(statement_id)
        .bind(user_id)
        .bind(provider)
        .bind(format!("{prefix}{}", Uuid::new_v4().simple()))
        .bind(balance)
        .bind(&statement.currency)
        .bind(status)
        .bind(Utc::now() + ttl)
        .fetch_one(&mut *tx)
        .await?
    };
    // Release the statement lock before contacting FastSpring.
    tx.commit().await?;
    let payment = if needs_session {
        create_fastspring_checkout(state, &statement, &cfg, &payment).await?
    } else {
        payment
    };
    let manual = provider == "manual";
    Ok(CheckoutDto {
        payment: payment_to_dto(&payment),
        mode: if manual { "manual" } else { "redirect" }.to_owned(),
        checkout_url: payment.checkout_url,
        instructions: manual.then_some(cfg.manual_instructions),
    })
}

/// Attaches a hosted checkout only while the reserved payment is still valid.
async fn create_fastspring_checkout(
    state: &AppState,
    statement: &StatementRow,
    cfg: &BillingPaymentSettings,
    payment: &PaymentRow,
) -> AppResult<PaymentRow> {
    let user_id = statement.user_id;
    let user_info: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT display_name, email FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_optional(&state.db)
            .await?;
    let (display_name, email) = user_info.unwrap_or_default();
    let payment_id = payment.id;
    let request = fastspring::CreateSessionRequest {
        out_trade_no: payment.out_trade_no.clone(),
        display_name: format!("Æthergate · {}", statement.stat_month.format("%Y-%m")),
        amount_units: payment.amount_units,
        email,
        display_name_user: display_name,
    };
    let session = match fastspring::create_checkout_session(state, &cfg.fastspring, &request).await
    {
        Ok(session) => session,
        Err(err) => {
            sqlx::query(
                "UPDATE billing_payments SET status = 'failed', raw_notify = $2
                 WHERE id = $1 AND status = 'created'",
            )
            .bind(payment_id)
            .bind(json!({ "error": err.to_string() }))
            .execute(&state.db)
            .await?;
            return Err(err);
        }
    };
    sqlx::query_as::<_, PaymentRow>(
        r"
        UPDATE billing_payments
        SET status = 'pending', provider_session_id = $2, checkout_url = $3,
            expected_currency = $4, expected_amount_units = $5, expires_at = $6
        WHERE id = $1 AND status = 'created'
        RETURNING *
        ",
    )
    .bind(payment_id)
    .bind(&session.session_id)
    .bind(&session.checkout_url)
    .bind(&session.currency)
    .bind(session.expected_amount_units)
    .bind(session.expires_at)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::Conflict("statement is no longer payable".to_owned()))
}

/// Loads a payment row by primary key.
async fn load_payment_by_id(state: &AppState, payment_id: Uuid) -> AppResult<PaymentRow> {
    sqlx::query_as::<_, PaymentRow>(
        r"
        SELECT id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
               status, provider_session_id, provider_order_id, checkout_url, provider_trade_no,
               expected_currency, expected_amount_units, raw_notify, created_at, paid_at, expires_at
        FROM billing_payments
        WHERE id = $1
        ",
    )
    .bind(payment_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("payment not found".to_owned()))
}

/// Loads a payment attempt for its owner by merchant order number.
///
/// # Errors
/// Returns `404` when the payment does not exist for the user.
pub async fn get_user_payment(
    state: &AppState,
    user_id: Uuid,
    out_trade_no: &str,
) -> AppResult<PaymentDto> {
    let row = sqlx::query_as::<_, PaymentRow>(
        r"
        SELECT id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
               status, provider_session_id, provider_order_id, checkout_url, provider_trade_no,
               expected_currency, expected_amount_units, raw_notify, created_at, paid_at, expires_at
        FROM billing_payments
        WHERE out_trade_no = $1 AND user_id = $2
        ",
    )
    .bind(out_trade_no)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("payment not found".to_owned()))?;
    Ok(payment_to_dto(&row))
}

/// Lists statements for administrators with optional filters.
///
/// # Errors
/// Returns a database error if the query fails.
pub async fn admin_list_statements(
    state: &AppState,
    month: Option<NaiveDate>,
    status: Option<&str>,
    user_id: Option<Uuid>,
) -> AppResult<Vec<AdminStatementDto>> {
    let rows = sqlx::query_as::<_, AdminStatementRow>(
        r"
        SELECT
            s.id, s.user_id, s.stat_month, s.currency, s.traffic_units, s.fixed_units,
            s.total_units, s.paid_units, s.status, s.due_at, s.issued_at, s.closed_at,
            u.display_name, u.email, u.avatar_url, u.proxy_username,
            EXISTS (
                SELECT 1 FROM billing_payments p
                WHERE p.statement_id = s.id
                  AND p.status IN ('created', 'pending')
                  AND p.expires_at > NOW()
            ) AS pending_payment
        FROM billing_statements s
        JOIN users u ON u.id = s.user_id
        WHERE ($1::date IS NULL OR s.stat_month = $1)
          AND ($2::text IS NULL OR s.status = $2)
          AND ($3::uuid IS NULL OR s.user_id = $3)
        ORDER BY s.stat_month DESC, u.display_name ASC
        LIMIT 500
        ",
    )
    .bind(month)
    .bind(status)
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;

    let current_month = month_for_timestamp(Utc::now(), state.stats_tz);
    Ok(rows
        .into_iter()
        .map(|row| {
            let statement = StatementRow {
                id: row.id,
                user_id: row.user_id,
                stat_month: row.stat_month,
                currency: row.currency,
                traffic_units: row.traffic_units,
                fixed_units: row.fixed_units,
                total_units: row.total_units,
                paid_units: row.paid_units,
                status: row.status,
                due_at: row.due_at,
                issued_at: row.issued_at,
                closed_at: row.closed_at,
            };
            AdminStatementDto {
                statement: statement_to_dto(&statement, current_month, row.pending_payment),
                user_id: row.user_id,
                display_name: row.display_name,
                email: row.email,
                avatar_url: row.avatar_url,
                proxy_username: row.proxy_username,
            }
        })
        .collect())
}

/// Loads a statement detail for administrators.
///
/// # Errors
/// Returns `404` when the statement does not exist.
pub async fn admin_get_statement(
    state: &AppState,
    statement_id: Uuid,
) -> AppResult<StatementDetailDto> {
    load_statement_detail(state, statement_id, None).await
}

/// Close every open attempt together with the bill, including competing checkouts.
async fn expire_attempts(
    tx: &mut Transaction<'_, Postgres>,
    statement_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE billing_payments SET status = 'expired'
         WHERE statement_id = $1 AND status IN ('created', 'pending')",
    )
    .bind(statement_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Called only after the receipt exactly matched the balance of the locked statement.
async fn mark_paid(
    tx: &mut Transaction<'_, Postgres>,
    statement_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "UPDATE billing_statements SET paid_units = total_units, status = 'paid', updated_at = NOW()
         WHERE id = $1",
    )
    .bind(statement_id)
    .execute(&mut **tx)
    .await?;
    expire_attempts(tx, statement_id).await
}

/// Inserts an audit log entry with an optional actor.
pub async fn record_audit(
    state: &AppState,
    actor_user_id: Option<Uuid>,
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

/// Lock the statement before modifying any of its payments.
async fn lock_statement(
    tx: &mut Transaction<'_, Postgres>,
    statement_id: Uuid,
) -> AppResult<StatementRow> {
    Ok(sqlx::query_as::<_, StatementRow>(
        r"
        SELECT id, user_id, stat_month, currency, traffic_units, fixed_units, total_units,
               paid_units, status, due_at, issued_at, closed_at
        FROM billing_statements WHERE id = $1 FOR UPDATE
        ",
    )
    .bind(statement_id)
    .fetch_one(&mut **tx)
    .await?)
}

/// Confirm an existing offline request when available. A checked statement may also
/// be settled directly, but an explicit confirmation must match its original request.
async fn settle_manual(
    state: &AppState,
    admin_id: Uuid,
    statement_id: Uuid,
    requested_id: Option<Uuid>,
    note: Option<&str>,
) -> AppResult<Uuid> {
    let mut tx = state.db.begin().await?;
    let statement = lock_statement(&mut tx, statement_id).await?;
    let amount_units =
        statement.payable_balance(month_for_timestamp(Utc::now(), state.stats_tz))?;
    let receipt = json!({ "note": note, "confirmed_by_admin_id": admin_id });
    let pending = sqlx::query_scalar::<_, Uuid>(
        r"
        UPDATE billing_payments SET status = 'succeeded', paid_at = NOW(), raw_notify = $4
        WHERE id = (
            SELECT id FROM billing_payments
            WHERE statement_id = $1 AND provider = 'manual' AND amount_units = $2
              AND ($3::uuid IS NULL OR id = $3) AND status = 'pending' AND expires_at > NOW()
            ORDER BY created_at DESC LIMIT 1 FOR UPDATE
        ) RETURNING id
        ",
    )
    .bind(statement_id)
    .bind(amount_units)
    .bind(requested_id)
    .bind(&receipt)
    .fetch_optional(&mut *tx)
    .await?;
    let payment_id = if let Some(id) = pending {
        id
    } else {
        if requested_id.is_some() {
            return Err(AppError::Conflict(
                "payment is no longer current".to_owned(),
            ));
        }
        let id = Uuid::new_v4();
        sqlx::query(
            r"
            INSERT INTO billing_payments
                (id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
                 status, paid_at, expires_at, raw_notify)
            VALUES ($1, $2, $3, 'manual', $4, $5, $6, 'succeeded', NOW(), NOW(), $7)
            ",
        )
        .bind(id)
        .bind(statement_id)
        .bind(statement.user_id)
        .bind(format!("MN{}", Uuid::new_v4().simple()))
        .bind(amount_units)
        .bind(statement.currency)
        .bind(receipt)
        .execute(&mut *tx)
        .await?;
        id
    };
    mark_paid(&mut tx, statement_id).await?;
    tx.commit().await?;

    let (action, target, id) = if requested_id.is_some() {
        (
            "billing.payment.manual_confirm",
            "billing_payment",
            payment_id,
        )
    } else {
        (
            "billing.statement.manual_payment",
            "billing_statement",
            statement_id,
        )
    };
    record_audit(
        state,
        Some(admin_id),
        action,
        target,
        Some(&id.to_string()),
        json!({ "statement_id": statement_id, "payment_id": payment_id, "amount_units": amount_units, "note": note }),
    ).await?;
    Ok(payment_id)
}

/// Marks a statement as paid in full with a manual settlement record.
///
/// # Errors
/// Returns an error if the statement is not payable or the receipt cannot be recorded.
pub async fn admin_record_payment(
    state: &AppState,
    admin_id: Uuid,
    statement_id: Uuid,
    note: Option<&str>,
) -> AppResult<StatementDetailDto> {
    settle_manual(state, admin_id, statement_id, None, note).await?;
    load_statement_detail(state, statement_id, None).await
}

/// Confirms a pending manual payment attempt as an administrator.
///
/// # Errors
/// Returns an error if the payment cannot be confirmed.
pub async fn admin_confirm_payment(
    state: &AppState,
    admin_id: Uuid,
    payment_id: Uuid,
) -> AppResult<PaymentDto> {
    let payment = load_payment_by_id(state, payment_id).await?;
    if payment.provider != "manual" {
        return Err(AppError::BadRequest(
            "only manual payments can be confirmed".to_owned(),
        ));
    }
    if payment.status == "succeeded" {
        return Ok(payment_to_dto(&payment));
    }
    settle_manual(
        state,
        admin_id,
        payment.statement_id,
        Some(payment_id),
        None,
    )
    .await?;
    let row = load_payment_by_id(state, payment_id).await?;
    Ok(payment_to_dto(&row))
}

/// Voids a statement that has no recorded payments.
///
/// # Errors
/// Returns `400`/`404` when the statement cannot be voided, or a database error.
pub async fn admin_void_statement(
    state: &AppState,
    admin_id: Uuid,
    statement_id: Uuid,
    note: Option<&str>,
) -> AppResult<StatementDetailDto> {
    let mut tx = state.db.begin().await?;
    let statement = lock_statement(&mut tx, statement_id).await?;
    if !statement.is_issued(month_for_timestamp(Utc::now(), state.stats_tz)) {
        return Err(AppError::Conflict(
            "statement has not been issued".to_owned(),
        ));
    }
    if statement.status == "void" {
        tx.commit().await?;
        return load_statement_detail(state, statement_id, None).await;
    }
    if statement.paid_units > 0 {
        return Err(AppError::BadRequest(
            "cannot void a statement with recorded payments".to_owned(),
        ));
    }
    sqlx::query(
        r"
        UPDATE billing_statements
        SET status = 'void', closed_at = COALESCE(closed_at, NOW()), updated_at = NOW()
        WHERE id = $1
        ",
    )
    .bind(statement_id)
    .execute(&mut *tx)
    .await?;
    expire_attempts(&mut tx, statement_id).await?;
    tx.commit().await?;

    record_audit(
        state,
        Some(admin_id),
        "billing.statement.void",
        "billing_statement",
        Some(&statement_id.to_string()),
        json!({ "note": note }),
    )
    .await?;

    load_statement_detail(state, statement_id, None).await
}

/// Issues or refreshes statements for every eligible user in a month.
///
/// # Errors
/// Returns a database error if querying users or persisting statements fails.
pub async fn issue_statements_for_month(
    state: &AppState,
    stat_month: NaiveDate,
    close: bool,
) -> AppResult<usize> {
    let user_ids: Vec<Uuid> = sqlx::query_scalar(
        r"
        SELECT u.id
        FROM users u
        JOIN user_monthly_traffic t ON t.user_id = u.id AND t.stat_month = $1
        WHERE u.account_type = 'user'
          AND (t.uplink_bytes + t.downlink_bytes) > 0
        ",
    )
    .bind(stat_month)
    .fetch_all(&state.db)
    .await?;

    let mut processed = 0_usize;
    for user_id in user_ids {
        ensure_statement(state, user_id, stat_month).await?;
        processed += 1;
    }
    if close {
        close_estimates(state, stat_month).await?;
    }
    Ok(processed)
}

/// Reprice only estimates created during the billed month. Older versions also
/// left some historical snapshots open, including adjusted or paid statements.
async fn close_estimates(state: &AppState, month: NaiveDate) -> AppResult<()> {
    let (end, _) = month_utc_bounds(next_month(month), state.stats_tz);
    sqlx::query(
        r"
        UPDATE billing_statements s SET closed_at = NOW(), updated_at = NOW()
        WHERE stat_month = $1 AND closed_at IS NULL AND (
            issued_at >= $2 OR paid_units > 0 OR status = 'refunded'
            OR EXISTS (SELECT 1 FROM billing_statement_items i
                       WHERE i.statement_id = s.id AND i.kind = 'adjustment')
        )
        ",
    )
    .bind(month)
    .bind(end)
    .execute(&state.db)
    .await?;
    let rows = sqlx::query_as::<_, StatementRow>(
        r"
        SELECT id, user_id, stat_month, currency, traffic_units, fixed_units, total_units,
               paid_units, status, due_at, issued_at, closed_at
        FROM billing_statements WHERE stat_month = $1 AND closed_at IS NULL
        ",
    )
    .bind(month)
    .fetch_all(&state.db)
    .await?;
    for row in rows {
        refresh_open_statement(state, &row, true).await?;
    }
    Ok(())
}

/// Issues statements for an explicit month from the admin UI.
///
/// # Errors
/// Returns a database error when issuing fails.
pub async fn admin_issue_month(
    state: &AppState,
    admin_id: Uuid,
    stat_month: NaiveDate,
) -> AppResult<usize> {
    let current_month = month_for_timestamp(Utc::now(), state.stats_tz);
    let close = stat_month < current_month;
    let processed = issue_statements_for_month(state, stat_month, close).await?;
    record_audit(
        state,
        Some(admin_id),
        "billing.statement.issue_month",
        "billing_statement",
        Some(&stat_month.to_string()),
        json!({ "month": stat_month, "close": close, "processed": processed }),
    )
    .await?;
    Ok(processed)
}

/// Loads the last closed billing month marker.
async fn load_closed_through(state: &AppState) -> AppResult<Option<NaiveDate>> {
    let value: Option<Value> =
        sqlx::query_scalar("SELECT value FROM panel_settings WHERE key = $1")
            .bind(CLOSED_THROUGH_KEY)
            .fetch_optional(&state.db)
            .await?;
    let Some(value) = value else {
        return Ok(None);
    };
    let raw = value.as_str().unwrap_or_default().to_owned();
    Ok(NaiveDate::parse_from_str(&raw, "%Y-%m-%d").ok())
}

/// Persists the last closed billing month marker.
async fn save_closed_through(state: &AppState, month: NaiveDate) -> AppResult<()> {
    let value = Value::String(month.format("%Y-%m-%d").to_string());
    sqlx::query(
        r"
        INSERT INTO panel_settings (key, value, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
        ",
    )
    .bind(CLOSED_THROUGH_KEY)
    .bind(value)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Background tick: closes finished months and expires stale payment attempts.
///
/// # Errors
/// Returns an error if the billing close or cleanup queries fail.
pub async fn run_billing_tick(state: &AppState) -> AppResult<()> {
    let current_month = month_for_timestamp(Utc::now(), state.stats_tz);
    let prev_month = previous_month(current_month);
    let marker = load_closed_through(state).await?;

    let start_month = if let Some(marker) = marker {
        next_month(marker)
    } else {
        let earliest: Option<NaiveDate> =
            sqlx::query_scalar("SELECT MIN(stat_month) FROM user_monthly_traffic")
                .fetch_optional(&state.db)
                .await?
                .flatten();
        earliest.unwrap_or(prev_month)
    };

    // Catch up snapshots backfilled after the close marker advanced.
    let open_months = sqlx::query_scalar::<_, NaiveDate>(
        "SELECT DISTINCT stat_month FROM billing_statements WHERE closed_at IS NULL AND stat_month < $1",
    )
    .bind(start_month.min(current_month))
    .fetch_all(&state.db)
    .await?;
    for month in open_months {
        close_estimates(state, month).await?;
    }

    let mut cursor = start_month;
    while cursor <= prev_month {
        let processed = issue_statements_for_month(state, cursor, true).await?;
        tracing::info!(month = %cursor, processed, "billing statements closed");
        cursor = next_month(cursor);
    }
    if marker.is_none_or(|m| m < prev_month) {
        save_closed_through(state, prev_month).await?;
    }

    let expired = sqlx::query(
        r"
        UPDATE billing_payments
        SET status = 'expired'
        WHERE status IN ('created', 'pending') AND expires_at < NOW()
        ",
    )
    .execute(&state.db)
    .await?;
    if expired.rows_affected() > 0 {
        tracing::info!(
            count = expired.rows_affected(),
            "expired stale billing payments"
        );
    }
    Ok(())
}

/// Returns whether a payment in `status` may transition to `succeeded`.
///
/// Already-settled and refunded payments are idempotent no-ops so repeated webhook
/// deliveries cannot double-credit a statement.
#[must_use]
fn settled_payment_transition_allowed(status: &str) -> bool {
    matches!(status, "created" | "pending" | "failed" | "expired")
}

/// Settles an external payment only if it covers exactly the locked balance.
async fn settle_payment(
    state: &AppState,
    payment: &PaymentRow,
    provider_order_id: &str,
    raw_notify: &Value,
) -> AppResult<bool> {
    let mut tx = state.db.begin().await?;
    let statement = lock_statement(&mut tx, payment.statement_id).await?;
    let statement_id = statement.id;
    let (status, units) = sqlx::query_as::<_, (String, i64)>(
        "SELECT status, amount_units FROM billing_payments WHERE id = $1 FOR UPDATE",
    )
    .bind(payment.id)
    .fetch_one(&mut *tx)
    .await?;
    if !settled_payment_transition_allowed(&status) {
        tx.commit().await?;
        return Ok(false);
    }
    let due = statement.amount_due(month_for_timestamp(Utc::now(), state.stats_tz));
    if units <= 0 || units != due {
        tx.rollback().await?;
        record_audit(
            state,
            None,
            "billing.webhook.rejected",
            "billing_payment",
            Some(&payment.id.to_string()),
            json!({ "reason": "statement_balance_mismatch", "due_units": due, "payment_units": units,
                    "order_id": provider_order_id }),
        ).await?;
        return Ok(false);
    }
    sqlx::query(
        "UPDATE billing_payments SET status = 'succeeded', provider_order_id = $2,
         paid_at = NOW(), raw_notify = $3 WHERE id = $1",
    )
    .bind(payment.id)
    .bind(provider_order_id)
    .bind(raw_notify)
    .execute(&mut *tx)
    .await?;
    mark_paid(&mut tx, statement_id).await?;
    tx.commit().await?;
    Ok(true)
}

/// Handles a verified `FastSpring` webhook request.
///
/// # Errors
/// Returns `401` for invalid signatures, `400` for malformed payloads, or a database error.
pub async fn handle_fastspring_webhook(
    state: &AppState,
    raw_body: &[u8],
    signature: &str,
) -> AppResult<usize> {
    let cfg = settings::load(state).await?;
    let secret = cfg
        .fastspring
        .webhook_secret(&state.master_key)?
        .ok_or_else(|| {
            AppError::BadRequest("FastSpring webhook secret is not configured".to_owned())
        })?;
    fastspring::verify_signature(&secret, raw_body, signature)?;

    let payload: fastspring::WebhookPayload = serde_json::from_slice(raw_body).map_err(|err| {
        AppError::BadRequest(format!("invalid FastSpring webhook payload: {err}"))
    })?;

    let mut processed = 0_usize;
    for event in payload.events {
        if process_webhook_event(state, &cfg, &event).await? {
            processed += 1;
        }
    }
    Ok(processed)
}

/// Records and dispatches a single webhook event with deduplication by event id.
async fn process_webhook_event(
    state: &AppState,
    cfg: &BillingPaymentSettings,
    event: &WebhookEvent,
) -> AppResult<bool> {
    let event_row_id = Uuid::new_v4();
    let inserted: Option<Uuid> = sqlx::query_scalar(
        r"
        INSERT INTO billing_webhook_events (id, provider, event_id, event_type, payload)
        VALUES ($1, 'fastspring', $2, $3, $4)
        ON CONFLICT (provider, event_id) DO UPDATE
            SET payload = EXCLUDED.payload, received_at = NOW()
            WHERE billing_webhook_events.processed_at IS NULL
        RETURNING id
        ",
    )
    .bind(event_row_id)
    .bind(&event.id)
    .bind(&event.event_type)
    .bind(serde_json::to_value(event).unwrap_or(Value::Null))
    .fetch_optional(&state.db)
    .await?;
    let Some(event_row_id) = inserted else {
        return Ok(false);
    };

    let result = dispatch_webhook_event(state, cfg, event).await;
    match &result {
        Ok(()) => {
            sqlx::query(
                "UPDATE billing_webhook_events SET processed_at = NOW(), error = NULL WHERE id = $1",
            )
            .bind(event_row_id)
            .execute(&state.db)
            .await?;
        }
        Err(err) => {
            sqlx::query("UPDATE billing_webhook_events SET error = $2 WHERE id = $1")
                .bind(event_row_id)
                .bind(err.to_string())
                .execute(&state.db)
                .await?;
        }
    }
    result.map(|()| true)
}

/// Dispatches a single `FastSpring` event to its handler.
async fn dispatch_webhook_event(
    state: &AppState,
    cfg: &BillingPaymentSettings,
    event: &WebhookEvent,
) -> AppResult<()> {
    // Sandbox events are retained for the administrator's test receipt only.
    if !event.live || event.data.get("live").and_then(Value::as_bool) == Some(false) {
        return Ok(());
    }
    match event.event_type.as_str() {
        "order.completed" => handle_order_completed(state, cfg, event).await,
        "order.failed" | "order.canceled" => handle_order_failed(state, cfg, event).await,
        "return.created" => handle_return_created(state, cfg, event).await,
        other => {
            tracing::debug!(event_type = other, "ignoring FastSpring webhook event");
            Ok(())
        }
    }
}

/// Finds a `FastSpring` payment row by merchant order number.
async fn find_fastspring_payment_by_trade_no(
    state: &AppState,
    out_trade_no: &str,
) -> AppResult<Option<PaymentRow>> {
    let row = sqlx::query_as::<_, PaymentRow>(
        r"
        SELECT id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
               status, provider_session_id, provider_order_id, checkout_url, provider_trade_no,
               expected_currency, expected_amount_units, raw_notify, created_at, paid_at, expires_at
        FROM billing_payments
        WHERE out_trade_no = $1 AND provider = 'fastspring'
        ",
    )
    .bind(out_trade_no)
    .fetch_optional(&state.db)
    .await?;
    Ok(row)
}

/// Handles a completed `FastSpring` order webhook.
async fn handle_order_completed(
    state: &AppState,
    cfg: &BillingPaymentSettings,
    event: &WebhookEvent,
) -> AppResult<()> {
    let Some(out_trade_no) = fastspring::extract_out_trade_no(event) else {
        return Ok(());
    };
    let Some(payment) = find_fastspring_payment_by_trade_no(state, &out_trade_no).await? else {
        tracing::warn!(%out_trade_no, "FastSpring order completed for unknown payment");
        return Ok(());
    };
    if payment.status == "succeeded" {
        return Ok(());
    }

    if !event.live || !cfg.fastspring.live {
        record_audit(
            state,
            None,
            "billing.webhook.rejected",
            "billing_payment",
            Some(&payment.id.to_string()),
            json!({ "reason": "live_mode_mismatch", "event_live": event.live }),
        )
        .await?;
        return Ok(());
    }

    let expected = fastspring::checkout_units(payment.amount_units);
    if payment
        .expected_amount_units
        .is_some_and(|amount| amount != expected)
        || payment
            .expected_currency
            .as_deref()
            .is_some_and(|currency| !currency.eq_ignore_ascii_case(BILLING_CURRENCY))
        || fastspring::validate_order_amount(event, BILLING_CURRENCY, expected).is_err()
    {
        record_audit(
            state,
            None,
            "billing.webhook.rejected",
            "billing_payment",
            Some(&payment.id.to_string()),
            json!({ "reason": "order_amount_or_currency_mismatch", "out_trade_no": out_trade_no }),
        )
        .await?;
        tracing::warn!(%out_trade_no, "FastSpring order validation failed");
        return Ok(());
    }

    let product_matches = event
        .data
        .get("items")
        .and_then(Value::as_array)
        .is_some_and(|items| {
            matches!(items.as_slice(), [item] if item["product"] == cfg.fastspring.product_path
            && item["quantity"].as_u64().unwrap_or(1) == 1)
        });
    if !product_matches {
        record_audit(
            state,
            None,
            "billing.webhook.rejected",
            "billing_payment",
            Some(&payment.id.to_string()),
            json!({ "reason": "product_mismatch", "out_trade_no": out_trade_no }),
        )
        .await?;
        return Ok(());
    }

    let Some(order_id) = fastspring::extract_order_id(event) else {
        return Ok(());
    };

    if !settle_payment(state, &payment, &order_id, &event.data).await? {
        return Ok(());
    }
    record_audit(
        state,
        None,
        "billing.payment.fastspring.completed",
        "billing_payment",
        Some(&payment.id.to_string()),
        json!({
            "out_trade_no": out_trade_no,
            "order_id": order_id,
            "amount_units": payment.amount_units,
            "statement_id": payment.statement_id,
        }),
    )
    .await?;
    Ok(())
}

/// Handles a failed or canceled `FastSpring` order webhook.
async fn handle_order_failed(
    state: &AppState,
    cfg: &BillingPaymentSettings,
    event: &WebhookEvent,
) -> AppResult<()> {
    let Some(out_trade_no) = fastspring::extract_out_trade_no(event) else {
        return Ok(());
    };
    if event.live != cfg.fastspring.live {
        return Ok(());
    }
    let Some(payment) = find_fastspring_payment_by_trade_no(state, &out_trade_no).await? else {
        return Ok(());
    };
    if !matches!(payment.status.as_str(), "created" | "pending") {
        return Ok(());
    }
    sqlx::query("UPDATE billing_payments SET status = 'failed', raw_notify = $2 WHERE id = $1 AND status IN ('created', 'pending')")
        .bind(payment.id)
        .bind(event.data.clone())
        .execute(&state.db)
        .await?;
    Ok(())
}

/// Resolve a refund by its original provider order, or by our merchant tag if no ID was supplied.
async fn find_original_payment(
    state: &AppState,
    event: &WebhookEvent,
) -> AppResult<Option<PaymentRow>> {
    let order_id = fastspring::extract_return_order_id(event);
    let tag = event
        .data
        .pointer("/original/tags/ag_out_trade_no")
        .and_then(Value::as_str);
    Ok(sqlx::query_as::<_, PaymentRow>(
        "SELECT * FROM billing_payments WHERE provider = 'fastspring' AND status = 'succeeded'
         AND (provider_order_id = $1 OR ($1::text IS NULL AND out_trade_no = $2))",
    )
    .bind(order_id)
    .bind(tag)
    .fetch_optional(&state.db)
    .await?)
}

/// Handles a `return.created` refund webhook.
async fn handle_return_created(
    state: &AppState,
    cfg: &BillingPaymentSettings,
    event: &WebhookEvent,
) -> AppResult<()> {
    if !event.live || !cfg.fastspring.live {
        return Ok(());
    }
    let Some(payment) = find_original_payment(state, event).await? else {
        return Ok(());
    };
    let total_return = event
        .data
        .get("totalReturn")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let total_return_units = to_units(total_return);
    let original_total_units = event
        .data
        .get("original")
        .and_then(|original| original.get("total"))
        .and_then(Value::as_f64)
        .map_or_else(
            || fastspring::checkout_units(payment.amount_units),
            to_units,
        );
    let full_refund = total_return_units >= original_total_units && original_total_units > 0;

    let mut tx = state.db.begin().await?;
    if full_refund {
        lock_statement(&mut tx, payment.statement_id).await?;
        let changed = sqlx::query(
            "UPDATE billing_payments SET status = 'refunded', raw_notify = $2
             WHERE id = $1 AND status = 'succeeded'",
        )
        .bind(payment.id)
        .bind(&event.data)
        .execute(&mut *tx)
        .await?;
        if changed.rows_affected() == 0 {
            return Ok(());
        }
        // Legacy bills may have more than one receipt. Reverse only this receipt.
        sqlx::query(
            "UPDATE billing_statements SET status = 'refunded',
             paid_units = GREATEST(0, paid_units - $2), updated_at = NOW() WHERE id = $1",
        )
        .bind(payment.statement_id)
        .bind(payment.amount_units)
        .execute(&mut *tx)
        .await?;
        expire_attempts(&mut tx, payment.statement_id).await?;
    } else {
        sqlx::query(
            "UPDATE billing_payments SET raw_notify = $2 WHERE id = $1 AND status = 'succeeded'",
        )
        .bind(payment.id)
        .bind(event.data.clone())
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;

    record_audit(
        state,
        None,
        if full_refund {
            "billing.payment.fastspring.refunded"
        } else {
            "billing.payment.fastspring.partial_refund"
        },
        "billing_payment",
        Some(&payment.id.to_string()),
        json!({
            "out_trade_no": payment.out_trade_no,
            "total_return": total_return,
            "statement_id": payment.statement_id,
        }),
    )
    .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Creates a user registered last month in an isolated migrated database.
    async fn test_account(db: sqlx::PgPool) -> anyhow::Result<(AppState, Uuid, NaiveDate)> {
        let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
        let config = toml::from_str("[database]\nurl = ''\n[security]\nmaster_key_hex = ''")?;
        let state = AppState::new(
            db,
            config,
            [0; 32],
            chrono_tz::Asia::Shanghai,
            reqwest::Client::new(),
        );
        let user = Uuid::new_v4();
        let month = month_for_timestamp(Utc::now(), state.stats_tz);
        let past = previous_month(month);
        let (start, _) = month_utc_bounds(past, state.stats_tz);
        sqlx::query(
            "INSERT INTO users (id, oidc_subject, display_name, proxy_username, proxy_uuid,
             proxy_password, sub_token, created_at) VALUES ($1, 'test', 'test', 'test', $1, 'test', 'test', $2)",
        ).bind(user).bind(start).execute(&state.db).await?;
        Ok((state, user, past))
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a PostgreSQL DATABASE_URL with permission to create test databases"]
    async fn legacy_receipts_and_refunds(db: sqlx::PgPool) -> anyhow::Result<()> {
        let (state, user, past) = test_account(db).await?;
        let bill = ensure_statement(&state, user, past).await?;
        sqlx::query(
            "UPDATE billing_statements SET status = 'pending', total_units = 123456,
                     paid_units = 23456, closed_at = NULL WHERE id = $1",
        )
        .bind(bill.id)
        .execute(&state.db)
        .await?;
        sqlx::query("INSERT INTO billing_payments (id, statement_id, user_id, provider, out_trade_no,
                     amount_units, status, expires_at) VALUES
                     (gen_random_uuid(), $1, $2, 'manual', 'old', 23456, 'succeeded', NOW()),
                     (gen_random_uuid(), $1, $2, 'fastspring', 'order', 100000, 'pending', NOW()+INTERVAL '1 day')")
            .bind(bill.id).bind(user).execute(&state.db).await?;
        run_billing_tick(&state).await?;
        let detail = get_user_statement(&state, user, bill.id).await?;
        assert_eq!(to_units(detail.statement.amount_due), 100_000);
        assert!(
            admin_void_statement(&state, user, bill.id, None)
                .await
                .is_err()
        );
        let manual = create_checkout(&state, user, bill.id, "manual").await?;
        assert_eq!(to_units(manual.payment.amount), 100_000);
        let mut config = BillingPaymentSettings::default();
        config.fastspring.product_path = "bill".to_owned();
        let mut order = WebhookEvent {
            id: "test".to_owned(),
            event_type: "order.completed".to_owned(),
            live: false,
            data: json!({"id": "fs-1", "tags": {"ag_out_trade_no": "order"}, "items": [{"product": "bill"}],
                         "currency": "CNY", "subtotal": 10.0, "total": 10.0}),
        };
        handle_order_completed(&state, &config, &order).await?;
        assert_eq!(
            load_statement_by_id(&state, bill.id).await?.paid_units,
            23_456
        );
        order.live = true;
        config.fastspring.live = true;
        order.data["subtotal"] = json!(5.0);
        order.data["total"] = json!(5.0);
        handle_order_completed(&state, &config, &order).await?;
        assert_eq!(
            load_statement_by_id(&state, bill.id).await?.paid_units,
            23_456
        );
        order.data["subtotal"] = json!(10.0);
        order.data["total"] = json!(10.0);
        order.id = "completed".to_owned();
        assert!(process_webhook_event(&state, &config, &order).await?);
        assert!(!process_webhook_event(&state, &config, &order).await?);
        let paid = load_statement_by_id(&state, bill.id).await?;
        assert_eq!(paid.status, "paid");
        assert_eq!(paid.paid_units, 123_456);
        assert!(
            admin_confirm_payment(&state, user, manual.payment.id)
                .await
                .is_err()
        );
        let refund = WebhookEvent {
            id: "refund".to_owned(),
            event_type: "return.created".to_owned(),
            live: true,
            data: json!({"original": {"id": "fs-1", "total": 10.0}, "totalReturn": 10.0}),
        };
        handle_return_created(&state, &config, &refund).await?;
        handle_return_created(&state, &config, &refund).await?;
        let refunded = load_statement_by_id(&state, bill.id).await?;
        assert_eq!(refunded.paid_units, 23_456);
        assert_eq!(refunded.status, "refunded");
        assert!(
            admin_confirm_payment(&state, user, manual.payment.id)
                .await
                .is_err()
        );
        let settled = admin_record_payment(&state, user, bill.id, None).await?;
        assert_eq!(settled.statement.status, "paid");
        assert_eq!(to_units(settled.statement.amount_due), 0);
        assert_eq!(
            settled
                .payments
                .iter()
                .filter(|p| p.status == "succeeded")
                .map(|p| to_units(p.amount))
                .sum::<i64>(),
            123_456
        );
        Ok(())
    }

    #[sqlx::test(migrations = "./migrations")]
    #[ignore = "requires a PostgreSQL DATABASE_URL with permission to create test databases"]
    async fn rollover_and_manual_settlement(db: sqlx::PgPool) -> anyhow::Result<()> {
        let (state, user, past) = test_account(db).await?;
        let month = next_month(past);
        let (start, _) = month_utc_bounds(past, state.stats_tz);
        let node = Uuid::new_v4();
        sqlx::query(
            "INSERT INTO nodes (id, name, host, hmac_secret_enc, tls_profile, price_per_gb)
             VALUES ($1, 'test', 'localhost', '', '{}', 2.0)",
        )
        .bind(node)
        .execute(&state.db)
        .await?;
        sqlx::query("INSERT INTO user_node_grants (user_id, node_id) VALUES ($1, $2)")
            .bind(user)
            .bind(node)
            .execute(&state.db)
            .await?;
        for period in [past, month] {
            sqlx::query("INSERT INTO user_monthly_traffic (stat_month, user_id, uplink_bytes) VALUES ($1, $2, 1000000000)")
                .bind(period).bind(user).execute(&state.db).await?;
            sqlx::query("INSERT INTO user_node_monthly_traffic (stat_month, user_id, node_id, uplink_bytes) VALUES ($1, $2, $3, 1000000000)")
                .bind(period).bind(user).bind(node).execute(&state.db).await?;
        }
        let live = ensure_statement(&state, user, month).await?;
        assert!(
            create_checkout(&state, user, live.id, "manual")
                .await
                .is_err()
        );
        assert!(
            create_checkout(&state, user, live.id, "fastspring")
                .await
                .is_err()
        );
        assert!(
            admin_record_payment(&state, user, live.id, None)
                .await
                .is_err()
        );
        assert!(
            admin_void_statement(&state, user, live.id, None)
                .await
                .is_err()
        );
        let bill = ensure_statement(&state, user, past).await?;
        assert!(bill.closed_at.is_some());
        // Simulate a stale preview from the previous month and a close marker already advanced.
        sqlx::query("UPDATE billing_statements SET issued_at = $2, closed_at = NULL, total_units = 1 WHERE id = $1")
            .bind(bill.id).bind(start).execute(&state.db).await?;
        save_closed_through(&state, past).await?;
        run_billing_tick(&state).await?;
        let list = list_user_statements(&state, user).await?;
        assert_eq!(to_units(list.outstanding_total), 20_000);
        let (manual, repeated) = tokio::try_join!(
            create_checkout(&state, user, bill.id, "manual"),
            create_checkout(&state, user, bill.id, "manual"),
        )?;
        assert_eq!(manual.payment.id, repeated.payment.id);
        assert_eq!(to_units(manual.payment.amount), 20_000);
        let (first, second) = tokio::join!(
            admin_record_payment(&state, user, bill.id, None),
            admin_record_payment(&state, user, bill.id, None),
        );
        assert_ne!(first.is_ok(), second.is_ok());
        let paid = get_user_statement(&state, user, bill.id).await?;
        assert_eq!(paid.statement.status, "paid");
        assert_eq!(
            paid.payments
                .iter()
                .filter(|p| p.status == "succeeded")
                .count(),
            1
        );
        assert_eq!(paid.payments.len(), 1);
        assert_eq!(paid.payments[0].id, manual.payment.id);
        assert_eq!(
            admin_confirm_payment(&state, user, manual.payment.id)
                .await?
                .status,
            "succeeded"
        );
        assert_eq!(
            to_units(list_user_statements(&state, user).await?.outstanding_total),
            0
        );
        Ok(())
    }

    #[test]
    fn due_date_is_the_fifteenth_of_next_month_local_time() {
        let Some(jan) = NaiveDate::from_ymd_opt(2027, 1, 1) else {
            return;
        };
        let due = due_at_for(jan, chrono_tz::Asia::Shanghai);
        assert_eq!(due.to_rfc3339(), "2027-02-14T16:00:00+00:00");
    }

    #[test]
    fn repeated_webhook_settlement_is_idempotent() {
        assert!(settled_payment_transition_allowed("created"));
        assert!(settled_payment_transition_allowed("pending"));
        assert!(!settled_payment_transition_allowed("succeeded"));
        assert!(!settled_payment_transition_allowed("refunded"));
    }

    #[test]
    fn only_issued_past_statements_have_a_payable_balance() {
        let Some(month) = NaiveDate::from_ymd_opt(2027, 1, 1) else {
            return;
        };
        let row = StatementRow {
            id: Uuid::nil(),
            user_id: Uuid::nil(),
            stat_month: month,
            currency: "CNY".to_owned(),
            traffic_units: 10_000,
            fixed_units: 5_000,
            total_units: 15_000,
            paid_units: 0,
            status: "pending".to_owned(),
            due_at: Utc::now() - Duration::days(1),
            issued_at: Utc::now(),
            closed_at: None,
        };
        let dto = statement_to_dto(&row, month, true);
        assert!(dto.is_live);
        assert!(!dto.overdue && !dto.pending_payment);
        assert!((dto.total_cost - 1.5).abs() < 1e-9);
        let next = next_month(month);
        assert!(row.payable_balance(month).is_err());
        assert!(row.payable_balance(next).is_err());
        let mut row = StatementRow {
            closed_at: Some(Utc::now()),
            ..row
        };
        assert!(row.payable_balance(month).is_err());
        assert_eq!(row.payable_balance(next).ok(), Some(15_000));
        assert!(statement_to_dto(&row, next, true).overdue);
        // Existing receipts remain credited when settling bills from older releases.
        row.paid_units = 4_999;
        assert_eq!(row.payable_balance(next).ok(), Some(10_001));
        row.status = "void".to_owned();
        assert!(row.payable_balance(next).is_err());
        row.status = "paid".to_owned();
        row.paid_units = row.total_units;
        assert!(row.payable_balance(next).is_err());
    }
}
