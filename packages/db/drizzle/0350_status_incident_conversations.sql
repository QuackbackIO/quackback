-- @contract: additive
-- Support conversations linked to a status incident, and the one reply the
-- team plans to send them all when it resolves.
--
-- A link points at the incident, or, before Post, at the monitor's Not posted
-- incident (its downtime row); Post fills in the incident it became. Each
-- link carries its own reply state, so the bulk reply sends at most once per
-- conversation however often the job runs.
CREATE TABLE IF NOT EXISTS "status_incident_conversations" (
  "id" uuid PRIMARY KEY NOT NULL,
  "conversation_id" uuid NOT NULL
    CONSTRAINT "status_incident_conversations_conversation_id_fk"
    REFERENCES "conversations"("id") ON DELETE cascade,
  "incident_id" uuid
    CONSTRAINT "status_incident_conversations_incident_id_fk"
    REFERENCES "status_incidents"("id") ON DELETE cascade,
  "downtime_id" uuid
    CONSTRAINT "status_incident_conversations_downtime_id_fk"
    REFERENCES "status_monitor_downtimes"("id") ON DELETE cascade,
  "linked_by" uuid
    CONSTRAINT "status_incident_conversations_linked_by_fk"
    REFERENCES "principal"("id") ON DELETE set null,
  "reply_state" text DEFAULT 'pending' NOT NULL,
  "reply_claimed_at" timestamp with time zone,
  "reply_message_id" uuid,
  "replied_at" timestamp with time zone,
  "reply_error" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "status_incident_conversations_incident_idx"
  ON "status_incident_conversations" ("incident_id", "conversation_id")
  WHERE "incident_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "status_incident_conversations_downtime_idx"
  ON "status_incident_conversations" ("downtime_id", "conversation_id")
  WHERE "downtime_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_incident_conversations_conversation_idx"
  ON "status_incident_conversations" ("conversation_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_incident_conversations_linked_by_idx"
  ON "status_incident_conversations" ("linked_by") WHERE "linked_by" IS NOT NULL;
--> statement-breakpoint
-- The planned reply, and the teammate it is sent as: on the incident, or on
-- the Not posted incident until Post copies it across.
ALTER TABLE "status_incidents" ADD COLUMN IF NOT EXISTS "conversation_reply" text;
--> statement-breakpoint
ALTER TABLE "status_incidents" ADD COLUMN IF NOT EXISTS "conversation_reply_by" uuid
  CONSTRAINT "status_incidents_conversation_reply_by_principal_id_fk"
  REFERENCES "principal"("id") ON DELETE set null;
--> statement-breakpoint
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "conversation_reply" text;
--> statement-breakpoint
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "conversation_reply_by" uuid
  CONSTRAINT "status_monitor_downtimes_conversation_reply_by_principal_id_fk"
  REFERENCES "principal"("id") ON DELETE set null;
