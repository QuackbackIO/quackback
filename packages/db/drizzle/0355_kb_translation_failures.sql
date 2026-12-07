-- @contract: additive
-- Automatic AI translations of help center articles that failed. One row per
-- article and language while the latest automatic attempt at the article's
-- current text (source_revision = kb_articles.text_revision) failed.
-- next_retry_at spaces the daily catch-up's attempts out: 1, 3 and 7 days
-- after the first three failures, then every 30 days. Any translation written
-- for the language deletes the row; a newer article revision starts over.
CREATE TABLE IF NOT EXISTS "kb_translation_failures" (
  "article_id" uuid NOT NULL
    CONSTRAINT "kb_translation_failures_article_id_kb_articles_id_fk"
    REFERENCES "kb_articles"("id") ON DELETE CASCADE,
  "locale" text NOT NULL,
  "source_revision" integer NOT NULL,
  "failures" integer NOT NULL DEFAULT 1,
  "last_failed_at" timestamp with time zone NOT NULL DEFAULT now(),
  "next_retry_at" timestamp with time zone NOT NULL,
  CONSTRAINT "kb_translation_failures_article_id_locale_pk" PRIMARY KEY ("article_id", "locale")
);
