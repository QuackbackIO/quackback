-- @contract: additive
-- When subscribers were sent an incident update by email. Stamped on the
-- transaction that posts the update and writes its event, so an update is
-- announced to subscribers at most once; null for every update that was not
-- emailed, including every row written before this column existed.
ALTER TABLE "status_incident_updates" ADD COLUMN IF NOT EXISTS "notified_at" timestamp with time zone;
