-- Per-machine fixed monthly fee in billing currency.
-- Only physical nodes carry a fee; logical relay nodes inherit their parent machine
-- when computing a user's authorized machines.
ALTER TABLE nodes
    ADD COLUMN IF NOT EXISTS fixed_fee_monthly DOUBLE PRECISION NOT NULL DEFAULT 0.0;

ALTER TABLE nodes
    DROP CONSTRAINT IF EXISTS chk_nodes_fixed_fee_monthly_non_negative;

ALTER TABLE nodes
    ADD CONSTRAINT chk_nodes_fixed_fee_monthly_non_negative
    CHECK (fixed_fee_monthly >= 0);
