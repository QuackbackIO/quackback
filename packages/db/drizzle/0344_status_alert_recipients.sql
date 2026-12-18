-- @contract: additive
-- Who gets a monitor's Down alerts and Up alerts: a list of teammates, or
-- null for the default (every teammate who manages the status page). An
-- empty list turns that alert off for the monitor.
ALTER TABLE "status_components" ADD COLUMN IF NOT EXISTS "down_alert_recipients" jsonb;
--> statement-breakpoint
ALTER TABLE "status_components" ADD COLUMN IF NOT EXISTS "up_alert_recipients" jsonb;
