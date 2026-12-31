-- @contract: additive
-- Grouped monitor incidents. Monitors in a group that go Down together share
-- one incident: the first Down holds a group draft, later Downs in the group
-- attach to it, and the draft carries what a person decides for all of them
-- (when it posts, a Snooze, the draft title and message, why the unattended
-- post guard held it back). A group shares incidents unless a person turns
-- it off (share_incident); monitors outside a group are unaffected.
ALTER TABLE "status_component_groups" ADD COLUMN IF NOT EXISTS "share_incident" boolean DEFAULT true NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "status_group_drafts" (
  "id" uuid PRIMARY KEY NOT NULL,
  "group_id" uuid
    CONSTRAINT "status_group_drafts_group_id_status_component_groups_id_fk"
    REFERENCES "status_component_groups"("id") ON DELETE set null,
  "post_at" timestamp with time zone,
  "snoozed_until" timestamp with time zone,
  "snoozed_by" uuid
    CONSTRAINT "status_group_drafts_snoozed_by_principal_id_fk"
    REFERENCES "principal"("id") ON DELETE set null,
  "draft_title" text,
  "draft_body" text,
  "post_blocked_reason" text,
  "reopen_incident_id" uuid
    CONSTRAINT "status_group_drafts_reopen_incident_id_fk"
    REFERENCES "status_incidents"("id") ON DELETE set null,
  "incident_id" uuid
    CONSTRAINT "status_group_drafts_incident_id_status_incidents_id_fk"
    REFERENCES "status_incidents"("id") ON DELETE set null,
  "closed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- At most one open draft per group: two monitors going Down together never
-- open two.
CREATE UNIQUE INDEX IF NOT EXISTS "status_group_drafts_open_idx"
  ON "status_group_drafts" ("group_id") WHERE "closed_at" IS NULL;
--> statement-breakpoint
-- The escalation sweep's deadline and its due drafts.
CREATE INDEX IF NOT EXISTS "status_group_drafts_post_at_idx"
  ON "status_group_drafts" ("post_at") WHERE "closed_at" IS NULL;
--> statement-breakpoint
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "group_draft_id" uuid
  CONSTRAINT "status_monitor_downtimes_group_draft_id_fk"
  REFERENCES "status_group_drafts"("id") ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_monitor_downtimes_group_draft_idx"
  ON "status_monitor_downtimes" ("group_draft_id") WHERE "group_draft_id" IS NOT NULL;
