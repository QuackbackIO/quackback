-- @contract: additive
-- Maintenance windows: a schedule in the window's timezone, an optional
-- repeat, and the monitors it holds. Only a posted window gets an incident
-- row, one per occurrence.
CREATE TABLE IF NOT EXISTS "status_maintenance_windows" (
  "id" uuid PRIMARY KEY NOT NULL,
  "title" text NOT NULL,
  "message" text DEFAULT '' NOT NULL,
  "component_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "post_on_status_page" boolean DEFAULT true NOT NULL,
  "starts_on" date NOT NULL,
  "start_time" text NOT NULL,
  "timezone" text DEFAULT 'UTC' NOT NULL,
  "duration_minutes" integer NOT NULL,
  "repeat" text DEFAULT 'none' NOT NULL,
  "repeat_days" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "paused_at" timestamp with time zone,
  "occurrence_start_at" timestamp with time zone,
  "occurrence_end_at" timestamp with time zone,
  "last_ended_at" timestamp with time zone,
  "incident_id" uuid
    CONSTRAINT "status_maintenance_windows_incident_id_status_incidents_id_fk"
    REFERENCES "status_incidents"("id") ON DELETE set null,
  "announced_at" timestamp with time zone,
  "created_by" uuid
    CONSTRAINT "status_maintenance_windows_created_by_principal_id_fk"
    REFERENCES "principal"("id") ON DELETE set null,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_maintenance_windows_occurrence_end_idx"
  ON "status_maintenance_windows" ("occurrence_end_at");
--> statement-breakpoint
-- A Down that maintenance held back; it opens when the hold lifts.
ALTER TABLE "status_monitor_state" ADD COLUMN IF NOT EXISTS "maintenance_held_at" timestamp with time zone;
