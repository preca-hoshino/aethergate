//! `FastSpring` checkout session creation and webhook signature verification.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Utc};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::Sha256;

use crate::error::{AppError, AppResult};
use crate::state::AppState;

use super::settings::FastSpringSettings;

/// HMAC-SHA256 digest type used for `X-FS-Signature` verification.
type HmacSha256 = Hmac<Sha256>;

/// Header carrying the base64 HMAC-SHA256 signature of the raw webhook body.
pub const SIGNATURE_HEADER: &str = "x-fs-signature";

/// Request parameters for creating a `FastSpring` checkout session.
#[derive(Debug, Clone)]
pub struct CreateSessionRequest {
    /// Stable merchant order number stored in `orderTags`.
    pub out_trade_no: String,
    /// Statement UUID stored in `orderTags`.
    pub statement_id: String,
    /// User UUID stored in `orderTags`.
    pub user_id: String,
    /// Human-readable line item title.
    pub display_name: String,
    /// Amount in integer billing units (0.0001 CNY).
    pub amount_units: i64,
    /// Payer email, if known.
    pub email: Option<String>,
    /// Payer display name, if known.
    pub display_name_user: String,
}

/// Parsed `FastSpring` session response fields needed for checkout.
#[derive(Debug, Clone, Deserialize)]
pub struct FastSpringSession {
    /// Session identifier.
    pub id: String,
    /// Active currency code.
    #[serde(default)]
    pub currency: Option<String>,
    /// Session expiry timestamp.
    #[serde(default)]
    pub expires: Option<DateTime<Utc>>,
    /// Checkout URLs object.
    #[serde(rename = "checkoutUrls", default)]
    pub checkout_urls: Option<FastSpringCheckoutUrls>,
    /// Cart totals object.
    #[serde(default)]
    pub cart: Option<FastSpringCart>,
}

/// Checkout URLs returned by `FastSpring`.
#[derive(Debug, Clone, Deserialize)]
pub struct FastSpringCheckoutUrls {
    /// Hosted web checkout URL to redirect the buyer to.
    #[serde(rename = "webcheckoutUrl")]
    pub webcheckout_url: Option<String>,
}

/// Cart totals returned by `FastSpring`.
#[derive(Debug, Clone, Deserialize)]
pub struct FastSpringCart {
    /// Net total in the session currency.
    #[serde(rename = "netTotal")]
    pub net_total: Option<f64>,
    /// Total including taxes.
    #[serde(rename = "withTaxNetTotal")]
    pub with_tax_net_total: Option<f64>,
}

/// Outcome of creating a `FastSpring` checkout session.
#[derive(Debug, Clone)]
pub struct CreatedSession {
    /// `FastSpring` session id.
    pub session_id: String,
    /// Hosted checkout URL.
    pub checkout_url: String,
    /// Currency expected at checkout.
    pub currency: String,
    /// Expected amount in integer billing units.
    pub expected_amount_units: i64,
    /// Session expiry time.
    pub expires_at: DateTime<Utc>,
}

/// One event entry inside a `FastSpring` webhook payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebhookEvent {
    /// Event identifier used for deduplication.
    pub id: String,
    /// Event type (for example `order.completed`).
    #[serde(rename = "type")]
    pub event_type: String,
    /// Whether the event originated from live mode.
    #[serde(default)]
    pub live: bool,
    /// Event-specific payload.
    #[serde(default)]
    pub data: serde_json::Value,
}

/// Full webhook payload containing one or more events.
#[derive(Debug, Clone, Deserialize)]
pub struct WebhookPayload {
    /// Events delivered in this request.
    #[serde(default)]
    pub events: Vec<WebhookEvent>,
}

