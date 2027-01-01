//! Background Tokio workers: node liveness sweep, session/dedup cleanup,
//! and dirty-driven WebSocket live metric broadcasting.

use std::sync::atomic::Ordering;
use std::time::Duration;

use tokio::time::interval;

use crate::state::{AppState, LiveNodeMetric, PanelWsEvent};

/// Spawns background maintenance and live-push tasks for the control plane.
pub fn spawn_background_workers(state: AppState) {
    let liveness_state = state.clone();
    tokio::spawn(async move {
        let mut ticker = interval(Duration::from_secs(30));
        loop {
            ticker.tick().await;
            if let Err(err) = run_liveness_and_cleanup_tick(&liveness_state).await {
                tracing::warn!(error = %err, "liveness/cleanup tick failed");
            }
        }
    });

    let ws_state = state.clone();
    tokio::spawn(async move {
        let mut ticker = interval(Duration::from_secs(2));
        loop {
            ticker.tick().await;
            if ws_state.active_admin_ws.load(Ordering::Acquire) == 0 {
                continue;
            }
            if !ws_state.ws_dirty.swap(false, Ordering::AcqRel) {
                continue;
            }
            if let Err(err) = push_live_ws_tick(&ws_state).await {
                tracing::warn!(error = %err, "ws live push failed");
            }
        }
    });

    let billing_state = state.clone();
    tokio::spawn(async move {
        let mut ticker = interval(Duration::from_secs(300));
        loop {
            ticker.tick().await;
            if let Err(err) = crate::billing::service::run_billing_tick(&billing_state).await {
                tracing::warn!(error = %err, "billing close tick failed");
            }
        }
    });

    if state.config.oidc.enabled {
        let oidc_state = state;
        tokio::spawn(async move {
            let mut ticker = interval(Duration::from_secs(600));
            ticker.tick().await;
            tokio::time::sleep(Duration::from_secs(60)).await;
            loop {
                match crate::auth::sync_all_oidc_user_profiles(&oidc_state).await {
                    Ok(summary) if summary.synced_count > 0 => {
                        tracing::info!(
                            synced_count = summary.synced_count,
                            "background OIDC avatar sync completed"
                        );
                    }
                    Ok(_) => {}
                    Err(err) => {
                        tracing::debug!(error = %err, "background OIDC avatar sync skipped");
                    }
                }
                ticker.tick().await;
            }
        });
    }
}

/// Marks silent nodes offline and purges expired sessions, OIDC states, and old dedup keys.
async fn run_liveness_and_cleanup_tick(state: &AppState) -> Result<(), sqlx::Error> {
    let offline_secs = state.config.stats.node_offline_secs;
    let res = sqlx::query(
        r"
        UPDATE nodes
        SET status = 'offline', active_connections = 0, active_users = 0, updated_at = NOW()
        WHERE status <> 'offline'
          AND last_seen_at IS NOT NULL
          AND last_seen_at < NOW() - ($1 * INTERVAL '1 second')
        ",
    )
    .bind(offline_secs)
    .execute(&state.db)
    .await?;

    if res.rows_affected() > 0 {
        state.mark_ws_dirty();
    }

    sqlx::query(
        r"
        DELETE FROM user_node_sessions
        WHERE node_id IN (SELECT id FROM nodes WHERE status = 'offline')
           OR (connection_count = 0 AND last_seen_at < NOW() - INTERVAL '90 seconds')
        ",
    )
    .execute(&state.db)
    .await?;

    sqlx::query("DELETE FROM user_sessions WHERE expires_at <= NOW()")
        .execute(&state.db)
        .await?;
    sqlx::query("DELETE FROM oidc_states WHERE expires_at <= NOW()")
        .execute(&state.db)
        .await?;
    sqlx::query("DELETE FROM telemetry_batch_dedup WHERE received_at < NOW() - INTERVAL '7 days'")
        .execute(&state.db)
        .await?;

    Ok(())
}

/// Queries compact node metrics and broadcasts a `LiveTick` to connected admin `WebSockets`.
async fn push_live_ws_tick(state: &AppState) -> Result<(), sqlx::Error> {
    let nodes = fetch_live_node_metrics(state).await?;
    let _ = state.ws_tx.send(PanelWsEvent::LiveTick {
        cadence_mode: state.desired_cadence_mode(),
        nodes,
    });
    Ok(())
}

/// Loads compact live status rows for all nodes.
///
/// # Errors
/// Returns a database error if querying `nodes` fails.
pub async fn fetch_live_node_metrics(state: &AppState) -> Result<Vec<LiveNodeMetric>, sqlx::Error> {
    sqlx::query_as::<_, LiveNodeMetric>(
        r"
        SELECT
            n.id, n.name, n.status, n.cpu_pct, n.mem_pct,
            n.active_connections, n.active_users,
            COALESCE(sess.active_devices, 0)::bigint AS active_devices,
            n.uptime_secs
        FROM nodes n
        LEFT JOIN (
            SELECT
                s.node_id,
                COUNT(DISTINCT NULLIF(s.client_ip, ''))::bigint AS active_devices
            FROM user_node_sessions s
            JOIN nodes n2 ON n2.id = s.node_id
            JOIN users u ON u.id = s.user_id
            WHERE n2.status = 'online'
              AND u.deleted_at IS NULL
              AND u.account_type = 'user'
              AND s.connection_count > 0
              AND s.last_seen_at >= NOW() - INTERVAL '90 seconds'
            GROUP BY s.node_id
        ) sess ON sess.node_id = n.id
        ORDER BY n.name ASC
        ",
    )
    .fetch_all(&state.db)
    .await
}
