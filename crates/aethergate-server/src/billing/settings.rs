//! Persisted billing and payment provider settings stored in `panel_settings`.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::crypto::{decrypt_secret, encrypt_secret};
use crate::error::{AppError, AppResult};
use crate::state::AppState;

/// `panel_settings` key holding the billing payment configuration.
const BILLING_PAYMENT_SETTING_KEY: &str = "billing_payment";

/// Default `FastSpring` API base URL.
const DEFAULT_FASTSPRING_API_BASE: &str = "https://api.fastspring.com";

/// Maximum manual payment instruction length.
const MAX_MANUAL_INSTRUCTIONS_CHARS: usize = 4000;

/// Billing payment configuration persisted in `panel_settings`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BillingPaymentSettings {
    /// Whether the offline/manual payment flow is offered to users.
    #[serde(default = "default_true")]
    pub manual_enabled: bool,
    /// Instructions shown to users when paying offline.
    #[serde(default)]
    pub manual_instructions: String,
    /// Optional `FastSpring` hosted checkout configuration.
    #[serde(default)]
    pub fastspring: FastSpringSettings,
}

impl Default for BillingPaymentSettings {
    fn default() -> Self {
        Self {
            manual_enabled: true,
            manual_instructions: String::new(),
            fastspring: FastSpringSettings::default(),
        }
    }
}

/// Default-true helper for `manual_enabled`.
const fn default_true() -> bool {
    true
}

/// `FastSpring` payment provider configuration (credentials are encrypted at rest).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FastSpringSettings {
    /// Whether `FastSpring` checkout is offered to users.
    #[serde(default)]
    pub enabled: bool,
    /// Whether checkout sessions run in live mode (`false` = test mode).
    #[serde(default)]
    pub live: bool,
    /// `FastSpring` checkout path (`store-id/checkout-id`, e.g. `fastspring/main`).
    #[serde(default)]
    pub checkout_path: String,
    /// `FastSpring` one-time product path used for bill payments.
    #[serde(default)]
    pub product_path: String,
    /// `FastSpring` API username used for HTTP Basic authentication.
    #[serde(default)]
    pub api_username: String,
    /// Base64-encoded AES-256-GCM ciphertext of the API password.
    #[serde(default)]
    pub api_password_enc: Option<String>,
    /// Base64-encoded AES-256-GCM ciphertext of the webhook HMAC secret.
    #[serde(default)]
    pub webhook_secret_enc: Option<String>,
    /// `FastSpring` API base URL.
    #[serde(default = "default_api_base_url")]
    pub api_base_url: String,
    /// Optional ISO country hint passed to checkout sessions.
    #[serde(default)]
    pub default_country: String,
    /// Optional locale hint passed to checkout sessions.
    #[serde(default)]
    pub default_locale: String,
}

impl Default for FastSpringSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            live: false,
            checkout_path: String::new(),
            product_path: String::new(),
            api_username: String::new(),
            api_password_enc: None,
            webhook_secret_enc: None,
            api_base_url: default_api_base_url(),
            default_country: String::new(),
            default_locale: String::new(),
        }
    }
}

/// Default `FastSpring` API base URL.
fn default_api_base_url() -> String {
    DEFAULT_FASTSPRING_API_BASE.to_owned()
}

impl FastSpringSettings {
    /// Returns whether all required `FastSpring` settings are present.
    #[must_use]
    pub fn is_configured(&self) -> bool {
        !self.checkout_path.is_empty()
            && !self.product_path.is_empty()
            && !self.api_username.is_empty()
            && self.api_password_enc.is_some()
            && self.webhook_secret_enc.is_some()
    }

    /// Returns whether the provider can be offered to users.
    #[must_use]
    pub fn is_available(&self) -> bool {
        self.enabled && self.live && self.is_configured()
    }

    /// Decrypts the stored API password, if present.
    ///
    /// # Errors
    /// Returns an error if the stored ciphertext cannot be decoded or decrypted.
    pub fn api_password(&self, master_key: &[u8; 32]) -> AppResult<Option<String>> {
        self.api_password_enc
            .as_deref()
            .map(|enc| decrypt_credential(master_key, enc))
            .transpose()
    }

