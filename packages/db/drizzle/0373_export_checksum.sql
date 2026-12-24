-- @contract: additive
-- New workers hash the exact bytes shipped to object storage. Legacy
-- completed archives keep a NULL checksum until their scheduled expiry.
ALTER TABLE "export_runs" ADD COLUMN IF NOT EXISTS "sha256" text;
