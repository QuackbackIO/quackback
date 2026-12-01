-- @contract: additive
-- Why each outbound email was sent: one purpose id per send (for example
-- `feedback.status_update` or `tickets.received`), from the registry in
-- packages/email/src/purposes.ts. Null on inbound rows, raw emails, and every
-- row written before this column existed.
ALTER TABLE "email_log" ADD COLUMN IF NOT EXISTS "purpose" text;
--> statement-breakpoint
-- Counts of sent mail per purpose over a recent window. Partial, so rows with
-- no purpose (every row written before this column) and sends that were
-- skipped or failed add nothing to it, and the build reads the table once
-- with no index entries to write for the old rows.
CREATE INDEX IF NOT EXISTS "email_log_purpose_sent_idx" ON "email_log" ("purpose", "created_at") WHERE "purpose" IS NOT NULL AND "status" = 'sent';
