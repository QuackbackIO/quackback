-- @contract: additive
-- Knowledge documents are now read in the background: an upload stores the
-- file and a row with status 'processing', and the assistant-document-ingest
-- job extracts the text, writes the passages and sets 'ready', or 'failed'
-- with a reason code the settings page shows in words. Existing rows were
-- ingested synchronously, so the 'ready' default is correct for them and no
-- backfill is needed. file_version counts Replace file uploads; the job
-- carries the version it was queued for and never writes over a newer file.
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "status" text DEFAULT 'ready' NOT NULL;
--> statement-breakpoint
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "failure_reason" text;
--> statement-breakpoint
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "byte_size" integer;
--> statement-breakpoint
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "page_count" integer;
--> statement-breakpoint
ALTER TABLE "assistant_documents" ADD COLUMN IF NOT EXISTS "file_version" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
-- Without object storage (common on self-hosted installs) an upload's bytes
-- wait here, in parts of a few megabytes, until the ingest job reads them; the
-- job deletes them once the document is ready or has failed. A database row is
-- the one place both a web replica and a worker can reach.
CREATE TABLE IF NOT EXISTS "assistant_document_upload_parts" (
  "document_id" uuid NOT NULL,
  "file_version" integer NOT NULL,
  "part" integer NOT NULL,
  "bytes" bytea NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "assistant_document_upload_parts_pk" PRIMARY KEY ("document_id", "file_version", "part"),
  CONSTRAINT "assistant_document_upload_parts_document_fk" FOREIGN KEY ("document_id") REFERENCES "public"."assistant_documents"("id") ON DELETE cascade ON UPDATE no action
);
--> statement-breakpoint
-- A signed upload the browser was handed but has not confirmed. Confirming
-- deletes the row in the transaction that creates the document, so a key is
-- confirmed at most once; a sweep removes the object of one never confirmed.
CREATE TABLE IF NOT EXISTS "assistant_document_pending_uploads" (
  "storage_key" text PRIMARY KEY NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- One stored file belongs to one document: a confirm sent twice cannot make
-- two documents share an object that a later Replace file would delete.
CREATE UNIQUE INDEX IF NOT EXISTS "assistant_documents_storage_key_uidx" ON "assistant_documents" ("storage_key") WHERE "storage_key" IS NOT NULL;
--> statement-breakpoint
-- One nearest-neighbour index per parent kind replaces the shared one. They
-- are built in the background after boot (DEFERRED_INDEX_SPECS), and search
-- scores every passage until they exist.
DROP INDEX IF EXISTS "assistant_knowledge_chunks_embedding_hnsw_idx";
