//! Clash / Mihomo routing rule definitions, parser, validation, persistence, and user authorization pruning.

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::state::AppState;
use crate::subscription::{DEFAULT_MIHOMO_RULES, MihomoTemplateSettings, format_node_display_name};

/// Supported built-in Clash / Mihomo policies alongside concrete node groups.
pub const BUILTIN_POLICIES: &[&str] = &["PROXY", "DIRECT", "REJECT", "REJECT-DROP", "PASS"];

/// Expected payload shape for a Mihomo rule type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PayloadShape {
    /// No payload (`MATCH`).
    None,
    /// Single-segment payload.
    Standard,
    /// Compound parenthesized payload (`AND`, `OR`, `NOT`, `SUB-RULE`).
    Logic,
}

/// Optional trailing modifier capabilities for a Mihomo rule type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModifierCaps {
    /// No trailing options supported.
    None,
    /// Supports `,no-resolve`.
    NoResolve,
    /// Supports `,no-resolve` and `,src`.
    NoResolveAndSrc,
}

/// Metadata describing an official Mihomo routing rule type.
#[derive(Debug, Clone, Copy)]
pub struct RuleTypeSpec {
    /// Canonical uppercase Mihomo rule type identifier.
    pub name: &'static str,
    /// Payload format expectation.
    pub payload_shape: PayloadShape,
    /// Trailing modifier capability.
    pub modifiers: ModifierCaps,
}

impl RuleTypeSpec {
    /// Constructs a static rule specification entry.
    const fn new(name: &'static str, payload_shape: PayloadShape, modifiers: ModifierCaps) -> Self {
        Self {
            name,
            payload_shape,
            modifiers,
        }
    }

    /// Whether this rule expects a non-empty payload segment (`false` for `MATCH`).
    #[must_use]
    pub const fn requires_payload(self) -> bool {
        !matches!(self.payload_shape, PayloadShape::None)
    }

    /// Whether this rule expects parenthesized compound syntax (`AND`, `OR`, `NOT`, `SUB-RULE`).
    #[must_use]
    pub const fn is_logic(self) -> bool {
        matches!(self.payload_shape, PayloadShape::Logic)
    }

    /// Whether trailing `,no-resolve` is supported.
    #[must_use]
    pub const fn supports_no_resolve(self) -> bool {
        matches!(
            self.modifiers,
            ModifierCaps::NoResolve | ModifierCaps::NoResolveAndSrc
        )
    }

    /// Whether trailing `,src` is supported.
    #[must_use]
    pub const fn supports_src(self) -> bool {
        matches!(self.modifiers, ModifierCaps::NoResolveAndSrc)
    }
}

