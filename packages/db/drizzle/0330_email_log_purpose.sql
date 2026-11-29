-- @contract: additive
-- Why each outbound email was sent: one purpose id per send (for example
-- `feedback.status_update` or `tickets.received`), from the registry in
-- packages/email/src/purposes.ts. Null on inbound rows, raw emails, and every
-- row written before this column existed.
ALTER TABLE "email_log" ADD COLUMN IF NOT EXISTS "purpose" text;
--> statement-breakpoint
-- Counts per purpose over a recent window. Partial, so the rows with no
-- purpose (every row written before this column) add nothing to it, and the
-- build reads the table once with no index entries to write for them.
CREATE INDEX IF NOT EXISTS "email_log_purpose_created_idx" ON "email_log" ("purpose", "created_at") WHERE "purpose" IS NOT NULL;
