-- @contract: additive
-- A monitor's certificate warning: the expiry of the certificate last
-- warned about and the threshold (days) it was warned at, so each threshold
-- is told once per certificate and a renewed certificate is told afresh.
ALTER TABLE "status_monitor_state" ADD COLUMN IF NOT EXISTS "cert_expires_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "status_monitor_state" ADD COLUMN IF NOT EXISTS "cert_warned_days" integer;