/// Verifies the `X-FS-Signature` HMAC-SHA256 digest against the raw request body.
///
/// # Errors
/// Returns `401 Unauthorized` when the signature is missing or does not match.
pub fn verify_signature(secret: &str, raw_body: &[u8], provided_signature: &str) -> AppResult<()> {
    let provided = provided_signature.trim();
    if secret.is_empty() || provided.is_empty() {
        return Err(AppError::Unauthorized(
            "missing FastSpring signature".to_owned(),
        ));
    }
    let Ok(mut mac) = HmacSha256::new_from_slice(secret.as_bytes()) else {
        return Err(AppError::Unauthorized(
            "invalid FastSpring webhook secret".to_owned(),
        ));
    };
    mac.update(raw_body);
    let computed = STANDARD.encode(mac.finalize().into_bytes());
    if constant_time_eq(computed.as_bytes(), provided.as_bytes()) {
        Ok(())
    } else {
        Err(AppError::Unauthorized(
            "invalid FastSpring webhook signature".to_owned(),
        ))
    }
}

/// Constant-time byte comparison used for HMAC signature checks.
fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0_u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// Creates a `FastSpring` checkout session for a billing statement.
///
/// # Errors
/// Returns `400 Bad Request` when the provider is not configured, or an internal error
/// when the `FastSpring` API request fails or returns an unusable response.
pub async fn create_checkout_session(
    state: &AppState,
    settings: &FastSpringSettings,
    req: &CreateSessionRequest,
) -> AppResult<CreatedSession> {
    let password = settings.api_password(&state.master_key)?.ok_or_else(|| {
        AppError::BadRequest("FastSpring API password is not configured".to_owned())
    })?;
    let amount = super::from_units(req.amount_units);
    let amount = (amount * 100.0).round() / 100.0;

    let mut body = json!({
        "live": settings.live,
        "cart": {
            "lineItems": [{
                "productPath": settings.product_path,
                "quantity": 1,
                "descriptions": {
                    "display": {
                        "zh": req.display_name,
                        "en": req.display_name
                    }
                },
                "customPrice": {
                    "unitPrice": {
                        "CNY": amount
                    }
                }
            }]
        },
        "orderTags": {
            "ag_out_trade_no": req.out_trade_no,
            "ag_statement_id": req.statement_id,
            "ag_user_id": req.user_id
        }
    });

    if let Some(email) = req.email.as_deref().filter(|e| !e.trim().is_empty()) {
        body["customer"] = json!({
            "billToContact": {
                "email": email,
                "firstName": req.display_name_user
            }
        });
    }
    if !settings.default_country.is_empty() {
        body["country"] = json!(settings.default_country);
    }
    if !settings.default_locale.is_empty() {
        body["locale"] = json!(settings.default_locale);
    }

    let url = format!(
        "{}/v2/checkouts/{}/sessions",
        settings.api_base_url.trim_end_matches('/'),
        settings.checkout_path
    );

    let response = state
        .http_client
        .post(&url)
        .basic_auth(&settings.api_username, Some(password))
        .json(&body)
        .send()
        .await
        .map_err(|err| AppError::Internal(err.into()))?;

    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(AppError::BadRequest(format!(
            "FastSpring session creation failed ({}): {}",
            status.as_u16(),
            truncate_for_error(&text)
        )));
    }

    let session: FastSpringSession = serde_json::from_str(&text).map_err(|err| {
        AppError::BadRequest(format!("invalid FastSpring session response: {err}"))
    })?;

    let checkout_url = session
        .checkout_urls
        .and_then(|urls| urls.webcheckout_url)
        .ok_or_else(|| {
            AppError::BadRequest("FastSpring did not return a checkout URL".to_owned())
        })?;

    let currency = session
        .currency
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| super::BILLING_CURRENCY.to_owned());
    let net_total = session
        .cart
        .as_ref()
        .and_then(|cart| cart.net_total.or(cart.with_tax_net_total))
        .unwrap_or(amount);
    let expires_at = session
        .expires
        .unwrap_or_else(|| Utc::now() + chrono::Duration::hours(24));

    Ok(CreatedSession {
        session_id: session.id,
        checkout_url,
        currency,
        expected_amount_units: super::to_units(net_total),
        expires_at,
    })
}

/// Truncates an upstream error body for safe inclusion in an error message.
fn truncate_for_error(text: &str) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= 300 {
        trimmed.to_owned()
    } else {
        trimmed.chars().take(300).collect::<String>() + "..."
    }
}

