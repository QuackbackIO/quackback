-- @contract: additive
-- A workflow message translated into a customer's language, kept so the same
-- block is translated once per language and wording, not once per send. Keyed
-- by a hash of the block's own words and the language they are written in, so
-- an edited block or a new main language makes a new row. `check_ok` false
-- records a translation that failed its checks: the original is sent and the
-- same words are not sent to the model again.
CREATE TABLE IF NOT EXISTS "workflow_block_translations" (
  "id" uuid PRIMARY KEY NOT NULL,
  "workflow_id" uuid NOT NULL
    CONSTRAINT "workflow_block_translations_workflow_id_fkey"
    REFERENCES "workflows"("id") ON DELETE cascade,
  "node_id" text NOT NULL,
  "locale" text NOT NULL,
  "source_hash" text NOT NULL,
  "body_json" jsonb,
  "labels" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "check_ok" boolean NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "workflow_block_translations_unique_idx"
  ON "workflow_block_translations" ("workflow_id", "node_id", "locale", "source_hash");
