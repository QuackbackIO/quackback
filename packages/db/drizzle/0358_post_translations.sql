-- @contract: additive
-- Feedback posts translated for readers of other languages, on demand.
--
-- `posts.content_language` is the language a post is written in, as the AI
-- named it the first time a reader opened the post in another language: a
-- short BCP-47 tag, or 'und' when it could not tell. Null until then, and
-- cleared when the title or body changes.
--
-- `post_translations` keeps one translation per post and reader language. A
-- row made for a list holds the title only; a row made for the post page
-- holds the body too. `same_language` records a post already in that
-- language, so it is not asked again. `source_hash` covers the post's title
-- and body: a row whose hash no longer matches is stale and is refreshed the
-- next time it is read.
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "content_language" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "post_translations" (
  "id" uuid PRIMARY KEY NOT NULL,
  "post_id" uuid NOT NULL
    CONSTRAINT "post_translations_post_id_fkey"
    REFERENCES "posts"("id") ON DELETE cascade,
  "locale" text NOT NULL,
  "title" text NOT NULL,
  "content" text,
  "content_json" jsonb,
  "same_language" boolean DEFAULT false NOT NULL,
  "source_hash" text NOT NULL,
  "model" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "post_translations_post_locale_idx"
  ON "post_translations" ("post_id", "locale");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "post_translations_updated_at_idx"
  ON "post_translations" ("updated_at");
