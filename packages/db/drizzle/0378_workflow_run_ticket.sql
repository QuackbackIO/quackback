-- @contract: additive
-- A workflow run on a ticket that has no conversation. A run has a conversation
-- or a ticket here, never both; a status page run has neither. Null on every
-- existing row, so the column and its foreign key are added without reading the
-- table. The index for ticket deletes is built after the server starts
-- (DEFERRED_INDEX_SPECS), because this table can be large.
ALTER TABLE "workflow_runs" ADD COLUMN IF NOT EXISTS "ticket_id" uuid
  REFERENCES "tickets"("id") ON DELETE CASCADE;
