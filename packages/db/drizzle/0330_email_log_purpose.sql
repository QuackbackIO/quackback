-- @contract: additive
-- Why each outbound email was sent: one purpose id per send (for example
-- `feedback.status_update` or `tickets.received`), from the registry in
-- packages/email/src/purposes.ts. Null on inbound rows, raw emails, and every
-- row written before this column existed.
ALTER TABLE "email_log" ADD COLUMN IF NOT EXISTS "purpose" text;
-- Its index, email_log_purpose_sent_idx, is built in the background (DEFERRED_INDEX_SPECS).
