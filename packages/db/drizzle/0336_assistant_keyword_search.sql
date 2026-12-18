-- @contract: additive
-- Word search for Quackback AI: the assistant matches a question's words, any
-- of them, with Postgres full-text search in the 'simple' configuration (no
-- stemming or stopwords, so it works for a workspace in any language). These
-- are the GIN expression indexes for the two small tables it searches; each
-- expression is written exactly as the search writes it. The passage and
-- conversation-summary indexes are on tables that grow large, so they are
-- built in the background after boot (DEFERRED_INDEX_SPECS) instead.
-- No generated column: that would rewrite the table on upgrade.
CREATE INDEX IF NOT EXISTS "assistant_snippets_fts_idx" ON "assistant_snippets" USING gin (to_tsvector('simple', "title" || ' ' || "content"));
--> statement-breakpoint
-- The content is capped so a huge entry cannot pass the tsvector size limit.
CREATE INDEX IF NOT EXISTS "changelog_entries_simple_fts_idx" ON "changelog_entries" USING gin (to_tsvector('simple', "title" || ' ' || left("content", 100000)));
