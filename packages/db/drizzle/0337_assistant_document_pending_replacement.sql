-- @contract: additive
-- Replace file no longer clears a working document while the new file is
-- read. The new file waits in these pending_* columns (pending_file_name is
-- set exactly while a replacement waits) and the document keeps serving its
-- current text and passages. The ingest job swaps the new file in when it
-- reads, or records why it could not in replacement_failure_reason and keeps
-- the current file. Existing rows have no replacement waiting, so the null
-- defaults are correct and no backfill is needed.
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "pending_file_name" text;
--> statement-breakpoint
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "pending_mime_type" text;
--> statement-breakpoint
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "pending_storage_key" text;
--> statement-breakpoint
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "pending_byte_size" integer;
--> statement-breakpoint
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "replacement_failure_reason" text;
--> statement-breakpoint
-- One stored file belongs to one document, pending ones included.
CREATE UNIQUE INDEX IF NOT EXISTS "assistant_documents_pending_storage_key_uidx" ON "assistant_documents" ("pending_storage_key") WHERE "pending_storage_key" IS NOT NULL;
