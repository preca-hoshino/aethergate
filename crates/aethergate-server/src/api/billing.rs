//! HTTP handlers for billing statements, checkout creation, and payment callbacks.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use chrono::Utc;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::auth::{AdminUser, AuthenticatedUser};
use crate::billing::fastspring;
use crate::billing::service::{
    self, AdminStatementDto, BillingListDto, CheckoutDto, PaymentDto, PaymentMethodsDto,
    StatementDetailDto,
};
use crate::billing::settings::{self, BillingPaymentSettingsDto, UpdateBillingPaymentRequest};
use crate::billing::{month_for_timestamp, previous_month};
use crate::error::AppResult;
use crate::state::AppState;
use crate::telemetry::parse_stat_month;

/// Query parameters for the admin statement list.
#[derive(Debug, Deserialize)]
pub struct AdminStatementsQuery {
    /// Optional `YYYY-MM` month filter.
    pub month: Option<String>,
    /// Optional statement status filter.
    pub status: Option<String>,
    /// Optional owner user UUID filter.
    pub user_id: Option<Uuid>,
}

/// Request body for creating a checkout payment.
#[derive(Debug, Deserialize)]
pub struct CreateCheckoutRequest {
    /// Provider identifier (`manual` or `fastspring`).
    pub provider: String,
}

/// Request body for recording a manual payment as an administrator.
#[derive(Debug, Deserialize)]
pub struct RecordPaymentRequest {
    /// Optional amount in currency units; defaults to the outstanding balance.
    #[serde(default)]
    pub amount: Option<f64>,
    /// Optional audit note.
    #[serde(default)]
    pub note: Option<String>,
}

/// Request body for manually adjusting a statement total.
#[derive(Debug, Deserialize)]
pub struct AdjustStatementRequest {
    /// New total amount in currency units.
    pub total: f64,
    /// Optional audit note.
    #[serde(default)]
    pub note: Option<String>,
}

/// Request body for voiding a statement.
#[derive(Debug, Deserialize)]
pub struct VoidStatementRequest {
    /// Optional audit note.
    #[serde(default)]
    pub note: Option<String>,
}

/// Request body for issuing statements for a month.
#[derive(Debug, Deserialize)]
pub struct IssueMonthRequest {
    /// Optional `YYYY-MM` month; defaults to the previous calendar month.
    #[serde(default)]
    pub month: Option<String>,
}

/// `GET /api/v1/billing/statements`
///
/// # Errors
/// Returns a database error if loading statements fails.
pub async fn list_my_statements(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
) -> AppResult<Json<BillingListDto>> {
    Ok(Json(service::list_user_statements(&state, user.id).await?))
}

/// `GET /api/v1/billing/statements/{id}`
///
/// # Errors
/// Returns `404` when the statement does not belong to the user.
pub async fn get_my_statement(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path(statement_id): Path<Uuid>,
) -> AppResult<Json<StatementDetailDto>> {
    Ok(Json(
        service::get_user_statement(&state, user.id, statement_id).await?,
    ))
}

/// `POST /api/v1/billing/statements/{id}/checkout`
///
/// # Errors
/// Returns `400`/`404`/`409` when the statement cannot be checked out.
pub async fn create_checkout(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path(statement_id): Path<Uuid>,
    Json(req): Json<CreateCheckoutRequest>,
) -> AppResult<Json<CheckoutDto>> {
    let provider = req.provider.trim();
    Ok(Json(
        service::create_checkout(&state, user.id, statement_id, provider).await?,
    ))
}

/// `GET /api/v1/billing/payments/{out_trade_no}`
///
/// # Errors
/// Returns `404` when the payment does not belong to the user.
pub async fn get_payment(
    State(state): State<AppState>,
    AuthenticatedUser(user): AuthenticatedUser,
    Path(out_trade_no): Path<String>,
) -> AppResult<Json<PaymentDto>> {
    Ok(Json(
        service::get_user_payment(&state, user.id, &out_trade_no).await?,
    ))
}

/// `GET /api/v1/billing/payment-methods`
///
/// # Errors
/// Returns a database error when loading settings fails.
pub async fn list_payment_methods(
    State(state): State<AppState>,
    AuthenticatedUser(_user): AuthenticatedUser,
) -> AppResult<Json<PaymentMethodsDto>> {
    Ok(Json(service::list_payment_methods(&state).await?))
}

/// `GET /api/v1/billing/admin/statements`
///
/// # Errors
/// Returns `400` when the month filter is malformed, or a database error.
pub async fn admin_list_statements(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Query(query): Query<AdminStatementsQuery>,
) -> AppResult<Json<Vec<AdminStatementDto>>> {
    let month = match query
        .month
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(parse_stat_month(Some(raw), state.stats_tz)?),
        None => None,
    };
    let status = query
        .status
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    Ok(Json(
        service::admin_list_statements(&state, month, status, query.user_id).await?,
    ))
}

