-- @contract: additive
-- The group a monitor was in when its downtime opened.
--
-- A Down soon after a recovery resumes the monitor's last downtime instead of
-- opening another. That is right while the monitor stays where it was, but a
-- monitor moved into, out of or between groups in the meantime should take
-- part in its new group's shared incident instead. Comparing this column with
-- the monitor's group tells the two apart.
--
-- Rows written before this column existed have no group recorded, so a
-- grouped monitor whose downtime opened before the upgrade opens a fresh
-- downtime on its next quick Down after recovering, instead of resuming it.
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "group_id" uuid
  CONSTRAINT "status_monitor_downtimes_group_id_fk"
  REFERENCES "status_component_groups"("id") ON DELETE set null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_monitor_downtimes_group_idx"
  ON "status_monitor_downtimes" ("group_id") WHERE "group_id" IS NOT NULL;