/// Complete registry of official Clash Mihomo routing rule types.
pub const MIHOMO_RULE_SPECS: &[RuleTypeSpec] = &[
    RuleTypeSpec::new("DOMAIN", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("DOMAIN-SUFFIX", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("DOMAIN-KEYWORD", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("DOMAIN-REGEX", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new(
        "DOMAIN-WILDCARD",
        PayloadShape::Standard,
        ModifierCaps::None,
    ),
    RuleTypeSpec::new("GEOSITE", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new(
        "IP-CIDR",
        PayloadShape::Standard,
        ModifierCaps::NoResolveAndSrc,
    ),
    RuleTypeSpec::new(
        "IP-CIDR6",
        PayloadShape::Standard,
        ModifierCaps::NoResolveAndSrc,
    ),
    RuleTypeSpec::new(
        "IP-SUFFIX",
        PayloadShape::Standard,
        ModifierCaps::NoResolveAndSrc,
    ),
    RuleTypeSpec::new("IP-ASN", PayloadShape::Standard, ModifierCaps::NoResolve),
    RuleTypeSpec::new("GEOIP", PayloadShape::Standard, ModifierCaps::NoResolve),
    RuleTypeSpec::new("SRC-GEOIP", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("SRC-IP-ASN", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("SRC-IP-CIDR", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("SRC-IP-SUFFIX", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("DST-PORT", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("SRC-PORT", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("IN-PORT", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("IN-TYPE", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("IN-USER", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("IN-NAME", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("PROCESS-NAME", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new(
        "PROCESS-NAME-REGEX",
        PayloadShape::Standard,
        ModifierCaps::None,
    ),
    RuleTypeSpec::new("PROCESS-PATH", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new(
        "PROCESS-PATH-REGEX",
        PayloadShape::Standard,
        ModifierCaps::None,
    ),
    RuleTypeSpec::new("UID", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("NETWORK", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new("DSCP", PayloadShape::Standard, ModifierCaps::None),
    RuleTypeSpec::new(
        "RULE-SET",
        PayloadShape::Standard,
        ModifierCaps::NoResolveAndSrc,
    ),
    RuleTypeSpec::new("AND", PayloadShape::Logic, ModifierCaps::None),
    RuleTypeSpec::new("OR", PayloadShape::Logic, ModifierCaps::None),
    RuleTypeSpec::new("NOT", PayloadShape::Logic, ModifierCaps::None),
    RuleTypeSpec::new("SUB-RULE", PayloadShape::Logic, ModifierCaps::None),
    RuleTypeSpec::new("MATCH", PayloadShape::None, ModifierCaps::None),
];

/// Looks up the static [`RuleTypeSpec`] for a rule type string (case-insensitive).
#[must_use]
pub fn find_rule_spec(raw_type: &str) -> Option<&'static RuleTypeSpec> {
    let trimmed = raw_type.trim();
    MIHOMO_RULE_SPECS
        .iter()
        .find(|spec| spec.name.eq_ignore_ascii_case(trimmed))
}

/// Persisted Mihomo routing rule returned to the admin UI and rendered in subscriptions.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct MihomoRuleDto {
    /// Stable database rule ID.
    pub id: i64,
    /// Priority sort position (lower matches first).
    pub sort_order: i32,
    /// Canonical rule type (e.g. `DOMAIN-SUFFIX`, `MATCH`).
    pub rule_type: String,
    /// Rule payload (`""` for `MATCH`).
    pub payload: String,
    /// Target policy kind (`builtin`, `node`, `sub_rule`).
    pub policy_kind: String,
    /// Built-in target (`PROXY`, `DIRECT`, `REJECT`, `REJECT-DROP`, `PASS`).
    pub policy_builtin: Option<String>,
    /// Target node UUID when `policy_kind = 'node'`.
    pub policy_node_id: Option<Uuid>,
    /// Target sub-rule block name when `policy_kind = 'sub_rule'`.
    pub policy_sub_rule: Option<String>,
    /// Append `,no-resolve` option when supported.
    pub no_resolve: bool,
    /// Append `,src` option when supported.
    pub src_modifier: bool,
    /// Whether this rule participates in rendered subscriptions.
    pub enabled: bool,
}

/// Complete admin payload containing ordered rules and companion YAML blocks.
#[derive(Debug, Clone, Serialize)]
pub struct MihomoRulesBundleDto {
    /// Ordered Mihomo rules.
    pub rules: Vec<MihomoRuleDto>,
    /// Optional `rule-providers:` YAML block.
    pub rule_providers_yaml: String,
    /// Optional `sub-rules:` YAML block.
    pub sub_rules_yaml: String,
}

/// Input row submitted when creating/updating/reordering Mihomo rules.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SaveMihomoRuleInput {
    /// Existing rule ID when updating, or `None` for newly added rules.
    pub id: Option<i64>,
    /// Rule type identifier.
    pub rule_type: String,
    /// Rule payload.
    #[serde(default)]
    pub payload: String,
    /// Target policy kind (`builtin`, `node`, `sub_rule`).
    pub policy_kind: String,
    /// Built-in policy target.
    pub policy_builtin: Option<String>,
    /// Node UUID when `policy_kind = "node"`.
    pub policy_node_id: Option<Uuid>,
    /// Sub-rule block name when `policy_kind = "sub_rule"`.
    pub policy_sub_rule: Option<String>,
    /// Whether `,no-resolve` is attached.
    #[serde(default)]
    pub no_resolve: bool,
    /// Whether `,src` is attached.
    #[serde(default)]
    pub src_modifier: bool,
    /// Whether the rule is enabled.
    #[serde(default = "default_enabled")]
    pub enabled: bool,
}

/// Default `enabled = true` serde helper.
const fn default_enabled() -> bool {
    true
}

/// Admin request body for `PUT /api/v1/mihomo/rules`.
#[derive(Debug, Deserialize)]
pub struct UpdateMihomoRulesRequest {
    /// Full ordered rule list.
    pub rules: Vec<SaveMihomoRuleInput>,
    /// Optional `rule-providers:` YAML block.
    #[serde(default)]
    pub rule_providers_yaml: String,
    /// Optional `sub-rules:` YAML block.
    #[serde(default)]
    pub sub_rules_yaml: String,
}

/// Parsed preview row returned by YAML import parsing.
#[derive(Debug, Serialize)]
pub struct ParsedRuleWarning {
    /// 1-based source line number.
    pub line_number: usize,
    /// Raw YAML line content.
    pub raw_line: String,
    /// Human-readable reason the line was skipped or adjusted.
    pub reason: String,
}

/// Response for `POST /api/v1/mihomo/rules/parse`.
#[derive(Debug, Serialize)]
pub struct ParseRulesResponse {
    /// Successfully parsed rules ready to merge into the editor.
    pub rules: Vec<SaveMihomoRuleInput>,
    /// Non-fatal warnings for skipped lines or unresolved targets.
    pub warnings: Vec<ParsedRuleWarning>,
}

/// Per-rule simulation status for user authorization preview.
#[derive(Debug, Serialize)]
pub struct PreviewRuleEntry {
    /// Rule ID.
    pub rule_id: i64,
    /// Rule YAML snippet without leading `  - `.
    pub summary: String,
    /// Whether this rule is kept in the rendered subscription.
    pub included: bool,
    /// Reason when excluded (`disabled`, `node_deleted`, `node_unauthorized`).
    pub reason: Option<String>,
}

/// Response for `GET /api/v1/mihomo/rules/preview`.
#[derive(Debug, Serialize)]
pub struct PreviewRulesResponse {
    /// Selected user ID (`None` for global full-node preview).
    pub user_id: Option<Uuid>,
    /// Rendered `rules:` YAML block.
    pub yaml: String,
    /// Per-rule inclusion breakdown.
    pub entries: Vec<PreviewRuleEntry>,
}

/// Minimal node projection for policy target resolution.
#[derive(Debug, sqlx::FromRow)]
struct NodeNameRow {
    /// Node UUID.
    id: Uuid,
    /// Node name.
    name: String,
    /// ISO 3166-1 alpha-2 region code.
    region: String,
}

/// Validated normalized rule ready for database persistence.
#[derive(Debug, Clone)]
struct ValidatedRule {
    /// Existing rule ID when preserving row identity.
    id: Option<i64>,
    /// Canonical uppercase rule type.
    rule_type: String,
    /// Sanitized payload.
    payload: String,
    /// Target policy kind (`builtin`, `node`, `sub_rule`).
    policy_kind: String,
    /// Built-in target string.
    policy_builtin: Option<String>,
    /// Bound node UUID.
    policy_node_id: Option<Uuid>,
    /// Target sub-rule block name.
    policy_sub_rule: Option<String>,
    /// Normalized `no-resolve` flag.
    no_resolve: bool,
    /// Normalized `src` flag.
    src_modifier: bool,
    /// Enabled flag.
    enabled: bool,
}

/// Advisory lock ID guarding one-time migration from `rules_yaml` to `mihomo_rules`.
const MIGRATION_ADVISORY_LOCK_KEY: i64 = 7_294_185_201;

/// Ensures `mihomo_rules` has been initialized once from `panel_settings['mihomo_template'].rules_yaml` or defaults.
async fn ensure_mihomo_rules_initialized(state: &AppState) -> AppResult<()> {
    let migrated: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM panel_settings WHERE key = 'mihomo_rules_migrated')",
    )
    .fetch_one(&state.db)
    .await?;
    if migrated {
        return Ok(());
    }

    let mut tx = state.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(MIGRATION_ADVISORY_LOCK_KEY)
        .execute(&mut *tx)
        .await?;

    let inserted_marker: Option<String> = sqlx::query_scalar(
        r"
        INSERT INTO panel_settings (key, value, updated_at)
        VALUES ('mihomo_rules_migrated', 'true'::jsonb, NOW())
        ON CONFLICT (key) DO NOTHING
        RETURNING key
        ",
    )
    .fetch_optional(&mut *tx)
    .await?;

    if inserted_marker.is_none() {
        tx.commit().await?;
        return Ok(());
    }

    let existing_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM mihomo_rules")
        .fetch_one(&mut *tx)
        .await?;
    if existing_count == 0 {
        let tpl_val: Option<Value> =
            sqlx::query_scalar("SELECT value FROM panel_settings WHERE key = 'mihomo_template'")
                .fetch_optional(&mut *tx)
                .await?;
        let raw_rules = tpl_val
            .and_then(|v| serde_json::from_value::<MihomoTemplateSettings>(v).ok())
            .map(|t| t.rules_yaml)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_MIHOMO_RULES.to_owned());

        let node_rows = sqlx::query_as::<_, NodeNameRow>(
            "SELECT id, name, region FROM nodes ORDER BY name ASC",
        )
        .fetch_all(&mut *tx)
        .await?;
        let node_lookup = build_node_name_lookup(&node_rows);
        let parsed = parse_rules_yaml_lines(&raw_rules, &node_lookup);
        insert_validated_rules(&mut tx, &parsed.rules, &node_lookup).await?;
    }

    tx.commit().await?;
    Ok(())
}

/// Inserts parsed initial rules inside an active transaction.
async fn insert_validated_rules(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    rules: &[SaveMihomoRuleInput],
    node_lookup: &HashMap<String, Uuid>,
) -> AppResult<()> {
    let valid_ids: HashSet<Uuid> = node_lookup.values().copied().collect();
    for (idx, item) in rules.iter().enumerate() {
        let Ok(validated) = validate_rule_input(item, &valid_ids, false) else {
            continue;
        };
        let sort_order = i32::try_from((idx + 1) * 10).unwrap_or(i32::MAX);
        sqlx::query(
            r"
            INSERT INTO mihomo_rules (
                sort_order, rule_type, payload, policy_kind, policy_builtin,
                policy_node_id, policy_sub_rule, no_resolve, src_modifier, enabled
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ",
        )
        .bind(sort_order)
        .bind(&validated.rule_type)
        .bind(&validated.payload)
        .bind(&validated.policy_kind)
        .bind(&validated.policy_builtin)
        .bind(validated.policy_node_id)
        .bind(&validated.policy_sub_rule)
        .bind(validated.no_resolve)
        .bind(validated.src_modifier)
        .bind(validated.enabled)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

/// Builds a lookup table mapping node display names and raw names to node UUIDs.
fn build_node_name_lookup(nodes: &[NodeNameRow]) -> HashMap<String, Uuid> {
    let mut map = HashMap::with_capacity(nodes.len() * 2);
    for row in nodes {
        let display = format_node_display_name(&row.region, &row.name);
        map.entry(display).or_insert(row.id);
        map.entry(row.name.clone()).or_insert(row.id);
    }
    map
}

/// Loads all ordered [`MihomoRuleDto`] rows from PostgreSQL, initializing defaults on first access.
///
/// # Errors
/// Returns a database error if initialization or querying fails.
pub async fn load_mihomo_rules(state: &AppState) -> AppResult<Vec<MihomoRuleDto>> {
    ensure_mihomo_rules_initialized(state).await?;
    let rows = sqlx::query_as::<_, MihomoRuleDto>(
        r"
        SELECT
            id, sort_order, rule_type, payload, policy_kind,
            policy_builtin, policy_node_id, policy_sub_rule,
            no_resolve, src_modifier, enabled
        FROM mihomo_rules
        ORDER BY sort_order ASC, id ASC
        ",
    )
    .fetch_all(&state.db)
    .await?;
    Ok(rows)
}

/// Validates balanced parentheses for compound Mihomo logic payloads (`AND`, `OR`, `NOT`, `SUB-RULE`).
fn has_balanced_parentheses(s: &str) -> bool {
    let trimmed = s.trim();
    if !trimmed.starts_with('(') || !trimmed.ends_with(')') {
        return false;
    }
    let mut depth = 0_i32;
    for ch in trimmed.chars() {
        match ch {
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth < 0 {
                    return false;
                }
            }
            _ => {}
        }
    }
    depth == 0
}

/// Resolved policy fields extracted from a validated rule input.
type ResolvedPolicy = (String, Option<String>, Option<Uuid>, Option<String>);

/// Validates policy target kind and resolves node/built-in/sub-rule bindings.
fn resolve_validated_policy(
    spec: RuleTypeSpec,
    input: &SaveMihomoRuleInput,
    existing_nodes: &HashSet<Uuid>,
    strict_missing_node: bool,
) -> AppResult<ResolvedPolicy> {
    let policy_kind = input.policy_kind.trim().to_ascii_lowercase();
    let (policy_builtin, policy_node_id, policy_sub_rule) = match policy_kind.as_str() {
        "builtin" => {
            if spec.name == "SUB-RULE" {
                return Err(AppError::BadRequest(
                    "SUB-RULE must target a sub-rule block name".to_owned(),
                ));
            }
            let target = input
                .policy_builtin
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| {
                    AppError::BadRequest("built-in policy target is required".to_owned())
                })?;
            let canonical = BUILTIN_POLICIES
                .iter()
                .find(|p| p.eq_ignore_ascii_case(target))
                .ok_or_else(|| {
                    AppError::BadRequest(format!("unsupported built-in policy: {target}"))
                })?;
            (Some((*canonical).to_owned()), None, None)
        }
        "node" => {
            if spec.name == "SUB-RULE" {
                return Err(AppError::BadRequest(
                    "SUB-RULE must target a sub-rule block name".to_owned(),
                ));
            }
            match input.policy_node_id {
                Some(nid) if existing_nodes.contains(&nid) => (None, Some(nid), None),
                Some(nid) => {
                    if strict_missing_node {
                        return Err(AppError::BadRequest(format!(
                            "referenced policy node {nid} does not exist"
                        )));
                    }
                    (None, None, None)
                }
                None if !strict_missing_node || !input.enabled => (None, None, None),
                None => {
                    return Err(AppError::BadRequest(
                        "enabled node policy rule requires selecting an existing node".to_owned(),
                    ));
                }
            }
        }
        "sub_rule" => {
            if spec.name != "SUB-RULE" {
                return Err(AppError::BadRequest(
                    "sub_rule policy is only valid with SUB-RULE type".to_owned(),
                ));
            }
            let name = input
                .policy_sub_rule
                .as_deref()
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .ok_or_else(|| {
                    AppError::BadRequest("sub-rule target name is required".to_owned())
                })?;
            if name.contains([',', '\r', '\n']) {
                return Err(AppError::BadRequest(
                    "sub-rule name cannot contain commas or newlines".to_owned(),
                ));
            }
            (None, None, Some(name.to_owned()))
        }
        other => {
            return Err(AppError::BadRequest(format!(
                "invalid policy_kind: {other}"
            )));
        }
    };
    Ok((policy_kind, policy_builtin, policy_node_id, policy_sub_rule))
}

/// Validates and normalizes one rule input against the Mihomo spec and known nodes.
fn validate_rule_input(
    input: &SaveMihomoRuleInput,
    existing_nodes: &HashSet<Uuid>,
    strict_missing_node: bool,
) -> AppResult<ValidatedRule> {
    let Some(&spec) = find_rule_spec(&input.rule_type) else {
        return Err(AppError::BadRequest(format!(
            "unsupported Mihomo rule type: {}",
            input.rule_type.trim()
        )));
    };

    let clean_payload = input.payload.trim().to_owned();
    if clean_payload.contains(['\r', '\n']) {
        return Err(AppError::BadRequest(
            "rule payload must not contain line breaks".to_owned(),
        ));
    }

    let payload = if spec.requires_payload() {
        if clean_payload.is_empty() {
            return Err(AppError::BadRequest(format!(
                "{} requires a non-empty payload",
                spec.name
            )));
        }
        if spec.is_logic() && !has_balanced_parentheses(&clean_payload) {
            return Err(AppError::BadRequest(format!(
                "{} payload must be enclosed in balanced parentheses",
                spec.name
            )));
        }
        clean_payload
    } else {
        String::new()
    };

    let (policy_kind, policy_builtin, policy_node_id, policy_sub_rule) =
        resolve_validated_policy(spec, input, existing_nodes, strict_missing_node)?;

    Ok(ValidatedRule {
        id: input.id.filter(|&id| id > 0),
        rule_type: spec.name.to_owned(),
        payload,
        policy_kind,
        policy_builtin,
        policy_node_id,
        policy_sub_rule,
        no_resolve: spec.supports_no_resolve() && input.no_resolve,
        src_modifier: spec.supports_src() && input.src_modifier,
        enabled: input.enabled,
    })
}

/// Replaces all ordered Mihomo rules and companion YAML blocks atomically inside a transaction.
///
/// # Errors
/// Returns validation (`400`) or database errors if any rule is invalid or persistence fails.
pub async fn save_mihomo_rules_bundle(
    state: &AppState,
    req: &UpdateMihomoRulesRequest,
) -> AppResult<MihomoRulesBundleDto> {
    ensure_mihomo_rules_initialized(state).await?;

    let existing_node_ids: HashSet<Uuid> = sqlx::query_scalar("SELECT id FROM nodes")
        .fetch_all(&state.db)
        .await?
        .into_iter()
        .collect();

    let mut seen_ids = HashSet::new();
    let mut validated = Vec::with_capacity(req.rules.len());
    for item in &req.rules {
        let row = validate_rule_input(item, &existing_node_ids, true)?;
        if let Some(id) = row.id
            && !seen_ids.insert(id)
        {
            return Err(AppError::BadRequest(format!("duplicate rule id {id}")));
        }
        validated.push(row);
    }

    let mut tx = state.db.begin().await?;
    persist_rules_in_tx(&mut tx, &validated).await?;
    update_companion_template_blocks(&mut tx, &req.rule_providers_yaml, &req.sub_rules_yaml)
        .await?;
    tx.commit().await?;

    let rules = load_mihomo_rules(state).await?;
    Ok(MihomoRulesBundleDto {
        rules,
        rule_providers_yaml: req.rule_providers_yaml.clone(),
        sub_rules_yaml: req.sub_rules_yaml.clone(),
    })
}

/// Applies delete/update/insert of validated rules within an active transaction preserving IDs.
async fn persist_rules_in_tx(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    validated: &[ValidatedRule],
) -> AppResult<()> {
    let keep_ids: Vec<i64> = validated.iter().filter_map(|r| r.id).collect();
    if keep_ids.is_empty() {
        sqlx::query("DELETE FROM mihomo_rules")
            .execute(&mut **tx)
            .await?;
    } else {
        sqlx::query("DELETE FROM mihomo_rules WHERE NOT (id = ANY($1))")
            .bind(&keep_ids)
            .execute(&mut **tx)
            .await?;
    }

    for (idx, rule) in validated.iter().enumerate() {
        let sort_order = i32::try_from((idx + 1) * 10).unwrap_or(i32::MAX);
        if let Some(existing_id) = rule.id {
            let res = sqlx::query(
                r"
                UPDATE mihomo_rules
                SET sort_order = $2,
                    rule_type = $3,
                    payload = $4,
                    policy_kind = $5,
                    policy_builtin = $6,
                    policy_node_id = $7,
                    policy_sub_rule = $8,
                    no_resolve = $9,
                    src_modifier = $10,
                    enabled = $11,
                    updated_at = NOW()
                WHERE id = $1
                ",
            )
            .bind(existing_id)
            .bind(sort_order)
            .bind(&rule.rule_type)
            .bind(&rule.payload)
            .bind(&rule.policy_kind)
            .bind(&rule.policy_builtin)
            .bind(rule.policy_node_id)
            .bind(&rule.policy_sub_rule)
            .bind(rule.no_resolve)
            .bind(rule.src_modifier)
            .bind(rule.enabled)
            .execute(&mut **tx)
            .await?;
            if res.rows_affected() > 0 {
                continue;
            }
        }

        sqlx::query(
            r"
            INSERT INTO mihomo_rules (
                sort_order, rule_type, payload, policy_kind, policy_builtin,
                policy_node_id, policy_sub_rule, no_resolve, src_modifier, enabled
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            ",
        )
        .bind(sort_order)
        .bind(&rule.rule_type)
        .bind(&rule.payload)
        .bind(&rule.policy_kind)
        .bind(&rule.policy_builtin)
        .bind(rule.policy_node_id)
        .bind(&rule.policy_sub_rule)
        .bind(rule.no_resolve)
        .bind(rule.src_modifier)
        .bind(rule.enabled)
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

/// Persists `rule_providers_yaml` and `sub_rules_yaml` inside `panel_settings['mihomo_template']`.
async fn update_companion_template_blocks(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    rule_providers_yaml: &str,
    sub_rules_yaml: &str,
) -> AppResult<()> {
    let existing: Option<Value> =
        sqlx::query_scalar("SELECT value FROM panel_settings WHERE key = 'mihomo_template'")
            .fetch_optional(&mut **tx)
            .await?;
    let mut tpl = existing
        .and_then(|v| serde_json::from_value::<MihomoTemplateSettings>(v).ok())
        .unwrap_or_default();
    tpl.rule_providers_yaml = rule_providers_yaml.to_owned();
    tpl.sub_rules_yaml = sub_rules_yaml.to_owned();

    let json_val = serde_json::to_value(&tpl)
        .map_err(|e| AppError::Internal(anyhow::anyhow!("failed to encode template JSON: {e}")))?;

    sqlx::query(
        r"
        INSERT INTO panel_settings (key, value, updated_at)
        VALUES ('mihomo_template', $1, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
        ",
    )
    .bind(json_val)
    .execute(&mut **tx)
    .await?;

    Ok(())
}

/// Splits a comma-separated rule string at top-level commas (`parenthesis depth == 0`).
fn split_top_level_commas(input: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0_i32;
    let mut start = 0_usize;

    for (idx, ch) in input.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                parts.push(input[start..idx].trim());
                start = idx + 1;
            }
            _ => {}
        }
    }
    parts.push(input[start..].trim());
    parts
}

/// Strips matching surrounding single or double quotes.
fn strip_outer_quotes(raw: &str) -> &str {
    let s = raw.trim();
    if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        return &s[1..s.len() - 1];
    }
    s
}

/// Parses Clash `rules:` YAML text into structured [`SaveMihomoRuleInput`] rows and warnings.
#[must_use]
pub fn parse_rules_yaml_lines(
    raw_yaml: &str,
    node_lookup: &HashMap<String, Uuid>,
) -> ParseRulesResponse {
    let mut rules = Vec::new();
    let mut warnings = Vec::new();

    for (idx, raw_line) in raw_yaml.lines().enumerate() {
        let line_number = idx + 1;
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed == "rules:" {
            continue;
        }
        let body = if let Some(rest) = trimmed.strip_prefix('-') {
            strip_outer_quotes(rest)
        } else {
            warnings.push(ParsedRuleWarning {
                line_number,
                raw_line: trimmed.to_owned(),
                reason: "expected YAML list item starting with '-'".to_owned(),
            });
            continue;
        };

        let parts = split_top_level_commas(body);
        let Some(spec) = parts.first().and_then(|t| find_rule_spec(t)) else {
            warnings.push(ParsedRuleWarning {
                line_number,
                raw_line: trimmed.to_owned(),
                reason: format!("unknown Mihomo rule type in '{trimmed}'"),
            });
            continue;
        };

        let (payload, target_opt, option_slice) = if spec.requires_payload() {
            (
                parts.get(1).copied().unwrap_or_default().to_owned(),
                parts.get(2).copied(),
                parts.get(3..).unwrap_or(&[]),
            )
        } else {
            (
                String::new(),
                parts.get(1).copied(),
                parts.get(2..).unwrap_or(&[]),
            )
        };

        let Some(raw_target) = target_opt.map(strip_outer_quotes).filter(|s| !s.is_empty()) else {
            warnings.push(ParsedRuleWarning {
                line_number,
                raw_line: trimmed.to_owned(),
                reason: "missing policy target".to_owned(),
            });
            continue;
        };

        let (policy_kind, policy_builtin, policy_node_id, policy_sub_rule) =
            if spec.name == "SUB-RULE" {
                (
                    "sub_rule".to_owned(),
                    None,
                    None,
                    Some(raw_target.to_owned()),
                )
            } else if let Some(&builtin) = BUILTIN_POLICIES
                .iter()
                .find(|p| p.eq_ignore_ascii_case(raw_target))
            {
                ("builtin".to_owned(), Some(builtin.to_owned()), None, None)
            } else if let Some(&node_id) = node_lookup.get(raw_target) {
                ("node".to_owned(), None, Some(node_id), None)
            } else {
                warnings.push(ParsedRuleWarning {
                    line_number,
                    raw_line: trimmed.to_owned(),
                    reason: format!(
                        "node/policy '{raw_target}' not found; imported as unbound node rule"
                    ),
                });
                ("node".to_owned(), None, None, None)
            };

        let mut no_resolve = false;
        let mut src_modifier = false;
        for opt in option_slice {
            if opt.eq_ignore_ascii_case("no-resolve") && spec.supports_no_resolve() {
                no_resolve = true;
            } else if opt.eq_ignore_ascii_case("src") && spec.supports_src() {
                src_modifier = true;
            }
        }

        let enabled = policy_kind != "node" || policy_node_id.is_some();

        rules.push(SaveMihomoRuleInput {
            id: None,
            rule_type: spec.name.to_owned(),
            payload,
            policy_kind,
            policy_builtin,
            policy_node_id,
            policy_sub_rule,
            no_resolve,
            src_modifier,
            enabled,
        });
    }

    ParseRulesResponse { rules, warnings }
}

/// Parses submitted YAML using current node names from the database.
///
/// # Errors
/// Returns a database error if querying node names fails.
pub async fn parse_rules_yaml_with_db(
    state: &AppState,
    raw_yaml: &str,
) -> AppResult<ParseRulesResponse> {
    let node_rows =
        sqlx::query_as::<_, NodeNameRow>("SELECT id, name, region FROM nodes ORDER BY name ASC")
            .fetch_all(&state.db)
            .await?;
    let node_lookup = build_node_name_lookup(&node_rows);
    Ok(parse_rules_yaml_lines(raw_yaml, &node_lookup))
}

/// Formats one rule line (without leading `  - `) when its policy resolves, or returns the exclusion reason.
fn evaluate_rule_line(
    rule: &MihomoRuleDto,
    authorized_node_names: &HashMap<Uuid, String>,
) -> Result<String, &'static str> {
    if !rule.enabled {
        return Err("disabled");
    }

    let spec = find_rule_spec(&rule.rule_type).ok_or("unsupported_rule_type")?;
    let target = match rule.policy_kind.as_str() {
        "builtin" => rule
            .policy_builtin
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or("missing_target")?
            .to_owned(),
        "sub_rule" => rule
            .policy_sub_rule
            .as_deref()
            .filter(|s| !s.is_empty())
            .ok_or("missing_target")?
            .to_owned(),
        "node" => {
            let Some(nid) = rule.policy_node_id else {
                return Err("node_deleted");
            };
            authorized_node_names
                .get(&nid)
                .cloned()
                .ok_or("node_unauthorized")?
        }
        _ => return Err("invalid_policy"),
    };

    // Strip any stray comma inside node display names so Clash single-line comma parsing never breaks.
    let safe_target = target.replace(',', " ");
    let mut line = if spec.requires_payload() {
        format!("{},{},{}", spec.name, rule.payload, safe_target)
    } else {
        format!("{},{}", spec.name, safe_target)
    };
    if spec.supports_src() && rule.src_modifier {
        line.push_str(",src");
    }
    if spec.supports_no_resolve() && rule.no_resolve {
        line.push_str(",no-resolve");
    }
    Ok(line)
}

/// Renders the `rules:` YAML block for a user, dropping any node rule targeting unauthorized nodes.
#[must_use]
pub fn render_mihomo_rules_for_user(
    rules: &[MihomoRuleDto],
    authorized_node_names: &HashMap<Uuid, String>,
) -> PreviewRulesResponse {
    let mut yaml = String::from("rules:\n");
    let mut entries = Vec::with_capacity(rules.len());
    let mut emitted = 0_usize;

    for rule in rules {
        match evaluate_rule_line(rule, authorized_node_names) {
            Ok(line) => {
                let _ = writeln!(yaml, "  - {line}");
                emitted += 1;
                entries.push(PreviewRuleEntry {
                    rule_id: rule.id,
                    summary: line,
                    included: true,
                    reason: None,
                });
            }
            Err(reason) => {
                let fallback_target = rule
                    .policy_builtin
                    .as_deref()
                    .or(rule.policy_sub_rule.as_deref())
                    .unwrap_or("NODE");
                let summary = if rule.rule_type == "MATCH" {
                    format!("MATCH,{fallback_target}")
                } else {
                    format!("{},{},{}", rule.rule_type, rule.payload, fallback_target)
                };
                entries.push(PreviewRuleEntry {
                    rule_id: rule.id,
                    summary,
                    included: false,
                    reason: Some(reason.to_owned()),
                });
            }
        }
    }

    let rendered = if emitted == 0 {
        "rules: []".to_owned()
    } else {
        yaml.trim_end().to_owned()
    };

    PreviewRulesResponse {
        user_id: None,
        yaml: rendered,
        entries,
    }
}

/// Renders subscription rules YAML directly from a list of authorized node `(id, display_name)` pairs.
#[must_use]
pub fn render_rules_yaml_string(
    rules: &[MihomoRuleDto],
    authorized_node_names: &HashMap<Uuid, String>,
) -> String {
    render_mihomo_rules_for_user(rules, authorized_node_names).yaml
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_rule(
        id: i64,
        rule_type: &str,
        payload: &str,
        policy_kind: &str,
        policy_builtin: Option<&str>,
        policy_node_id: Option<Uuid>,
        no_resolve: bool,
    ) -> MihomoRuleDto {
        MihomoRuleDto {
            id,
            sort_order: i32::try_from(id * 10).unwrap_or(0),
            rule_type: rule_type.to_owned(),
            payload: payload.to_owned(),
            policy_kind: policy_kind.to_owned(),
            policy_builtin: policy_builtin.map(str::to_owned),
            policy_node_id,
            policy_sub_rule: None,
            no_resolve,
            src_modifier: false,
            enabled: true,
        }
    }

    #[test]
    fn prunes_unauthorized_and_deleted_node_rules() {
        let allowed_id = Uuid::new_v4();
        let forbidden_id = Uuid::new_v4();

        let rules = vec![
            sample_rule(
                1,
                "DOMAIN-SUFFIX",
                "openai.com",
                "node",
                None,
                Some(allowed_id),
                false,
            ),
            sample_rule(
                2,
                "DOMAIN-SUFFIX",
                "netflix.com",
                "node",
                None,
                Some(forbidden_id),
                false,
            ),
            sample_rule(3, "DOMAIN-SUFFIX", "hulu.com", "node", None, None, false),
            sample_rule(
                4,
                "IP-CIDR",
                "192.168.0.0/16",
                "builtin",
                Some("DIRECT"),
                None,
                true,
            ),
            sample_rule(5, "MATCH", "", "builtin", Some("PROXY"), None, false),
        ];

        let authorized = HashMap::from([(allowed_id, "🇺🇸 US-LAX-01".to_owned())]);
        let preview = render_mihomo_rules_for_user(&rules, &authorized);

        assert!(
            preview
                .yaml
                .contains("- DOMAIN-SUFFIX,openai.com,🇺🇸 US-LAX-01")
        );
        assert!(!preview.yaml.contains("netflix.com"));
        assert!(!preview.yaml.contains("hulu.com"));
        assert!(
            preview
                .yaml
                .contains("- IP-CIDR,192.168.0.0/16,DIRECT,no-resolve")
        );
        assert!(preview.yaml.contains("- MATCH,PROXY"));
        assert!(!preview.entries[1].included);
        assert_eq!(
            preview.entries[1].reason.as_deref(),
            Some("node_unauthorized")
        );
        assert!(!preview.entries[2].included);
        assert_eq!(preview.entries[2].reason.as_deref(), Some("node_deleted"));
    }

    #[test]
    fn parses_legacy_yaml_including_logic_match_and_nodes() {
        let node_id = Uuid::new_v4();
        let node_lookup = HashMap::from([
            ("🇯🇵 JP-TYO-01".to_owned(), node_id),
            ("JP-TYO-01".to_owned(), node_id),
        ]);
        let yaml = r"
rules:
  - AND,((DOMAIN,baidu.com),(NETWORK,UDP)),DIRECT
  - DOMAIN-SUFFIX,dmm.co.jp,🇯🇵 JP-TYO-01
  - IP-CIDR,10.0.0.0/8,DIRECT,no-resolve
  - SUB-RULE,(NETWORK,tcp),custom-sub
  - MATCH,REJECT-DROP
";
        let res = parse_rules_yaml_lines(yaml, &node_lookup);
        assert!(res.warnings.is_empty());
        assert_eq!(res.rules.len(), 5);
        assert_eq!(res.rules[0].rule_type, "AND");
        assert_eq!(res.rules[0].payload, "((DOMAIN,baidu.com),(NETWORK,UDP))");
        assert_eq!(res.rules[1].policy_node_id, Some(node_id));
        assert!(res.rules[2].no_resolve);
        assert_eq!(res.rules[3].policy_kind, "sub_rule");
        assert_eq!(res.rules[3].policy_sub_rule.as_deref(), Some("custom-sub"));
        assert_eq!(res.rules[4].rule_type, "MATCH");
        assert_eq!(res.rules[4].payload, "");
        assert_eq!(res.rules[4].policy_builtin.as_deref(), Some("REJECT-DROP"));
    }

    #[test]
    fn validates_logic_parens_and_match_payload() {
        let nodes = HashSet::new();
        let bad_logic = SaveMihomoRuleInput {
            id: None,
            rule_type: "AND".to_owned(),
            payload: "(DOMAIN,a.com".to_owned(),
            policy_kind: "builtin".to_owned(),
            policy_builtin: Some("DIRECT".to_owned()),
            policy_node_id: None,
            policy_sub_rule: None,
            no_resolve: false,
            src_modifier: false,
            enabled: true,
        };
        assert!(validate_rule_input(&bad_logic, &nodes, true).is_err());

        let match_rule = SaveMihomoRuleInput {
            id: None,
            rule_type: "MATCH".to_owned(),
            payload: "ignored".to_owned(),
            policy_kind: "builtin".to_owned(),
            policy_builtin: Some("PASS".to_owned()),
            policy_node_id: None,
            policy_sub_rule: None,
            no_resolve: true,
            src_modifier: false,
            enabled: true,
        };
        let validated = validate_rule_input(&match_rule, &nodes, true).ok();
        assert!(validated.is_some());
        if let Some(v) = validated {
            assert_eq!(v.payload, "");
            assert!(!v.no_resolve);
        }
    }
}
