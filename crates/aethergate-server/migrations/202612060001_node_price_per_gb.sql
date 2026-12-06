-- Per-node traffic pricing in CNY per GB (1 GB = 1,000,000,000 bytes).
ALTER TABLE nodes
    ADD COLUMN IF NOT EXISTS price_per_gb DOUBLE PRECISION NOT NULL DEFAULT 0.0;

ALTER TABLE nodes
    DROP CONSTRAINT IF EXISTS chk_nodes_price_per_gb_non_negative;

ALTER TABLE nodes
    ADD CONSTRAINT chk_nodes_price_per_gb_non_negative CHECK (price_per_gb >= 0);