/// `GET /api/v1/billing/admin/statements/{id}`
///
/// # Errors
/// Returns `404` when the statement does not exist.
pub async fn admin_get_statement(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Path(statement_id): Path<Uuid>,
) -> AppResult<Json<StatementDetailDto>> {
    Ok(Json(
        service::admin_get_statement(&state, statement_id).await?,
    ))
}

/// `POST /api/v1/billing/admin/statements/issue`
///
/// # Errors
/// Returns `400` when the month is malformed, or a database error.
pub async fn admin_issue_month(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<IssueMonthRequest>,
) -> AppResult<Json<Value>> {
    let month = match req
        .month
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => parse_stat_month(Some(raw), state.stats_tz)?,
        None => previous_month(month_for_timestamp(Utc::now(), state.stats_tz)),
    };
    let processed = service::admin_issue_month(&state, admin.id, month).await?;
    Ok(Json(json!({
        "month": month,
        "processed": processed,
    })))
}

/// `POST /api/v1/billing/admin/statements/{id}/payments`
///
/// # Errors
/// Returns `400`/`404`/`409` when the payment cannot be recorded.
pub async fn admin_record_payment(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(statement_id): Path<Uuid>,
    Json(req): Json<RecordPaymentRequest>,
) -> AppResult<Json<StatementDetailDto>> {
    let note = req.note.as_deref().map(str::trim).filter(|s| !s.is_empty());
    Ok(Json(
        service::admin_record_payment(&state, admin.id, statement_id, req.amount, note).await?,
    ))
}

/// `POST /api/v1/billing/admin/payments/{id}/confirm`
///
/// # Errors
/// Returns `400`/`404` when the payment cannot be confirmed.
pub async fn admin_confirm_payment(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(payment_id): Path<Uuid>,
) -> AppResult<Json<PaymentDto>> {
    Ok(Json(
        service::admin_confirm_payment(&state, admin.id, payment_id).await?,
    ))
}

/// `POST /api/v1/billing/admin/statements/{id}/adjust`
///
/// # Errors
/// Returns `400`/`404` when the statement cannot be adjusted.
pub async fn admin_adjust_statement(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(statement_id): Path<Uuid>,
    Json(req): Json<AdjustStatementRequest>,
) -> AppResult<Json<StatementDetailDto>> {
    let note = req.note.as_deref().map(str::trim).filter(|s| !s.is_empty());
    Ok(Json(
        service::admin_adjust_statement(&state, admin.id, statement_id, req.total, note).await?,
    ))
}

/// `POST /api/v1/billing/admin/statements/{id}/void`
///
/// # Errors
/// Returns `400`/`404` when the statement cannot be voided.
pub async fn admin_void_statement(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(statement_id): Path<Uuid>,
    Json(req): Json<VoidStatementRequest>,
) -> AppResult<Json<StatementDetailDto>> {
    let note = req.note.as_deref().map(str::trim).filter(|s| !s.is_empty());
    Ok(Json(
        service::admin_void_statement(&state, admin.id, statement_id, note).await?,
    ))
}

/// `POST /api/v1/payments/notify/fastspring`
///
/// Public webhook endpoint authenticated by the `X-FS-Signature` HMAC header.
///
/// # Errors
/// Returns `401` for invalid signatures, `400` for malformed payloads, or a database error.
pub async fn fastspring_notify(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> AppResult<StatusCode> {
    let signature = headers
        .get(fastspring::SIGNATURE_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let processed = service::handle_fastspring_webhook(&state, &body, signature).await?;
    tracing::info!(processed, "FastSpring webhook processed");
    Ok(StatusCode::OK)
}

/// `GET /api/v1/settings/billing-payment`
///
/// # Errors
/// Returns a database error when loading settings fails.
pub async fn get_billing_settings(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
) -> AppResult<Json<BillingPaymentSettingsDto>> {
    let cfg = settings::load(&state).await?;
    Ok(Json(settings::to_dto(&state, &cfg)))
}

/// `PUT /api/v1/settings/billing-payment`
///
/// # Errors
/// Returns `400` when validation fails, or a database error.
pub async fn update_billing_settings(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Json(req): Json<UpdateBillingPaymentRequest>,
) -> AppResult<StatusCode> {
    let mut cfg = settings::load(&state).await?;
    settings::apply_update(&state, &mut cfg, req)?;
    settings::save(&state, &cfg).await?;
    service::record_audit(
        &state,
        Some(admin.id),
        "settings.billing_payment.update",
        "panel_settings",
        Some("billing_payment"),
        json!({
            "manual_enabled": cfg.manual_enabled,
            "fastspring_enabled": cfg.fastspring.enabled,
            "fastspring_live": cfg.fastspring.live,
            "fastspring_configured": cfg.fastspring.is_configured(),
        }),
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}
