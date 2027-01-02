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

/// Default `FastSpring` session expiry window when the API omits it.
const FASTSPRING_FALLBACK_TTL_HOURS: i64 = 24;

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
    /// Statement status (`pending`, `partial`, `paid`, `void`, `refunded`).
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

/// Converts a stored statement row into its API DTO.
fn statement_to_dto(
    row: &StatementRow,
    current_month: NaiveDate,
    pending_payment: bool,
) -> StatementDto {
    let unpaid = matches!(row.status.as_str(), "pending" | "partial");
    StatementDto {
        id: row.id,
        stat_month: row.stat_month,
        currency: row.currency.clone(),
        traffic_cost: from_units(row.traffic_units),
        fixed_fee: from_units(row.fixed_units),
        total_cost: from_units(row.total_units),
        paid_cost: from_units(row.paid_units),
        status: row.status.clone(),
        due_at: row.due_at,
        issued_at: row.issued_at,
        closed_at: row.closed_at,
        is_live: row.stat_month == current_month,
        overdue: unpaid && row.due_at < Utc::now(),
        pending_payment,
    }
}

/// Converts a stored payment row into its API DTO.
fn payment_to_dto(row: &PaymentRow) -> PaymentDto {
    PaymentDto {
        id: row.id,
        out_trade_no: row.out_trade_no.clone(),
        provider: row.provider.clone(),
        amount: from_units(row.amount_units),
        currency: row.currency.clone(),
        status: row.status.clone(),
        checkout_url: row.checkout_url.clone(),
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
    let closed_at = if stat_month < current_month && breakdown.total_units == 0 {
        Some(now)
    } else {
        None
    };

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

/// Refreshes an open, unpaid statement from current usage and pricing.
async fn refresh_open_statement(state: &AppState, row: &StatementRow) -> AppResult<StatementRow> {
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
                status = $5, updated_at = NOW()
            WHERE id = $1
            ",
        )
        .bind(row.id)
        .bind(breakdown.traffic_units)
        .bind(breakdown.fixed_units)
        .bind(breakdown.total_units)
        .bind(status)
        .execute(&mut *tx)
        .await?;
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
                let refreshed = refresh_open_statement(state, &row).await?;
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
            if matches!(row.status.as_str(), "pending" | "partial") {
                outstanding_units = outstanding_units
                    .saturating_add(row.total_units.saturating_sub(row.paid_units));
            }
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
        refresh_open_statement(state, &row).await?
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
    let detail_row = sqlx::query_as::<_, StatementRow>(
        r"
        SELECT id, user_id, stat_month, currency, traffic_units, fixed_units, total_units,
               paid_units, status, due_at, issued_at, closed_at
        FROM billing_statements
        WHERE id = $1 AND user_id = $2
        ",
    )
    .bind(statement_id)
    .bind(user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::NotFound("statement not found".to_owned()))?;

    if detail_row.status == "void" {
        return Err(AppError::BadRequest(
            "statement is void and cannot be paid".to_owned(),
        ));
    }
    if detail_row.total_units > 0 && detail_row.paid_units >= detail_row.total_units {
        return Err(AppError::Conflict("statement is already paid".to_owned()));
    }
    if detail_row.total_units <= 0 {
        return Err(AppError::BadRequest(
            "statement has no amount due".to_owned(),
        ));
    }
    let outstanding_units = detail_row.total_units.saturating_sub(detail_row.paid_units);
    let cfg = settings::load(state).await?;

    match provider {
        "manual" => {
            if !cfg.manual_enabled {
                return Err(AppError::BadRequest(
                    "manual payment is disabled".to_owned(),
                ));
            }
            create_manual_checkout(state, &detail_row, &cfg, outstanding_units).await
        }
        "fastspring" => {
            if !cfg.fastspring.is_available() {
                return Err(AppError::BadRequest(
                    "FastSpring checkout is not configured".to_owned(),
                ));
            }
            create_fastspring_checkout(state, user_id, &detail_row, &cfg, outstanding_units).await
        }
        other => Err(AppError::BadRequest(format!(
            "unsupported payment provider: {other}"
        ))),
    }
}

/// Creates or reuses a pending manual payment attempt.
async fn create_manual_checkout(
    state: &AppState,
    statement: &StatementRow,
    cfg: &BillingPaymentSettings,
    outstanding_units: i64,
) -> AppResult<CheckoutDto> {
    let existing = sqlx::query_as::<_, PaymentRow>(
        r"
        SELECT id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
               status, provider_session_id, provider_order_id, checkout_url, provider_trade_no,
               expected_currency, expected_amount_units, raw_notify, created_at, paid_at, expires_at
        FROM billing_payments
        WHERE statement_id = $1 AND provider = 'manual'
          AND status = 'pending' AND expires_at > NOW()
        ORDER BY created_at DESC
        LIMIT 1
        ",
    )
    .bind(statement.id)
    .fetch_optional(&state.db)
    .await?;

    let row = if let Some(row) = existing {
        if row.amount_units == outstanding_units {
            row
        } else {
            sqlx::query("UPDATE billing_payments SET amount_units = $2 WHERE id = $1")
                .bind(row.id)
                .bind(outstanding_units)
                .execute(&state.db)
                .await?;
            load_payment_by_id(state, row.id).await?
        }
    } else {
        let id = Uuid::new_v4();
        let out_trade_no = format!("MN{}", Uuid::new_v4().simple());
        let expires_at = Utc::now() + Duration::days(MANUAL_PAYMENT_TTL_DAYS);
        sqlx::query(
            r"
            INSERT INTO billing_payments
                (id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
                 status, expires_at)
            VALUES ($1, $2, $3, 'manual', $4, $5, $6, 'pending', $7)
            ",
        )
        .bind(id)
        .bind(statement.id)
        .bind(statement.user_id)
        .bind(&out_trade_no)
        .bind(outstanding_units)
        .bind(BILLING_CURRENCY)
        .bind(expires_at)
        .execute(&state.db)
        .await?;
        load_payment_by_id(state, id).await?
    };

    Ok(CheckoutDto {
        payment: payment_to_dto(&row),
        mode: "manual".to_owned(),
        checkout_url: None,
        instructions: Some(cfg.manual_instructions.clone()),
    })
}

/// Creates a `FastSpring` hosted checkout session and records the payment attempt.
async fn create_fastspring_checkout(
    state: &AppState,
    user_id: Uuid,
    statement: &StatementRow,
    cfg: &BillingPaymentSettings,
    outstanding_units: i64,
) -> AppResult<CheckoutDto> {
    let user_info: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT display_name, email FROM users WHERE id = $1")
            .bind(user_id)
            .fetch_optional(&state.db)
            .await?;
    let (display_name, email) = user_info.unwrap_or_else(|| (String::new(), None));

    let payment_id = Uuid::new_v4();
    let out_trade_no = format!("AG{}", Uuid::new_v4().simple());
    let placeholder_expiry = Utc::now() + Duration::hours(1);
    sqlx::query(
        r"
        INSERT INTO billing_payments
            (id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
             status, expires_at)
        VALUES ($1, $2, $3, 'fastspring', $4, $5, $6, 'created', $7)
        ",
    )
    .bind(payment_id)
    .bind(statement.id)
    .bind(user_id)
    .bind(&out_trade_no)
    .bind(outstanding_units)
    .bind(BILLING_CURRENCY)
    .bind(placeholder_expiry)
    .execute(&state.db)
    .await?;

    let request = fastspring::CreateSessionRequest {
        out_trade_no: out_trade_no.clone(),
        statement_id: statement.id.to_string(),
        user_id: user_id.to_string(),
        display_name: format!("{} {}", statement.currency, from_units(outstanding_units)),
        amount_units: outstanding_units,
        email,
        display_name_user: display_name,
    };

    match fastspring::create_checkout_session(state, &cfg.fastspring, &request).await {
        Ok(session) => {
            let expires_at = if session.expires_at > Utc::now() {
                session.expires_at
            } else {
                Utc::now() + Duration::hours(FASTSPRING_FALLBACK_TTL_HOURS)
            };
            sqlx::query(
                r"
                UPDATE billing_payments
                SET status = 'pending',
                    provider_session_id = $2,
                    checkout_url = $3,
                    expected_currency = $4,
                    expected_amount_units = $5,
                    currency = $4,
                    expires_at = $6
                WHERE id = $1
                ",
            )
            .bind(payment_id)
            .bind(&session.session_id)
            .bind(&session.checkout_url)
            .bind(&session.currency)
            .bind(session.expected_amount_units)
            .bind(expires_at)
            .execute(&state.db)
            .await?;

            let row = load_payment_by_id(state, payment_id).await?;
            Ok(CheckoutDto {
                payment: payment_to_dto(&row),
                mode: "redirect".to_owned(),
                checkout_url: Some(session.checkout_url),
                instructions: None,
            })
        }
        Err(err) => {
            sqlx::query(
                r"
                UPDATE billing_payments
                SET status = 'failed', raw_notify = $2
                WHERE id = $1
                ",
            )
            .bind(payment_id)
            .bind(json!({ "error": err.to_string() }))
            .execute(&state.db)
            .await?;
            Err(err)
        }
    }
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

/// Recomputes a statement's paid total and status from its payment rows.
async fn recompute_statement_status(
    tx: &mut Transaction<'_, Postgres>,
    statement_id: Uuid,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r"
        UPDATE billing_statements s
        SET paid_units = LEAST(agg.paid_units, s.total_units),
            status = CASE
                WHEN s.status = 'void' THEN 'void'
                WHEN s.total_units > 0 AND agg.paid_units >= s.total_units THEN 'paid'
                WHEN agg.refunded_count > 0 THEN 'refunded'
                WHEN agg.paid_units > 0 THEN 'partial'
                WHEN s.total_units = 0 THEN 'void'
                ELSE 'pending'
            END,
            updated_at = NOW()
        FROM (
            SELECT
                COALESCE(SUM(amount_units) FILTER (WHERE status = 'succeeded'), 0)::bigint AS paid_units,
                COUNT(*) FILTER (WHERE status = 'refunded')::bigint AS refunded_count
            FROM billing_payments
            WHERE statement_id = $1
        ) agg
        WHERE s.id = $1
        ",
    )
    .bind(statement_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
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

/// Records an offline/manual payment for a statement as an administrator.
///
/// # Errors
/// Returns `400`/`404`/`409` for invalid state, or a database error.
pub async fn admin_record_payment(
    state: &AppState,
    admin_id: Uuid,
    statement_id: Uuid,
    amount: Option<f64>,
    note: Option<&str>,
) -> AppResult<StatementDetailDto> {
    let mut tx = state.db.begin().await?;
    let locked: Option<(i64, i64, String)> = sqlx::query_as(
        "SELECT total_units, paid_units, status FROM billing_statements WHERE id = $1 FOR UPDATE",
    )
    .bind(statement_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (total_units, paid_units, status) =
        locked.ok_or_else(|| AppError::NotFound("statement not found".to_owned()))?;

    if status == "void" {
        return Err(AppError::BadRequest(
            "cannot record payment on a voided statement".to_owned(),
        ));
    }
    let outstanding = total_units.saturating_sub(paid_units);
    if outstanding <= 0 {
        return Err(AppError::Conflict("statement is already paid".to_owned()));
    }
    let amount_units = match amount {
        Some(value) => to_units(value),
        None => outstanding,
    };
    if amount_units <= 0 || amount_units > outstanding {
        return Err(AppError::BadRequest(
            "payment amount must be greater than zero and not exceed the outstanding balance"
                .to_owned(),
        ));
    }

    let payment_id = Uuid::new_v4();
    let out_trade_no = format!("MN{}", Uuid::new_v4().simple());
    sqlx::query(
        r"
        INSERT INTO billing_payments
            (id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
             status, paid_at, expires_at, raw_notify)
        SELECT $1, s.id, s.user_id, 'manual', $2, $3, s.currency, 'succeeded', NOW(), NOW(), $4
        FROM billing_statements s WHERE s.id = $5
        ",
    )
    .bind(payment_id)
    .bind(&out_trade_no)
    .bind(amount_units)
    .bind(json!({ "note": note, "recorded_by_admin_id": admin_id }))
    .bind(statement_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        r"
        UPDATE billing_payments
        SET status = 'expired'
        WHERE statement_id = $1 AND status IN ('created', 'pending')
        ",
    )
    .bind(statement_id)
    .execute(&mut *tx)
    .await?;

    recompute_statement_status(&mut tx, statement_id).await?;
    tx.commit().await?;

    record_audit(
        state,
        Some(admin_id),
        "billing.statement.manual_payment",
        "billing_statement",
        Some(&statement_id.to_string()),
        json!({
            "payment_id": payment_id,
            "amount_units": amount_units,
            "note": note,
        }),
    )
    .await?;

    load_statement_detail(state, statement_id, None).await
}

/// Confirms a pending manual payment attempt as an administrator.
///
/// # Errors
/// Returns `400`/`404` when the payment cannot be confirmed, or a database error.
pub async fn admin_confirm_payment(
    state: &AppState,
    admin_id: Uuid,
    payment_id: Uuid,
) -> AppResult<PaymentDto> {
    let mut tx = state.db.begin().await?;
    let locked: Option<(Uuid, String, String)> = sqlx::query_as(
        "SELECT statement_id, provider, status FROM billing_payments WHERE id = $1 FOR UPDATE",
    )
    .bind(payment_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (statement_id, provider, status) =
        locked.ok_or_else(|| AppError::NotFound("payment not found".to_owned()))?;
    if provider != "manual" {
        return Err(AppError::BadRequest(
            "only manual payments can be confirmed".to_owned(),
        ));
    }
    if status != "succeeded" {
        if !matches!(status.as_str(), "pending" | "created") {
            return Err(AppError::BadRequest("payment is not pending".to_owned()));
        }
        sqlx::query(
            r"
            UPDATE billing_payments
            SET status = 'succeeded', paid_at = NOW(), raw_notify = $2
            WHERE id = $1
            ",
        )
        .bind(payment_id)
        .bind(json!({ "confirmed_by_admin_id": admin_id }))
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            r"
            UPDATE billing_payments
            SET status = 'expired'
            WHERE statement_id = $1 AND id <> $2 AND status IN ('created', 'pending')
            ",
        )
        .bind(statement_id)
        .bind(payment_id)
        .execute(&mut *tx)
        .await?;
        recompute_statement_status(&mut tx, statement_id).await?;
    }
    tx.commit().await?;

    record_audit(
        state,
        Some(admin_id),
        "billing.payment.manual_confirm",
        "billing_payment",
        Some(&payment_id.to_string()),
        json!({ "statement_id": statement_id }),
    )
    .await?;

    let row = load_payment_by_id(state, payment_id).await?;
    Ok(payment_to_dto(&row))
}

/// Computes the statement status after a manual total adjustment.
#[must_use]
fn status_after_adjust(total_units: i64, paid_units: i64) -> &'static str {
    if total_units <= 0 {
        "void"
    } else if paid_units >= total_units {
        "paid"
    } else if paid_units > 0 {
        "partial"
    } else {
        "pending"
    }
}

/// Manually overrides a statement total as an administrator and records an adjustment line.
///
/// # Errors
/// Returns `400`/`404` when the statement cannot be adjusted, or a database error.
pub async fn admin_adjust_statement(
    state: &AppState,
    admin_id: Uuid,
    statement_id: Uuid,
    total: f64,
    note: Option<&str>,
) -> AppResult<StatementDetailDto> {
    if !total.is_finite() || total < 0.0 || total > 1_000_000.0 {
        return Err(AppError::BadRequest(
            "adjusted total must be a finite number between 0 and 1,000,000".to_owned(),
        ));
    }
    let new_total_units = to_units(total);

    let mut tx = state.db.begin().await?;
    let locked: Option<(i64, i64, i64, String)> = sqlx::query_as(
        r"
        SELECT traffic_units, fixed_units, paid_units, status
        FROM billing_statements
        WHERE id = $1
        FOR UPDATE
        ",
    )
    .bind(statement_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (traffic_units, fixed_units, paid_units, status) =
        locked.ok_or_else(|| AppError::NotFound("statement not found".to_owned()))?;
    if status == "void" && new_total_units > 0 {
        return Err(AppError::BadRequest(
            "cannot adjust a voided statement".to_owned(),
        ));
    }
    if new_total_units < paid_units {
        return Err(AppError::BadRequest(
            "adjusted total cannot be less than the amount already paid".to_owned(),
        ));
    }

    let adjustment_units = new_total_units
        .saturating_sub(traffic_units)
        .saturating_sub(fixed_units);
    sqlx::query(
        "DELETE FROM billing_statement_items WHERE statement_id = $1 AND kind = 'adjustment'",
    )
    .bind(statement_id)
    .execute(&mut *tx)
    .await?;
    if adjustment_units != 0 {
        let label = note
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Manual adjustment");
        let label: String = label.chars().take(120).collect();
        sqlx::query(
            r"
            INSERT INTO billing_statement_items
                (statement_id, kind, node_id, node_name, quantity, unit_price, amount_units)
            VALUES ($1, 'adjustment', NULL, $2, 0, 0, $3)
            ",
        )
        .bind(statement_id)
        .bind(label)
        .bind(adjustment_units)
        .execute(&mut *tx)
        .await?;
    }
    let next_status = status_after_adjust(new_total_units, paid_units);
    sqlx::query(
        r"
        UPDATE billing_statements
        SET total_units = $2, status = $3, updated_at = NOW()
        WHERE id = $1
        ",
    )
    .bind(statement_id)
    .bind(new_total_units)
    .bind(next_status)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    record_audit(
        state,
        Some(admin_id),
        "billing.statement.adjust",
        "billing_statement",
        Some(&statement_id.to_string()),
        json!({
            "new_total_units": new_total_units,
            "adjustment_units": adjustment_units,
            "note": note,
        }),
    )
    .await?;

    load_statement_detail(state, statement_id, None).await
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
    let locked: Option<(i64, String)> = sqlx::query_as(
        "SELECT paid_units, status FROM billing_statements WHERE id = $1 FOR UPDATE",
    )
    .bind(statement_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (paid_units, status) =
        locked.ok_or_else(|| AppError::NotFound("statement not found".to_owned()))?;
    if status == "void" {
        tx.commit().await?;
        return load_statement_detail(state, statement_id, None).await;
    }
    if paid_units > 0 {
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
    sqlx::query(
        r"
        UPDATE billing_payments
        SET status = 'expired'
        WHERE statement_id = $1 AND status IN ('created', 'pending')
        ",
    )
    .bind(statement_id)
    .execute(&mut *tx)
    .await?;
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
        let row = ensure_statement(state, user_id, stat_month).await?;
        if close && row.closed_at.is_none() {
            sqlx::query(
                r"
                UPDATE billing_statements
                SET closed_at = COALESCE(closed_at, NOW()), updated_at = NOW()
                WHERE id = $1
                ",
            )
            .bind(row.id)
            .execute(&state.db)
            .await?;
        }
        processed += 1;
    }
    Ok(processed)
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

/// Settles a payment attempt and recomputes its statement status.
async fn settle_payment(
    state: &AppState,
    payment_id: Uuid,
    provider_order_id: Option<&str>,
    raw_notify: Value,
) -> AppResult<()> {
    let mut tx = state.db.begin().await?;
    let locked: Option<(Uuid, String)> = sqlx::query_as(
        "SELECT statement_id, status FROM billing_payments WHERE id = $1 FOR UPDATE",
    )
    .bind(payment_id)
    .fetch_optional(&mut *tx)
    .await?;
    let (statement_id, status) =
        locked.ok_or_else(|| AppError::NotFound("payment not found".to_owned()))?;
    if !settled_payment_transition_allowed(&status) {
        tx.commit().await?;
        return Ok(());
    }

    sqlx::query(
        r"
        UPDATE billing_payments
        SET status = 'succeeded',
            provider_order_id = COALESCE($2, provider_order_id),
            paid_at = NOW(),
            raw_notify = $3
        WHERE id = $1
        ",
    )
    .bind(payment_id)
    .bind(provider_order_id)
    .bind(raw_notify)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r"
        UPDATE billing_payments
        SET status = 'expired'
        WHERE statement_id = $1 AND id <> $2 AND status IN ('created', 'pending')
        ",
    )
    .bind(statement_id)
    .bind(payment_id)
    .execute(&mut *tx)
    .await?;
    recompute_statement_status(&mut tx, statement_id).await?;
    tx.commit().await?;
    Ok(())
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

    if event.live != cfg.fastspring.live {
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

    let expected_currency = payment
        .expected_currency
        .clone()
        .unwrap_or_else(|| payment.currency.clone());
    let expected_units = payment
        .expected_amount_units
        .unwrap_or(payment.amount_units);
    if let Err(err) = fastspring::validate_order_amount(event, &expected_currency, expected_units) {
        record_audit(
            state,
            None,
            "billing.webhook.rejected",
            "billing_payment",
            Some(&payment.id.to_string()),
            json!({ "reason": err.to_string(), "out_trade_no": out_trade_no }),
        )
        .await?;
        tracing::warn!(%out_trade_no, error = %err, "FastSpring order validation failed");
        return Ok(());
    }

    let items = event
        .data
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let product_matches = items.iter().any(|item| {
        item.get("product")
            .and_then(Value::as_str)
            .is_some_and(|product| product == cfg.fastspring.product_path)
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

    settle_payment(state, payment.id, Some(&order_id), event.data.clone()).await?;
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
    sqlx::query("UPDATE billing_payments SET status = 'failed', raw_notify = $2 WHERE id = $1")
        .bind(payment.id)
        .bind(event.data.clone())
        .execute(&state.db)
        .await?;
    Ok(())
}

/// Handles a `return.created` refund webhook.
async fn handle_return_created(
    state: &AppState,
    cfg: &BillingPaymentSettings,
    event: &WebhookEvent,
) -> AppResult<()> {
    if event.live != cfg.fastspring.live {
        return Ok(());
    }
    let original_order_id = fastspring::extract_return_order_id(event);
    let payment = if let Some(order_id) = original_order_id.as_deref() {
        sqlx::query_as::<_, PaymentRow>(
            r"
            SELECT id, statement_id, user_id, provider, out_trade_no, amount_units, currency,
                   status, provider_session_id, provider_order_id, checkout_url, provider_trade_no,
                   expected_currency, expected_amount_units, raw_notify, created_at, paid_at, expires_at
            FROM billing_payments
            WHERE provider = 'fastspring' AND provider_order_id = $1
            ",
        )
        .bind(order_id)
        .fetch_optional(&state.db)
        .await?
    } else {
        None
    };

    let payment = if let Some(row) = payment {
        row
    } else {
        let Some(out_trade_no) = event
            .data
            .get("original")
            .and_then(|original| original.get("tags"))
            .and_then(|tags| tags.get("ag_out_trade_no"))
            .and_then(Value::as_str)
            .map(ToOwned::to_owned)
        else {
            return Ok(());
        };
        let Some(row) = find_fastspring_payment_by_trade_no(state, &out_trade_no).await? else {
            return Ok(());
        };
        row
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
        .map_or(payment.amount_units, to_units);
    let refund_threshold = original_total_units.min(payment.amount_units);
    let full_refund = total_return_units >= refund_threshold && refund_threshold > 0;

    let mut tx = state.db.begin().await?;
    if full_refund {
        sqlx::query(
            "UPDATE billing_payments SET status = 'refunded', raw_notify = $2 WHERE id = $1",
        )
        .bind(payment.id)
        .bind(event.data.clone())
        .execute(&mut *tx)
        .await?;
        recompute_statement_status(&mut tx, payment.statement_id).await?;
    } else {
        sqlx::query("UPDATE billing_payments SET raw_notify = $2 WHERE id = $1")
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

    #[test]
    fn due_date_is_the_fifteenth_of_next_month_local_time() {
        let Some(jan) = NaiveDate::from_ymd_opt(2027, 1, 1) else {
            return;
        };
        let due = due_at_for(jan, chrono_tz::Asia::Shanghai);
        assert_eq!(due.to_rfc3339(), "2027-02-14T16:00:00+00:00");
    }

    #[test]
    fn adjusted_total_status_matches_paid_balance() {
        assert_eq!(status_after_adjust(0, 0), "void");
        assert_eq!(status_after_adjust(100, 0), "pending");
        assert_eq!(status_after_adjust(100, 40), "partial");
        assert_eq!(status_after_adjust(100, 100), "paid");
    }

    #[test]
    fn repeated_webhook_settlement_is_idempotent() {
        assert!(settled_payment_transition_allowed("created"));
        assert!(settled_payment_transition_allowed("pending"));
        assert!(!settled_payment_transition_allowed("succeeded"));
        assert!(!settled_payment_transition_allowed("refunded"));
    }

    #[test]
    fn statement_dto_marks_live_and_overdue_and_converts_units() {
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
        let dto = statement_to_dto(&row, month, false);
        assert!(dto.is_live);
        assert!(dto.overdue);
        assert!((dto.total_cost - 1.5).abs() < 1e-9);
    }
}
