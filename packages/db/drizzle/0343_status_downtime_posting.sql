-- @contract: additive
-- Posting a monitor's Not posted incident. When and by whom it was posted
-- (posted_by null on a post the escalation sweep made with no person),
-- whether that unattended post emailed subscribers (counted against the
-- daily auto-post email cap), when it was dismissed as Not an outage, the
-- resolved incident a Down soon after an automatic resolve reopens, and the
-- last reason the unattended post guard held it back (so the team is told
-- once per reason, not every minute).
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "posted_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "posted_by" uuid
  CONSTRAINT "status_monitor_downtimes_posted_by_principal_id_fk"
  REFERENCES "principal"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "auto_emailed" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "dismissed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "reopen_incident_id" uuid
  CONSTRAINT "status_monitor_downtimes_reopen_incident_id_fk"
  REFERENCES "status_incidents"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "post_blocked_reason" text;
--> statement-breakpoint
-- The escalation sweep's deadline and its due rows: open Not posted downtimes by post_at.
CREATE INDEX IF NOT EXISTS "status_monitor_downtimes_post_at_idx"
  ON "status_monitor_downtimes" ("post_at")
  WHERE "state" = 'not_posted' AND "ended_at" IS NULL;
--> statement-breakpoint
-- The auto-post counters: unattended posts in the last day (email cap) and
-- the last hour (flap damping).
CREATE INDEX IF NOT EXISTS "status_monitor_downtimes_auto_posted_idx"
  ON "status_monitor_downtimes" ("posted_at")
  WHERE "posted_at" IS NOT NULL AND "posted_by" IS NULL;
