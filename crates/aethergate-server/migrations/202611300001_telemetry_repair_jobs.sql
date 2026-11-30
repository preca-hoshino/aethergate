-- Tracks one-time data repair jobs executed automatically on server startup.
CREATE TABLE IF NOT EXISTS telemetry_repair_jobs (
    job_name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
