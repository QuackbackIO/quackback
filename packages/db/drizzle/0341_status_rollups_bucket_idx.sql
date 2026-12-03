-- @contract: additive
-- Monitor rollups by granularity and bucket start: retention finds the oldest
-- hourly and daily rows, and deletes old ones, without scanning the table.
-- The table holds a few thousand rows per monitor, so the build is short.
CREATE INDEX IF NOT EXISTS "status_monitor_rollups_granularity_bucket_idx"
  ON "status_monitor_rollups" ("granularity", "bucket_start");
