CREATE INDEX IF NOT EXISTS idx_traffic_samples_raw_user_time
    ON traffic_samples_raw (user_id, time DESC);