    /// Decrypts the stored webhook secret, if present.
    ///
    /// # Errors
    /// Returns an error if the stored ciphertext cannot be decoded or decrypted.
    pub fn webhook_secret(&self, master_key: &[u8; 32]) -> AppResult<Option<String>> {
        self.webhook_secret_enc
            .as_deref()
            .map(|enc| decrypt_credential(master_key, enc))
            .transpose()
    }
}

/// Public billing payment settings DTO returned to administrators.
#[derive(Debug, Serialize)]
pub struct BillingPaymentSettingsDto {
    /// Whether the manual offline flow is enabled.
    pub manual_enabled: bool,
    /// Offline payment instructions shown to users.
    pub manual_instructions: String,
    /// `FastSpring` settings with masked credentials.
    pub fastspring: FastSpringSettingsDto,
    /// Webhook endpoint URL to register in the `FastSpring` dashboard.
    pub webhook_url: String,
}

/// `FastSpring` settings DTO with masked credentials.
#[derive(Debug, Serialize)]
#[allow(clippy::struct_excessive_bools)]
pub struct FastSpringSettingsDto {
    /// Whether `FastSpring` checkout is enabled.
    pub enabled: bool,
    /// Whether checkout sessions use live mode.
    pub live: bool,
    /// `FastSpring` checkout path.
    pub checkout_path: String,
    /// `FastSpring` product path.
    pub product_path: String,
    /// `FastSpring` API username.
    pub api_username: String,
    /// Whether an API password is stored.
    pub api_password_set: bool,
    /// Whether a webhook secret is stored.
    pub webhook_secret_set: bool,
    /// `FastSpring` API base URL.
    pub api_base_url: String,
    /// Optional country hint.
    pub default_country: String,
    /// Optional locale hint.
    pub default_locale: String,
    /// Whether all required fields are configured.
    pub configured: bool,
}

/// Request body for updating billing payment settings.
#[derive(Debug, Deserialize)]
pub struct UpdateBillingPaymentRequest {
    /// Whether the manual offline flow is enabled.
    pub manual_enabled: bool,
    /// Offline payment instructions shown to users.
    #[serde(default)]
    pub manual_instructions: String,
    /// `FastSpring` settings update.
    pub fastspring: UpdateFastSpringRequest,
}

/// `FastSpring` settings update payload.
#[derive(Debug, Deserialize)]
#[allow(clippy::struct_excessive_bools)]
pub struct UpdateFastSpringRequest {
    /// Whether `FastSpring` checkout is enabled.
    #[serde(default)]
    pub enabled: bool,
    /// Whether checkout sessions use live mode.
    #[serde(default)]
    pub live: bool,
    /// `FastSpring` checkout path.
    #[serde(default)]
    pub checkout_path: String,
    /// `FastSpring` product path.
    #[serde(default)]
    pub product_path: String,
    /// `FastSpring` API username.
    #[serde(default)]
    pub api_username: String,
    /// New API password; blank keeps the stored value.
    #[serde(default)]
    pub api_password: Option<String>,
    /// Clears the stored API password when true.
    #[serde(default)]
    pub clear_api_password: bool,
    /// New webhook secret; blank keeps the stored value.
    #[serde(default)]
    pub webhook_secret: Option<String>,
    /// Clears the stored webhook secret when true.
    #[serde(default)]
    pub clear_webhook_secret: bool,
    /// Optional API base URL override.
    #[serde(default)]
    pub api_base_url: Option<String>,
    /// Optional country hint override.
    #[serde(default)]
    pub default_country: Option<String>,
    /// Optional locale hint override.
    #[serde(default)]
    pub default_locale: Option<String>,
}

/// Encrypts a plaintext credential into a base64 string suitable for `panel_settings`.
///
/// # Errors
/// Returns an error if encryption fails.
pub fn encrypt_credential(master_key: &[u8; 32], plaintext: &str) -> AppResult<String> {
    let sealed = encrypt_secret(master_key, plaintext.as_bytes())
        .map_err(|err| AppError::Internal(err.context("failed to encrypt billing credential")))?;
    Ok(STANDARD.encode(sealed))
}

