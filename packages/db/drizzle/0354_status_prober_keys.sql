-- @contract: additive
-- A probe source in another location reaches the app over HTTP
-- (`/api/internal/prober/*`) with its own key. The source row keeps the
-- SHA-256 of that key, never the key; a source without one cannot use the
-- HTTP interface.
ALTER TABLE "status_monitor_sources" ADD COLUMN IF NOT EXISTS "key_hash" text;
