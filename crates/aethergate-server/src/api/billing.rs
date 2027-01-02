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
#[serde(deny_unknown_fields)]
pub struct CreateCheckoutRequest {
    /// Provider identifier (`manual` or `fastspring`).
    pub provider: String,
}

/// Request body for marking a statement as paid manually.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecordPaymentRequest {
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
/// Returns `400`/`404`/`409` when the statement cannot be marked as paid.
pub async fn admin_record_payment(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
    Path(statement_id): Path<Uuid>,
    Json(req): Json<RecordPaymentRequest>,
) -> AppResult<Json<StatementDetailDto>> {
    let note = req.note.as_deref().map(str::trim).filter(|s| !s.is_empty());
    Ok(Json(
        service::admin_record_payment(&state, admin.id, statement_id, note).await?,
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

/// Starts an isolated test checkout with no reference to any customer or bill.
///
/// # Errors
/// Returns a configuration or provider error when no test session is available.
pub async fn test_fastspring_checkout(
    State(state): State<AppState>,
    AdminUser(admin): AdminUser,
) -> AppResult<Json<Value>> {
    let mut fs = settings::load(&state).await?.fastspring;
    if !fs.is_configured() {
        return Err(crate::error::AppError::BadRequest(
            "FastSpring is not configured".to_owned(),
        ));
    }
    fs.live = false;
    let test_id = Uuid::new_v4();
    let request = fastspring::CreateSessionRequest {
        out_trade_no: format!("TEST{}", test_id.simple()),
        display_name: "Æthergate · Test".to_owned(),
        amount_units: 100_000,
        email: None,
        display_name_user: String::new(),
    };
    let session = fastspring::create_checkout_session(&state, &fs, &request).await?;
    service::record_audit(
        &state,
        Some(admin.id),
        "billing.fastspring.test",
        "billing_payment",
        None,
        json!({"test_id": test_id}),
    )
    .await?;
    Ok(Json(
        json!({ "checkout_url": session.checkout_url, "id": test_id }),
    ))
}

/// Returns whether the provider delivered a signed completion for a test checkout.
///
/// # Errors
/// Returns a database error when the callback status cannot be queried.
pub async fn test_fastspring_result(
    State(state): State<AppState>,
    AdminUser(_admin): AdminUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Value>> {
    let received: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM billing_webhook_events
         WHERE provider = 'fastspring' AND processed_at IS NOT NULL AND received_at > NOW() - INTERVAL '1 day'
           AND event_type = 'order.completed' AND payload->>'live' = 'false'
           AND payload #>> '{data,tags,ag_out_trade_no}' = $1)",
    )
    .bind(format!("TEST{}", id.simple()))
    .fetch_one(&state.db)
    .await?;
    Ok(Json(json!({ "received": received })))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checkout_and_manual_settlement_reject_amounts() {
        assert!(
            serde_json::from_str::<CreateCheckoutRequest>(r#"{"provider":"manual","amount":1}"#)
                .is_err()
        );
        assert!(serde_json::from_str::<RecordPaymentRequest>(r#"{"amount":1}"#).is_err());
        assert!(serde_json::from_str::<RecordPaymentRequest>("{}").is_ok());
    }
}
