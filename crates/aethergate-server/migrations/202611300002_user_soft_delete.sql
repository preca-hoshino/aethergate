-- Support soft-deleting users while preserving historical traffic ledgers and allowing
-- future re-registration or recreation of the same oidc_subject / proxy_username.
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE users
    DROP CONSTRAINT IF EXISTS users_oidc_subject_key,
    DROP CONSTRAINT IF EXISTS users_proxy_username_key,
    DROP CONSTRAINT IF EXISTS users_proxy_uuid_key,
    DROP CONSTRAINT IF EXISTS users_proxy_password_key,
    DROP CONSTRAINT IF EXISTS users_sub_token_key;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_active_oidc_subject
    ON users (oidc_subject) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_active_proxy_username
    ON users (proxy_username) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_active_proxy_uuid
    ON users (proxy_uuid) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_active_proxy_password
    ON users (proxy_password) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_active_sub_token
    ON users (sub_token) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_users_deleted_at
    ON users (deleted_at) WHERE deleted_at IS NOT NULL;
