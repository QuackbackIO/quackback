-- @contract: additive
-- How many subscriber emails a status publication or update queued.
--
-- `status_incidents.notified_recipient_count` is for the publish email and
-- `status_incident_updates.notified_recipient_count` for an update posted with
-- "Notify subscribers". The event dispatcher writes it once, in the same
-- transaction that queues the emails, so it counts the people the send
-- actually chose (after portal access, audience, visibility, preferences and
-- one email per address). Null on rows sent before this column existed, and
-- on rows that were never emailed; the admin timeline falls back to an
-- estimate for those.
ALTER TABLE "status_incidents" ADD COLUMN IF NOT EXISTS "notified_recipient_count" integer;
--> statement-breakpoint
ALTER TABLE "status_incident_updates" ADD COLUMN IF NOT EXISTS "notified_recipient_count" integer;
