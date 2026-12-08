-- @contract: additive
-- Fills search_vector_v2 (0360) as each help center article and translation
-- is written, from its language, title and body. LOCALE_TO_REGCONFIG in
-- packages/db/src/schema/kb.ts generates the CASE; a test compares the two.
-- A server on the release before this one writes these rows during a rollout
-- too, and the trigger fills its writes the same way.
--
-- A database that ran an earlier build of 0360 has search_vector_v2 as a
-- stored generated column, already filled. DROP EXPRESSION keeps its values
-- and makes it the plain column every other database has, without rewriting
-- the table; on a plain column it does nothing.
--
-- Known, accepted difference: such a database also ran an earlier build of
-- 0326, which dropped and re-added kb_articles.search_vector with a CASE on
-- locale (ELSE english). It keeps that expression, as the table's last column,
-- where every other database has the English-only expression in its first
-- place. Making them alike would rewrite kb_articles, which this fix exists to
-- avoid. Search reads search_vector only for 'en' rows whose search_vector_v2
-- is NULL, and both expressions index 'en' alike; on such a database the
-- earlier 0360 already filled every search_vector_v2. The later migration
-- that drops search_vector must use DROP COLUMN IF EXISTS, which removes it on
-- every database whatever its expression or position.
--
-- Replay-safe: DROP EXPRESSION IF EXISTS, and CREATE OR REPLACE for the
-- functions and the triggers.
ALTER TABLE "kb_articles" ALTER COLUMN "search_vector_v2" DROP EXPRESSION IF EXISTS;
--> statement-breakpoint
ALTER TABLE "kb_article_translations" ALTER COLUMN "search_vector_v2" DROP EXPRESSION IF EXISTS;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kb_search_vector_v2("locale" text, "title" text, "content" text) RETURNS tsvector
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN setweight(to_tsvector(CASE locale WHEN 'en' THEN 'english'::regconfig WHEN 'de' THEN 'german'::regconfig WHEN 'fr' THEN 'french'::regconfig WHEN 'es' THEN 'spanish'::regconfig WHEN 'ar' THEN 'arabic'::regconfig WHEN 'ru' THEN 'russian'::regconfig WHEN 'nl' THEN 'dutch'::regconfig WHEN 'pt-br' THEN 'portuguese'::regconfig WHEN 'pt-pt' THEN 'portuguese'::regconfig WHEN 'da' THEN 'danish'::regconfig WHEN 'el' THEN 'greek'::regconfig WHEN 'fi' THEN 'finnish'::regconfig WHEN 'hu' THEN 'hungarian'::regconfig WHEN 'id' THEN 'indonesian'::regconfig WHEN 'it' THEN 'italian'::regconfig WHEN 'lt' THEN 'lithuanian'::regconfig WHEN 'nb' THEN 'norwegian'::regconfig WHEN 'ro' THEN 'romanian'::regconfig WHEN 'sv' THEN 'swedish'::regconfig WHEN 'tr' THEN 'turkish'::regconfig WHEN 'ca' THEN 'catalan'::regconfig WHEN 'hi' THEN 'hindi'::regconfig WHEN 'sr' THEN 'serbian'::regconfig ELSE 'simple'::regconfig END, coalesce(title, '')), 'A') || setweight(to_tsvector(CASE locale WHEN 'en' THEN 'english'::regconfig WHEN 'de' THEN 'german'::regconfig WHEN 'fr' THEN 'french'::regconfig WHEN 'es' THEN 'spanish'::regconfig WHEN 'ar' THEN 'arabic'::regconfig WHEN 'ru' THEN 'russian'::regconfig WHEN 'nl' THEN 'dutch'::regconfig WHEN 'pt-br' THEN 'portuguese'::regconfig WHEN 'pt-pt' THEN 'portuguese'::regconfig WHEN 'da' THEN 'danish'::regconfig WHEN 'el' THEN 'greek'::regconfig WHEN 'fi' THEN 'finnish'::regconfig WHEN 'hu' THEN 'hungarian'::regconfig WHEN 'id' THEN 'indonesian'::regconfig WHEN 'it' THEN 'italian'::regconfig WHEN 'lt' THEN 'lithuanian'::regconfig WHEN 'nb' THEN 'norwegian'::regconfig WHEN 'ro' THEN 'romanian'::regconfig WHEN 'sv' THEN 'swedish'::regconfig WHEN 'tr' THEN 'turkish'::regconfig WHEN 'ca' THEN 'catalan'::regconfig WHEN 'hi' THEN 'hindi'::regconfig WHEN 'sr' THEN 'serbian'::regconfig ELSE 'simple'::regconfig END, coalesce(content, '')), 'B');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kb_search_vector_v2_fill() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.search_vector_v2 := kb_search_vector_v2(NEW.locale, NEW.title, NEW.content);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER kb_articles_search_vector_v2_fill BEFORE INSERT OR UPDATE OF locale, title, content ON kb_articles
  FOR EACH ROW EXECUTE FUNCTION kb_search_vector_v2_fill();
--> statement-breakpoint
CREATE OR REPLACE TRIGGER kb_article_translations_search_vector_v2_fill BEFORE INSERT OR UPDATE OF locale, title, content ON kb_article_translations
  FOR EACH ROW EXECUTE FUNCTION kb_search_vector_v2_fill();
