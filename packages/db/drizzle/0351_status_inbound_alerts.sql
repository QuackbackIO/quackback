-- @contract: additive
-- Inbound alert monitors: another tool POSTs alerts to the monitor's webhook
-- URL. Their token hash shares heartbeat_token_hash (one push token per
-- monitor); these columns keep the last accepted alert, so a repeat is
-- recognised and the unattended post guard can tell the sender is still
-- alerting.
ALTER TABLE "status_monitor_state" ADD COLUMN IF NOT EXISTS "last_alert_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "status_monitor_state" ADD COLUMN IF NOT EXISTS "last_alert_verdict" text;
--> statement-breakpoint
ALTER TABLE "status_monitor_state" ADD COLUMN IF NOT EXISTS "last_alert_id" text;
--> statement-breakpoint

-- The push source inbound alert verdicts come from. It holds no lease, so its
-- fence row stays at epoch 0.
INSERT INTO "status_monitor_sources" ("id", "kind") VALUES ('inbound', 'push')
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint

INSERT INTO "status_monitor_prober_claims" ("source_id", "prober_epoch") VALUES ('inbound', 0)
ON CONFLICT ("source_id") DO NOTHING;
