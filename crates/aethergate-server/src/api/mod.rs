//! Axum HTTP router assembly combining Open API, Panel REST/WS, Subscriptions, and SPA assets.

pub mod billing;
pub mod open;
pub mod panel;
pub mod ws;

use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use tower_http::compression::CompressionLayer;
use tower_http::trace::TraceLayer;

use crate::auth::{get_auth_providers, get_me, logout, oidc_callback, oidc_login};
use crate::state::AppState;
use crate::subscription::get_subscription;
use crate::web_assets::serve_embedded_asset;

/// Health check endpoint for Docker/load balancers.
async fn healthz() -> StatusCode {
    StatusCode::OK
}

/// Builds the settings, Mihomo rules, and system metadata sub-router.
fn build_settings_and_system_router() -> Router<AppState> {
    Router::new()
        .route(
            "/settings/mihomo-template",
            get(panel::get_mihomo_template).put(panel::update_mihomo_template),
        )
        .route("/settings/footer", put(panel::update_site_footer))
        .route(
            "/settings/billing-payment",
            get(billing::get_billing_settings).put(billing::update_billing_settings),
        )
        .route(
            "/settings/billing-payment/test",
            post(billing::test_fastspring_checkout),
        )
        .route(
            "/settings/billing-payment/test/{id}",
            get(billing::test_fastspring_result),
        )
        .route(
            "/mihomo/rules",
            get(panel::get_mihomo_rules).put(panel::update_mihomo_rules),
        )
        .route("/mihomo/rules/parse", post(panel::parse_mihomo_rules))
        .route("/mihomo/rules/preview", get(panel::preview_mihomo_rules))
        .route("/system/about", get(panel::get_system_about))
        .route("/system/footer", get(panel::get_system_footer))
}

/// Builds the admin/portal panel API sub-router (`/api/v1/*`).
fn build_panel_api_router() -> Router<AppState> {
    Router::new()
        .route("/auth/providers", get(get_auth_providers))
        .route("/auth/oidc/login", get(oidc_login))
        .route("/auth/oidc/callback", get(oidc_callback))
        .route("/auth/logout", post(logout))
        .route("/auth/me", get(get_me))
        .route("/ws/realtime", get(ws::ws_realtime))
        .route("/nodes", get(panel::list_nodes).post(panel::create_node))
        .route("/nodes/batch", post(panel::batch_nodes_action))
        .route(
            "/nodes/reality-keypair",
            post(panel::generate_reality_keypair_endpoint),
        )
        .route(
            "/nodes/{id}",
            get(panel::get_node_detail)
                .patch(panel::update_node)
                .delete(panel::delete_node),
        )
        .route("/nodes/{id}/sessions", get(panel::list_node_sessions))
        .route("/nodes/{id}/inbounds", put(panel::replace_node_inbounds))
        .route(
            "/nodes/{id}/tls-profile",
            put(panel::update_node_tls_profile),
        )
        .route("/nodes/{id}/rotate-secret", post(panel::rotate_node_secret))
        .route("/nodes/{id}/commands", post(panel::issue_node_command))
        .route(
            "/node-groups",
            get(panel::list_node_groups).post(panel::create_node_group),
        )
        .route("/node-groups/batch", post(panel::batch_node_groups_action))
        .route(
            "/node-groups/{id}",
            axum::routing::patch(panel::update_node_group).delete(panel::delete_node_group),
        )
        .route(
            "/node-groups/{id}/members",
            put(panel::replace_node_group_members),
        )
        .route(
            "/node-groups/{id}/users",
            get(panel::list_node_group_users).put(panel::replace_node_group_users),
        )
        .route(
            "/users",
            get(panel::list_users).post(panel::admin_create_user),
        )
        .route("/users/batch", post(panel::batch_users_action))
        .route(
            "/users/{id}",
            get(panel::get_user_detail)
                .patch(panel::update_user)
                .delete(panel::delete_user),
        )
        .route("/users/{id}/sessions", get(panel::list_user_sessions))
        .route("/users/{id}/approve", post(panel::approve_user))
        .route("/users/{id}/grants", put(panel::replace_user_grants))
        .route(
            "/users/{id}/reset-sub-token",
            post(panel::reset_user_sub_token),
        )
        .route("/users/{id}/kick", post(panel::kick_user_connections))
        .route("/analytics/overview", get(panel::get_analytics_overview))
        .route("/analytics/users", get(panel::get_analytics_users))
        .route("/analytics/nodes", get(panel::get_analytics_nodes))
        .route("/analytics/matrix", get(panel::get_analytics_matrix))
        .route("/analytics/protocols", get(panel::get_analytics_protocols))
        .route(
            "/analytics/timeseries",
            get(panel::get_analytics_timeseries),
        )
        .route(
            "/analytics/data-board",
            get(panel::get_analytics_data_board),
        )
        .route("/audit-logs", get(panel::list_audit_logs))
        .route("/portal/summary", get(panel::get_portal_summary))
        .route("/portal/sessions", get(panel::list_portal_sessions))
        .route("/portal/sessions/kick", post(panel::kick_portal_sessions))
        .route(
            "/portal/reset-sub-token",
            post(panel::reset_portal_sub_token),
        )
        .route(
            "/portal/subscriptions",
            get(panel::get_portal_subscriptions),
        )
        .merge(build_billing_router())
        .merge(build_settings_and_system_router())
}

/// Builds the billing statement, checkout, and payment callback sub-router.
fn build_billing_router() -> Router<AppState> {
    Router::new()
        .route("/billing/statements", get(billing::list_my_statements))
        .route("/billing/statements/{id}", get(billing::get_my_statement))
        .route(
            "/billing/statements/{id}/checkout",
            post(billing::create_checkout),
        )
        .route(
            "/billing/payments/{out_trade_no}",
            get(billing::get_payment),
        )
        .route(
            "/billing/payment-methods",
            get(billing::list_payment_methods),
        )
        .route(
            "/billing/admin/statements",
            get(billing::admin_list_statements),
        )
        .route(
            "/billing/admin/statements/issue",
            post(billing::admin_issue_month),
        )
        .route(
            "/billing/admin/statements/{id}",
            get(billing::admin_get_statement),
        )
        .route(
            "/billing/admin/statements/{id}/payments",
            post(billing::admin_record_payment),
        )
        .route(
            "/billing/admin/statements/{id}/void",
            post(billing::admin_void_statement),
        )
        .route(
            "/billing/admin/payments/{id}/confirm",
            post(billing::admin_confirm_payment),
        )
        .route(
            "/payments/notify/fastspring",
            post(billing::fastspring_notify),
        )
}

/// Builds the complete Axum router with middleware layers.
pub fn build_router(state: AppState) -> Router {
    let open_api = Router::new()
        .route("/auth/verify", post(open::open_auth_verify))
        .route("/auth/client", post(open::open_auth_client))
        .route("/config", get(open::open_get_config))
        .route("/users", get(open::open_get_users))
        .route("/report/status", post(open::open_report_status))
        .route("/report/telemetry", post(open::open_report_telemetry))
        .route("/events", get(open::open_sse_events))
        .route("/commands/{id}/ack", post(open::open_ack_command));

    let panel_api = build_panel_api_router();

    Router::new()
        .route("/healthz", get(healthz))
        .route("/sub/{token}", get(get_subscription))
        .nest("/api/open/v1", open_api)
        .nest("/api/v1", panel_api)
        .fallback(serve_embedded_asset)
        .with_state(state)
        .layer(DefaultBodyLimit::max(4 * 1024 * 1024))
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
}
