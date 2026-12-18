-- @contract: additive
-- Websites for Quackback AI's web knowledge. A website is what an admin adds
-- (a seed address, whole site or one page, path filters, who may use it); its
-- pages stay rows of assistant_web_sources, which is all retrieval reads, so
-- nothing here changes what an answer finds. A weekly sync re-reads each
-- website's pages: the new page columns record a page's content hash (only a
-- changed page is re-embedded), its last failure (its last good text is kept)
-- and how many syncs in a row found it gone.
--
-- Pages stored before this have no website. A startup backfill groups them
-- by host into websites, keeping each page's own availability; the admin list
-- shows an ungrouped page under its host until then. No UPDATE here.
CREATE TABLE IF NOT EXISTS "assistant_websites" (
  "id" uuid PRIMARY KEY NOT NULL,
  "seed_url" text NOT NULL,
  "mode" text NOT NULL CHECK ("mode" IN ('site', 'page')),
  "include_paths" text[] DEFAULT '{}'::text[] NOT NULL,
  "exclude_paths" text[] DEFAULT '{}'::text[] NOT NULL,
  "max_pages" integer DEFAULT 25 NOT NULL,
  "refresh_only" boolean DEFAULT false NOT NULL,
  "available_to_agent" boolean DEFAULT true NOT NULL,
  "available_to_copilot" boolean DEFAULT true NOT NULL,
  "status" text DEFAULT 'idle' NOT NULL CHECK ("status" IN ('idle', 'syncing')),
  "sync_requested_at" timestamp with time zone,
  "last_synced_at" timestamp with time zone,
  "page_limit_reached" boolean DEFAULT false NOT NULL,
  "backfill_key" text,
  "created_by_id" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "assistant_websites_created_by_id_principal_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."principal"("id") ON DELETE set null ON UPDATE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "assistant_websites_backfill_key_uidx" ON "assistant_websites" ("backfill_key") WHERE "backfill_key" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_websites_last_synced_idx" ON "assistant_websites" ("last_synced_at");
--> statement-breakpoint
ALTER TABLE "assistant_web_sources" ADD COLUMN IF NOT EXISTS "website_id" uuid CONSTRAINT "assistant_web_sources_website_id_assistant_websites_id_fk" REFERENCES "assistant_websites"("id") ON DELETE cascade;
--> statement-breakpoint
ALTER TABLE "assistant_web_sources" ADD COLUMN IF NOT EXISTS "content_hash" text;
--> statement-breakpoint
ALTER TABLE "assistant_web_sources" ADD COLUMN IF NOT EXISTS "failure_reason" text;
--> statement-breakpoint
ALTER TABLE "assistant_web_sources" ADD COLUMN IF NOT EXISTS "failed_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "assistant_web_sources" ADD COLUMN IF NOT EXISTS "missing_count" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "assistant_web_sources" ADD COLUMN IF NOT EXISTS "last_sync_run" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "assistant_web_sources_website_idx" ON "assistant_web_sources" ("website_id");
