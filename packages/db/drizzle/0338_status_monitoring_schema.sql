-- @contract: additive
-- Uptime monitoring, schema only. A status component becomes a monitor: every
-- existing row is a 'manual' monitor (no check) and stays visible exactly as
-- before. The new tables hold monitor state, per-source verdicts, downtimes,
-- check rollups and failures, the source registry and shard leases for a
-- single-database deployment. Nothing reads or writes them yet.

ALTER TABLE "status_components"
  ADD COLUMN IF NOT EXISTS "check_type" text DEFAULT 'manual' NOT NULL,
  ADD COLUMN IF NOT EXISTS "check_config" jsonb,
  ADD COLUMN IF NOT EXISTS "check_secrets_enc" text,
  ADD COLUMN IF NOT EXISTS "interval_seconds" integer,
  ADD COLUMN IF NOT EXISTS "publish_mode" text DEFAULT 'confirm_first' NOT NULL,
  ADD COLUMN IF NOT EXISTS "down_status" text DEFAULT 'major_outage' NOT NULL,
  ADD COLUMN IF NOT EXISTS "slow_threshold_ms" integer,
  ADD COLUMN IF NOT EXISTS "slow_as_degraded" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "public_name" text,
  ADD COLUMN IF NOT EXISTS "published_check_state" text,
  ADD COLUMN IF NOT EXISTS "escalation_minutes" integer DEFAULT 10 NOT NULL,
  ADD COLUMN IF NOT EXISTS "paused_at" timestamp with time zone,
  ADD COLUMN IF NOT EXISTS "check_sources" jsonb,
  ADD COLUMN IF NOT EXISTS "down_quorum" integer,
  ADD COLUMN IF NOT EXISTS "config_revision" integer DEFAULT 0 NOT NULL,
  ADD COLUMN IF NOT EXISTS "first_up_at" timestamp with time zone;
--> statement-breakpoint

-- Visibility comes from today's segments: a component narrowed to segments is
-- 'segments', every other one 'everyone'. The column and its backfill land
-- together, so a replay finds the column and leaves every row as it is.
-- @replay: guarded-by the visibility column not existing; once it exists the block does nothing
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'status_components'
      AND column_name = 'visibility'
  ) THEN
    ALTER TABLE "status_components" ADD COLUMN "visibility" text DEFAULT 'everyone' NOT NULL;
    UPDATE "status_components" SET "visibility" = 'segments'
    WHERE jsonb_array_length("segment_ids") > 0;
  END IF;
END $$;
--> statement-breakpoint

-- The status a person set by hand starts as each component's current status,
-- unless an open incident or a running maintenance window holds it: then its
-- status is that row's, and it starts at operational, which is what it
-- returns to when the row ends.
-- @replay: guarded-by the manual_status column not existing; once it exists the block does nothing
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema()
      AND table_name = 'status_components'
      AND column_name = 'manual_status'
  ) THEN
    ALTER TABLE "status_components" ADD COLUMN "manual_status" text;
    UPDATE "status_components" c SET "manual_status" = CASE
      WHEN EXISTS (
        SELECT 1
        FROM "status_incident_components" l
        JOIN "status_incidents" i ON i."id" = l."incident_id"
        WHERE l."component_id" = c."id"
          AND i."deleted_at" IS NULL
          AND (
            (i."kind" = 'incident' AND i."status" <> 'resolved')
            OR (i."kind" = 'maintenance' AND i."status" IN ('in_progress', 'verifying'))
          )
      ) THEN 'operational'
      ELSE c."status"
    END;
  END IF;
END $$;
--> statement-breakpoint

