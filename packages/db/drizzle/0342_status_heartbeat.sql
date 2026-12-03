-- @contract: additive
-- Heartbeat monitors. Their pings come in through the web tier, which stamps
-- status_ingest_liveness while it accepts them; alive_since is when its
-- current unbroken run of stamps began, so the heartbeat sweep can tell that
-- ingest was alive across a monitor's whole window before it confirms a Down.
ALTER TABLE "status_ingest_liveness" ADD COLUMN IF NOT EXISTS "alive_since" timestamp with time zone;
--> statement-breakpoint

-- The push source heartbeat verdicts come from. It holds no lease, so its
-- fence row stays at epoch 0.
INSERT INTO "status_monitor_sources" ("id", "kind") VALUES ('heartbeat', 'push')
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint

INSERT INTO "status_monitor_prober_claims" ("source_id", "prober_epoch") VALUES ('heartbeat', 0)
ON CONFLICT ("source_id") DO NOTHING;
