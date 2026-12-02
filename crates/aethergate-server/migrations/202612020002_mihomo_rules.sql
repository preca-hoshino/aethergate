-- Structured Mihomo (Clash Meta) routing rules with stable rule IDs and per-node authorization bindings.

CREATE TABLE IF NOT EXISTS mihomo_rules (
    id              BIGSERIAL PRIMARY KEY,
    sort_order      INTEGER NOT NULL,
    rule_type       TEXT NOT NULL,
    payload         TEXT NOT NULL DEFAULT '',
    policy_kind     TEXT NOT NULL CHECK (policy_kind IN ('builtin', 'node', 'sub_rule')),
    policy_builtin  TEXT,
    policy_node_id  UUID REFERENCES nodes(id) ON DELETE SET NULL,
    policy_sub_rule TEXT,
    no_resolve      BOOLEAN NOT NULL DEFAULT FALSE,
    src_modifier    BOOLEAN NOT NULL DEFAULT FALSE,
    enabled         BOOLEAN NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mihomo_rules_sort ON mihomo_rules (sort_order ASC, id ASC);