/// Decrypts a base64 credential produced by [`encrypt_credential`].
///
/// # Errors
/// Returns an error if the value is not valid base64 or decryption/UTF-8 decoding fails.
pub fn decrypt_credential(master_key: &[u8; 32], encoded: &str) -> AppResult<String> {
    let sealed = STANDARD.decode(encoded.trim()).map_err(|err| {
        AppError::BadRequest(format!("invalid billing credential encoding: {err}"))
    })?;
    let plaintext = decrypt_secret(master_key, &sealed)
        .map_err(|err| AppError::Internal(err.context("failed to decrypt billing credential")))?;
    String::from_utf8(plaintext).map_err(|err| AppError::Internal(err.into()))
}

/// Loads billing payment settings from `panel_settings`, falling back to defaults.
///
/// # Errors
/// Returns a database error if the settings row cannot be queried.
pub async fn load(state: &AppState) -> AppResult<BillingPaymentSettings> {
    let row = sqlx::query_scalar::<_, Value>("SELECT value FROM panel_settings WHERE key = $1")
        .bind(BILLING_PAYMENT_SETTING_KEY)
        .fetch_optional(&state.db)
        .await?;

    if let Some(value) = row
        && let Ok(parsed) = serde_json::from_value::<BillingPaymentSettings>(value)
    {
        return Ok(parsed);
    }
    Ok(BillingPaymentSettings::default())
}

