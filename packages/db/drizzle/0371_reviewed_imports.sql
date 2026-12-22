-- @contract: additive
-- Durable source identities and redacted receipts for reviewed transfers.
-- Input text is staged separately with a short expiry.
CREATE TABLE IF NOT EXISTS "import_run_reviews" (
  "run_id" uuid PRIMARY KEY NOT NULL,
  "summary" jsonb NOT NULL,
  "items" jsonb NOT NULL,
  CONSTRAINT "import_run_reviews_run_fk" FOREIGN KEY ("run_id")
    REFERENCES "import_runs"("id") ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "import_record_links" (
  "source_key" text PRIMARY KEY NOT NULL,
  "kind" text NOT NULL,
  "target_id" text NOT NULL,
  "input_digest" text NOT NULL,
  "target_digest" text NOT NULL
);
