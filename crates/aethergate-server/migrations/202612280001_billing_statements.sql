-- Monthly billing statements, per-line snapshots, and payment transactions.
-- Monetary values are stored as integer micro-units (1 unit = 0.0001 currency) so that
-- statements never drift from floating point rounding once issued.

CREATE TABLE IF NOT EXISTS billing_statements (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stat_month DATE NOT NULL,
    currency TEXT NOT NULL DEFAULT 'CNY',
    traffic_units BIGINT NOT NULL DEFAULT 0,
    fixed_units BIGINT NOT NULL DEFAULT 0,
    total_units BIGINT NOT NULL DEFAULT 0,
    paid_units BIGINT NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'partial', 'paid', 'void', 'refunded')),
    due_at TIMESTAMPTZ NOT NULL,
    issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, stat_month)
);

CREATE INDEX IF NOT EXISTS idx_billing_statements_month
    ON billing_statements (stat_month DESC);
CREATE INDEX IF NOT EXISTS idx_billing_statements_status
    ON billing_statements (status);
CREATE INDEX IF NOT EXISTS idx_billing_statements_user
    ON billing_statements (user_id, stat_month DESC);

CREATE TABLE IF NOT EXISTS billing_statement_items (
    id BIGSERIAL PRIMARY KEY,
    statement_id UUID NOT NULL REFERENCES billing_statements(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('traffic', 'machine_fee', 'logical_fee', 'adjustment')),
    node_id UUID,
    node_name TEXT NOT NULL DEFAULT '',
    quantity BIGINT NOT NULL DEFAULT 0,
    unit_price DOUBLE PRECISION NOT NULL DEFAULT 0,
    amount_units BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_billing_statement_items_statement
    ON billing_statement_items (statement_id);

CREATE TABLE IF NOT EXISTS billing_payments (
    id UUID PRIMARY KEY,
    statement_id UUID NOT NULL REFERENCES billing_statements(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    out_trade_no TEXT NOT NULL UNIQUE,
    amount_units BIGINT NOT NULL,
    currency TEXT NOT NULL DEFAULT 'CNY',
    status TEXT NOT NULL DEFAULT 'created'
        CHECK (status IN ('created', 'pending', 'succeeded', 'failed', 'expired', 'refunded')),
    provider_session_id TEXT,
    provider_order_id TEXT,
    checkout_url TEXT,
    provider_trade_no TEXT,
    expected_currency TEXT,
    expected_amount_units BIGINT,
    raw_notify JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    paid_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    UNIQUE (provider, provider_order_id)
);

CREATE INDEX IF NOT EXISTS idx_billing_payments_statement
    ON billing_payments (statement_id);
CREATE INDEX IF NOT EXISTS idx_billing_payments_user_created
    ON billing_payments (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_billing_payments_pending
    ON billing_payments (status, expires_at)
    WHERE status IN ('created', 'pending');

CREATE TABLE IF NOT EXISTS billing_webhook_events (
    id UUID PRIMARY KEY,
    provider TEXT NOT NULL,
    event_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    error TEXT,
    UNIQUE (provider, event_id)
);
