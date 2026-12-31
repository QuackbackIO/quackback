-- @contract: additive
-- Help center keyword search with each language's text-search config: a
-- language with a stemmer is indexed with it, and one without (Polish,
-- Ukrainian, Thai, Chinese) indexes its words as written ('simple'), never
-- with English word rules.
--
-- The vector is its own column, search_vector_v2, beside search_vector: a
-- release before this one reads search_vector and this one reads
-- search_vector_v2. It is a plain column, so adding it rewrites nothing: 0361
-- adds the trigger that fills it on every write, a startup backfill fills the
-- rows stored before it (help-center-search-vector.backfill.ts), and its
-- indexes are built before the server listens (CONCURRENT_INDEX_SPECS).
-- Readers compute the vector of a row the backfill has not reached yet.
ALTER TABLE "kb_articles" ADD COLUMN IF NOT EXISTS "search_vector_v2" "tsvector";
ALTER TABLE "kb_article_translations" ADD COLUMN IF NOT EXISTS "search_vector_v2" "tsvector";
