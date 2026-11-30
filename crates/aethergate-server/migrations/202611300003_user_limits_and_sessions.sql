-- Per-user active device/connection limits and ephemeral per-node live session tracking.

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS max_devices INTEGER CHECK (max_devices IS NULL OR max_devices >= 1),
    ADD COLUMN IF NOT EXISTS max_connections INTEGER CHECK (max_connections IS NULL OR max_connections >= 1);

CREATE UNLOGGED TABLE IF NOT EXISTS user_node_sessions (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    node_id UUID NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
    client_ip TEXT NOT NULL,
    connection_count INTEGER NOT NULL DEFAULT 0 CHECK (connection_count >= 0),
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, node_id, client_ip)
);

CREATE INDEX IF NOT EXISTS idx_user_node_sessions_node_id
    ON user_node_sessions (node_id);

CREATE INDEX IF NOT EXISTS idx_user_node_sessions_last_seen
    ON user_node_sessions (last_seen_at);