/// Extracts the merchant order number from `FastSpring` order tags.
#[must_use]
pub fn extract_out_trade_no(event: &WebhookEvent) -> Option<String> {
    event
        .data
        .get("tags")
        .and_then(|tags| tags.get("ag_out_trade_no"))
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned)
}

/// Extracts the `FastSpring` order id from an order event payload.
#[must_use]
pub fn extract_order_id(event: &WebhookEvent) -> Option<String> {
    event
        .data
        .get("id")
        .or_else(|| event.data.get("order"))
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned)
}

/// Validates that an `order.completed` payload matches the expected amount and currency.
///
/// # Errors
/// Returns `400 Bad Request` when the amount or currency does not match.
pub fn validate_order_amount(
    event: &WebhookEvent,
    expected_currency: &str,
    expected_amount_units: i64,
) -> AppResult<()> {
    let currency = event
        .data
        .get("currency")
        .and_then(serde_json::Value::as_str)
        .unwrap_or("");
    if !currency.eq_ignore_ascii_case(expected_currency) {
        return Err(AppError::BadRequest(format!(
            "FastSpring order currency mismatch: expected {expected_currency}, got {currency}"
        )));
    }
    let subtotal = event
        .data
        .get("subtotal")
        .and_then(serde_json::Value::as_f64);
    let total = event
        .data
        .get("total")
        .and_then(serde_json::Value::as_f64)
        .unwrap_or(0.0);
    let covered_units = subtotal.map_or_else(|| super::to_units(total), super::to_units);
    if covered_units < expected_amount_units {
        return Err(AppError::BadRequest(format!(
            "FastSpring order amount mismatch: expected {expected_amount_units} units, got {covered_units} units"
        )));
    }
    Ok(())
}

/// Extracts the original order id from a `return.created` event payload.
#[must_use]
pub fn extract_return_order_id(event: &WebhookEvent) -> Option<String> {
    event
        .data
        .get("original")
        .and_then(|original| original.get("id").or_else(|| original.get("order")))
        .and_then(serde_json::Value::as_str)
        .map(ToOwned::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD;
    use hmac::{Hmac, Mac};
    use sha2::Sha256;

    #[test]
    fn signature_verification_accepts_valid_and_rejects_tampered() {
        let secret = "test-webhook-secret";
        let body = b"{\"events\":[]}";
        let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret.as_bytes()) else {
            return;
        };
        mac.update(body);
        let signature = STANDARD.encode(mac.finalize().into_bytes());
        assert!(verify_signature(secret, body, &signature).is_ok());
        assert!(verify_signature(secret, b"{}", &signature).is_err());
        assert!(verify_signature("wrong", body, &signature).is_err());
        assert!(verify_signature(secret, body, "").is_err());
    }

    #[test]
    fn order_completed_payload_extracts_tags_and_validates_amount() {
        let payload: WebhookPayload = serde_json::from_value(serde_json::json!({
            "events": [{
                "id": "evt_1",
                "type": "order.completed",
                "live": true,
                "data": {
                    "id": "order_123",
                    "tags": { "ag_out_trade_no": "BS202612-abc" },
                    "currency": "CNY",
                    "total": 12.34,
                    "live": true
                }
            }]
        }))
        .unwrap_or_else(|_| WebhookPayload { events: Vec::new() });
        assert_eq!(payload.events.len(), 1);
        let Some(event) = payload.events.first() else {
            return;
        };
        assert_eq!(extract_out_trade_no(event).as_deref(), Some("BS202612-abc"));
        assert_eq!(extract_order_id(event).as_deref(), Some("order_123"));
        assert!(validate_order_amount(event, "CNY", 123_400).is_ok());
        assert!(validate_order_amount(event, "CNY", 200_000).is_err());
        assert!(validate_order_amount(event, "USD", 123_400).is_err());
    }

    #[test]
    fn return_event_extracts_original_order_id() {
        let event = WebhookEvent {
            id: "evt_2".to_owned(),
            event_type: "return.created".to_owned(),
            live: true,
            data: serde_json::json!({ "original": { "id": "order_999" } }),
        };
        assert_eq!(
            extract_return_order_id(&event).as_deref(),
            Some("order_999")
        );
    }
}
