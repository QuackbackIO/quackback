-- @contract: safe-after 0.17.0 (the first release that reads only search_vector_v2; this file must ship in a later release than 0359, because servers still on the release before 0359 read search_vector during a rollout)
-- Drops the help center's first search columns. 0359 added search_vector_v2,
-- indexed with each language's own text-search config, and every reader moved
-- to it; nothing reads search_vector or its index once the release carrying
-- 0359 runs everywhere. 0326's guard skips its rebuild once search_vector_v2
-- exists, so a replay of 0326 never adds the dropped column back.

-- @replay: guarded-by the old column still existing; once it is dropped, a second run finds nothing to drop
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'kb_articles'::regclass AND attname = 'search_vector' AND NOT attisdropped
  ) THEN
    DROP INDEX IF EXISTS "kb_articles_search_vector_idx";
    ALTER TABLE "kb_articles" DROP COLUMN "search_vector";
  END IF;
END $$;

-- @replay: guarded-by the old column still existing; once it is dropped, a second run finds nothing to drop
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'kb_article_translations'::regclass AND attname = 'search_vector' AND NOT attisdropped
  ) THEN
    DROP INDEX IF EXISTS "kb_article_translations_search_vector_idx";
    ALTER TABLE "kb_article_translations" DROP COLUMN "search_vector";
  END IF;
END $$;