ALTER TABLE "status_incidents"
  ADD COLUMN IF NOT EXISTS "source" text DEFAULT 'manual' NOT NULL,
  ADD COLUMN IF NOT EXISTS "auto_resolve" boolean DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS "next_update_at" timestamp with time zone;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "status_monitor_sources" (
  "id" text PRIMARY KEY NOT NULL,
  "kind" text NOT NULL,
  "label" text,
  "region" text,
  "enabled" boolean DEFAULT true NOT NULL,
  "shard_count" integer DEFAULT 1 NOT NULL,
  "breaker_open_until" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

-- The one built-in probe source. Its label is left for the operator to set.
INSERT INTO "status_monitor_sources" ("id", "kind") VALUES ('builtin', 'probe')
ON CONFLICT ("id") DO NOTHING;
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "status_monitor_leases" (
  "source_id" text NOT NULL
    CONSTRAINT "status_monitor_leases_source_id_status_monitor_sources_id_fk"
    REFERENCES "status_monitor_sources"("id") ON DELETE cascade,
  "shard" integer NOT NULL,
  "owner" text,
  "lease_token" text,
  "epoch" bigint DEFAULT 0 NOT NULL,
  "locked_until" timestamp with time zone,
  CONSTRAINT "status_monitor_leases_pkey" PRIMARY KEY ("source_id", "shard")
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "status_monitor_prober_claims" (
  "source_id" text PRIMARY KEY NOT NULL,
  "prober_epoch" bigint DEFAULT 0 NOT NULL,
  "flushed_through" timestamp with time zone,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "status_ingest_liveness" (
  "role" text PRIMARY KEY NOT NULL,
  "alive_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "status_monitor_state" (
  "component_id" uuid PRIMARY KEY NOT NULL
    CONSTRAINT "status_monitor_state_component_id_status_components_id_fk"
    REFERENCES "status_components"("id") ON DELETE cascade,
  "state" text DEFAULT 'pending' NOT NULL,
  "state_changed_at" timestamp with time zone,
  "confirmed_at" timestamp with time zone,
  "quorum_required" integer,
  "quorum_total" integer,
  "quorum_source_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "last_ping_at" timestamp with time zone,
  "heartbeat_token_hash" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "status_monitor_state_heartbeat_token_hash_idx"
  ON "status_monitor_state" ("heartbeat_token_hash");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "status_monitor_source_state" (
  "component_id" uuid NOT NULL
    CONSTRAINT "status_monitor_source_state_component_id_fk"
    REFERENCES "status_components"("id") ON DELETE cascade,
  "source_id" text NOT NULL,
  "verdict" text DEFAULT 'unknown' NOT NULL,
  "verdict_changed_at" timestamp with time zone,
  "first_failed_at" timestamp with time zone,
  "consecutive_failures" integer DEFAULT 0 NOT NULL,
  "consecutive_passes" integer DEFAULT 0 NOT NULL,
  "last_latency_ms" integer,
  "last_error" text,
  "last_checked_at" timestamp with time zone,
  CONSTRAINT "status_monitor_source_state_pkey" PRIMARY KEY ("component_id", "source_id")
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "status_monitor_downtimes" (
  "id" uuid PRIMARY KEY NOT NULL,
  "component_id" uuid NOT NULL
    CONSTRAINT "status_monitor_downtimes_component_id_status_components_id_fk"
    REFERENCES "status_components"("id") ON DELETE cascade,
  "started_at" timestamp with time zone NOT NULL,
  "confirmed_at" timestamp with time zone,
  "ended_at" timestamp with time zone,
  "root_cause" text,
  "sample" jsonb,
  "state" text DEFAULT 'not_posted' NOT NULL,
  "post_at" timestamp with time zone,
  "snoozed_until" timestamp with time zone,
  "snoozed_by" uuid
    CONSTRAINT "status_monitor_downtimes_snoozed_by_principal_id_fk"
    REFERENCES "principal"("id") ON DELETE set null,
  "dismissed_by" uuid
    CONSTRAINT "status_monitor_downtimes_dismissed_by_principal_id_fk"
    REFERENCES "principal"("id") ON DELETE set null,
  "draft_title" text,
  "draft_body" text,
  "config_revision" integer DEFAULT 0 NOT NULL,
  "confirming_sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "incident_id" uuid
    CONSTRAINT "status_monitor_downtimes_incident_id_status_incidents_id_fk"
    REFERENCES "status_incidents"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- At most one open downtime per monitor.
CREATE UNIQUE INDEX IF NOT EXISTS "status_monitor_downtimes_open_idx"
  ON "status_monitor_downtimes" ("component_id") WHERE "ended_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_monitor_downtimes_component_started_idx"
  ON "status_monitor_downtimes" ("component_id", "started_at" DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "status_monitor_rollups" (
  "component_id" uuid NOT NULL
    CONSTRAINT "status_monitor_rollups_component_id_status_components_id_fk"
    REFERENCES "status_components"("id") ON DELETE cascade,
  "source_id" text NOT NULL,
  "granularity" text NOT NULL,
  "bucket_start" timestamp with time zone NOT NULL,
  "checks" integer DEFAULT 0 NOT NULL,
  "failures" integer DEFAULT 0 NOT NULL,
  "latency_count" integer DEFAULT 0 NOT NULL,
  "latency_sum_ms" bigint DEFAULT 0 NOT NULL,
  "latency_max_ms" integer DEFAULT 0 NOT NULL,
  "latency_buckets" integer[] DEFAULT '{}'::integer[] NOT NULL,
  CONSTRAINT "status_monitor_rollups_pkey"
    PRIMARY KEY ("component_id", "source_id", "granularity", "bucket_start")
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "status_monitor_failures" (
  "id" uuid PRIMARY KEY NOT NULL,
  "component_id" uuid NOT NULL
    CONSTRAINT "status_monitor_failures_component_id_status_components_id_fk"
    REFERENCES "status_components"("id") ON DELETE cascade,
  "source_id" text NOT NULL,
  "checked_at" timestamp with time zone NOT NULL,
  "root_cause" text,
  "status_code" integer,
  "latency_ms" integer,
  "sample" jsonb
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_monitor_failures_component_checked_idx"
  ON "status_monitor_failures" ("component_id", "checked_at" DESC);
