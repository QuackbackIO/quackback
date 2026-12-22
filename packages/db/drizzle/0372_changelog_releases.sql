-- @contract: additive
-- Workspace-scoped release receipts survive deletion of the public entry.
CREATE TABLE IF NOT EXISTS "changelog_releases" (
  "key_hash" text PRIMARY KEY NOT NULL,
  "payload_digest" text NOT NULL,
  "entry_id" uuid NOT NULL,
  "published_at" timestamp with time zone NOT NULL
);
