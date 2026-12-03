-- @contract: additive
-- The unattended post guard's fresh check, asked of the prober that holds a
-- source's verdict: the escalation sweep stamps a request on the source's
-- row (when, and the config revision it is for), and that source's prober
-- answers on the same row (when, and the outcome).
ALTER TABLE "status_monitor_source_state" ADD COLUMN IF NOT EXISTS "fresh_check_requested_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "status_monitor_source_state" ADD COLUMN IF NOT EXISTS "fresh_check_revision" integer;
--> statement-breakpoint
ALTER TABLE "status_monitor_source_state" ADD COLUMN IF NOT EXISTS "fresh_check_answered_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "status_monitor_source_state" ADD COLUMN IF NOT EXISTS "fresh_check_outcome" text;
