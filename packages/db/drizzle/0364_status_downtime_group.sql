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
-- grouped monitor that recovered just before the upgrade opens a fresh
-- downtime on its next Down instead of resuming the old one.
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "group_id" uuid
  CONSTRAINT "status_monitor_downtimes_group_id_fk"
  REFERENCES "status_component_groups"("id") ON DELETE set null;
