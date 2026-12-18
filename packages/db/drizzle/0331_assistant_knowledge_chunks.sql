-- @contract: additive
-- Passages of Quinn's uploaded documents and crawled web pages. Each parent
-- row (an assistant_documents or assistant_web_sources row) is split into
-- ordered passages of about 1,500 characters, each carrying its nearest
-- heading and its own embedding, so retrieval can return the passage that
-- answers a question instead of the start of the file. Exactly one parent is
-- set per row; deleting the parent deletes its passages. Rows written before
-- this table existed are chunked by a startup backfill, and retrieval falls
-- back to the whole row for a parent with no passages yet.
CREATE TABLE IF NOT EXISTS "assistant_knowledge_chunks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "document_id" uuid,
  "web_source_id" uuid,
  "ordinal" integer NOT NULL,
  "heading" text,
  "content" text NOT NULL,
  "embedding" vector(1536),
  "embedding_model" text,
  "embedding_updated_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "assistant_knowledge_chunks_document_fk" FOREIGN KEY ("document_id") REFERENCES "public"."assistant_documents"("id") ON DELETE cascade ON UPDATE no action,
  CONSTRAINT "assistant_knowledge_chunks_web_source_fk" FOREIGN KEY ("web_source_id") REFERENCES "public"."assistant_web_sources"("id") ON DELETE cascade ON UPDATE no action,
  CONSTRAINT "assistant_knowledge_chunks_one_parent_check" CHECK (num_nonnulls("document_id", "web_source_id") = 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assistant_knowledge_chunks_document_ordinal_uidx" ON "assistant_knowledge_chunks" ("document_id", "ordinal") WHERE "document_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assistant_knowledge_chunks_web_source_ordinal_uidx" ON "assistant_knowledge_chunks" ("web_source_id", "ordinal") WHERE "web_source_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_knowledge_chunks_embedding_hnsw_idx" ON "assistant_knowledge_chunks" USING hnsw ("embedding" vector_cosine_ops) WHERE "embedding" IS NOT NULL;