/// Persists billing payment settings in `panel_settings`.
///
/// # Errors
/// Returns an error if serialization or the database upsert fails.
pub async fn save(state: &AppState, settings: &BillingPaymentSettings) -> AppResult<()> {
    let value = serde_json::to_value(settings)
        .map_err(|err| AppError::BadRequest(format!("invalid billing settings JSON: {err}")))?;
    sqlx::query(
        r"
        INSERT INTO panel_settings (key, value, updated_at)
        VALUES ($1, $2, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
        ",
    )
    .bind(BILLING_PAYMENT_SETTING_KEY)
    .bind(value)
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Builds the masked public DTO for administrators.
#[must_use]
pub fn to_dto(state: &AppState, settings: &BillingPaymentSettings) -> BillingPaymentSettingsDto {
    let webhook_url = format!(
        "{}/api/v1/payments/notify/fastspring",
        state.config.server.public_base_url.trim_end_matches('/')
    );
    BillingPaymentSettingsDto {
        manual_enabled: settings.manual_enabled,
        manual_instructions: settings.manual_instructions.clone(),
        fastspring: FastSpringSettingsDto {
            enabled: settings.fastspring.enabled,
            live: settings.fastspring.live,
            checkout_path: settings.fastspring.checkout_path.clone(),
            product_path: settings.fastspring.product_path.clone(),
            api_username: settings.fastspring.api_username.clone(),
            api_password_set: settings.fastspring.api_password_enc.is_some(),
            webhook_secret_set: settings.fastspring.webhook_secret_enc.is_some(),
            api_base_url: settings.fastspring.api_base_url.clone(),
            default_country: settings.fastspring.default_country.clone(),
            default_locale: settings.fastspring.default_locale.clone(),
            configured: settings.fastspring.is_configured(),
        },
        webhook_url,
    }
}

/// Validates and applies an update request onto `current`.
///
/// # Errors
/// Returns `400 Bad Request` when any field is invalid.
#[allow(clippy::too_many_lines)]
pub fn apply_update(
    state: &AppState,
    current: &mut BillingPaymentSettings,
    req: UpdateBillingPaymentRequest,
) -> AppResult<()> {
    let instructions = req.manual_instructions.trim().to_owned();
    if instructions.chars().count() > MAX_MANUAL_INSTRUCTIONS_CHARS {
        return Err(AppError::BadRequest(format!(
            "manual_instructions exceeds {MAX_MANUAL_INSTRUCTIONS_CHARS} characters"
        )));
    }

    let fs = req.fastspring;
    let checkout_path = fs.checkout_path.trim().trim_matches('/').to_owned();
    let product_path = fs.product_path.trim().to_owned();
    let api_username = fs.api_username.trim().to_owned();
    let api_base_url = fs
        .api_base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_FASTSPRING_API_BASE)
        .trim_end_matches('/')
        .to_owned();
    let default_country = fs
        .default_country
        .as_deref()
        .map_or_default(|s| s.trim().to_ascii_uppercase());
    let default_locale = fs
        .default_locale
        .as_deref()
        .map_or_default(|s| s.trim().to_ascii_lowercase());

    if !api_base_url.starts_with("https://") && !api_base_url.starts_with("http://") {
        return Err(AppError::BadRequest(
            "api_base_url must start with http:// or https://".to_owned(),
        ));
    }
    if checkout_path.len() > 128
        || !checkout_path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '/'))
    {
        return Err(AppError::BadRequest(
            "checkout_path must contain only letters, digits, '-', '_' or '/'".to_owned(),
        ));
    }
    if product_path.len() > 128
        || !product_path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(AppError::BadRequest(
            "product_path must contain only letters, digits, '-', '_' or '.'".to_owned(),
        ));
    }
    if !default_country.is_empty()
        && (default_country.len() != 2 || !default_country.chars().all(|c| c.is_ascii_alphabetic()))
    {
        return Err(AppError::BadRequest(
            "default_country must be a two-letter ISO country code".to_owned(),
        ));
    }
    if !default_locale.is_empty()
        && (default_locale.len() > 5
            || !default_locale
                .chars()
                .all(|c| c.is_ascii_alphabetic() || c == '-'))
    {
        return Err(AppError::BadRequest(
            "default_locale must be a short language code such as zh or en".to_owned(),
        ));
    }

    let mut fastspring = current.fastspring.clone();
    fastspring.enabled = fs.enabled;
    fastspring.live = fs.live;
    fastspring.checkout_path = checkout_path;
    fastspring.product_path = product_path;
    fastspring.api_username = api_username;
    fastspring.api_base_url = api_base_url;
    fastspring.default_country = default_country;
    fastspring.default_locale = default_locale;

    if fs.clear_api_password {
        fastspring.api_password_enc = None;
    } else if let Some(secret) = fs
        .api_password
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        fastspring.api_password_enc = Some(encrypt_credential(&state.master_key, secret)?);
    }
    if fs.clear_webhook_secret {
        fastspring.webhook_secret_enc = None;
    } else if let Some(secret) = fs
        .webhook_secret
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        fastspring.webhook_secret_enc = Some(encrypt_credential(&state.master_key, secret)?);
    }

    if fastspring.enabled && !fastspring.is_configured() {
        return Err(AppError::BadRequest(
            "FastSpring requires checkout_path, product_path, api_username, api_password and webhook_secret".to_owned(),
        ));
    }

    current.manual_enabled = req.manual_enabled;
    current.manual_instructions = instructions;
    current.fastspring = fastspring;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credential_round_trip() {
        let key = [7_u8; 32];
        let encrypted = encrypt_credential(&key, "super-secret").ok();
        assert!(encrypted.is_some());
        if let Some(enc) = encrypted {
            let decrypted = decrypt_credential(&key, &enc).ok();
            assert_eq!(decrypted.as_deref(), Some("super-secret"));
            assert!(decrypt_credential(&[8_u8; 32], &enc).is_err());
        }
    }

    #[test]
    fn fastspring_configured_requires_all_fields() {
        let mut settings = FastSpringSettings::default();
        assert!(!settings.is_configured());
        settings.checkout_path = "store/main".to_owned();
        settings.product_path = "bill".to_owned();
        settings.api_username = "user".to_owned();
        settings.api_password_enc = Some("x".to_owned());
        settings.webhook_secret_enc = Some("y".to_owned());
        assert!(settings.is_configured());
        assert!(!settings.is_available());
        settings.enabled = true;
        assert!(!settings.is_available());
        settings.live = true;
        assert!(settings.is_available());
    }
}
