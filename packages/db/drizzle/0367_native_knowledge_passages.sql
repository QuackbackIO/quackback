-- @contract: additive
-- A pending row (ordinal -1) is a durable request to split the current body.
-- It contains no source text. The startup walks seed pre-existing long rows.
CREATE TABLE IF NOT EXISTS assistant_native_passages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id uuid CONSTRAINT assistant_native_passages_article_id_kb_articles_id_fk REFERENCES kb_articles(id) ON DELETE CASCADE,
  post_id uuid CONSTRAINT assistant_native_passages_post_id_posts_id_fk REFERENCES posts(id) ON DELETE CASCADE,
  changelog_id uuid CONSTRAINT assistant_native_passages_changelog_id_changelog_entries_id_fk REFERENCES changelog_entries(id) ON DELETE CASCADE,
  ordinal integer NOT NULL,
  heading text,
  content text NOT NULL DEFAULT '',
  embedding vector(1536),
  embedding_model text,
  embedding_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT native_passage_parent CHECK (num_nonnulls(article_id, post_id, changelog_id) = 1)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS native_passage_pending ON assistant_native_passages(created_at, id) WHERE ordinal = -1;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS native_passage_words ON assistant_native_passages USING gin(to_tsvector('simple',content));
--> statement-breakpoint
-- Invalidate synchronously across every writer, including imports and older replicas.
CREATE OR REPLACE FUNCTION refresh_native_passages() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (OLD.title, OLD.content, OLD.deleted_at)
    IS NOT DISTINCT FROM (NEW.title, NEW.content, NEW.deleted_at) THEN
    IF TG_TABLE_NAME = 'posts' THEN
      IF (NEW.moderation_state, NEW.canonical_post_id) IS NOT DISTINCT FROM
         (OLD.moderation_state, OLD.canonical_post_id) THEN RETURN NEW; END IF;
    ELSIF NEW.published_at IS NOT DISTINCT FROM OLD.published_at THEN
      RETURN NEW;
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    EXECUTE format('DELETE FROM assistant_native_passages WHERE %I = $1',TG_ARGV[0]) USING NEW.id;
  END IF;
  IF NEW.deleted_at IS NULL AND length(NEW.content) > 1200 THEN
    EXECUTE format('INSERT INTO assistant_native_passages (%I, ordinal) VALUES ($1, -1)',TG_ARGV[0]) USING NEW.id;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS native_passage_article ON assistant_native_passages(article_id, ordinal) WHERE article_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS native_passage_article_embedding_hnsw_idx ON assistant_native_passages USING hnsw(embedding vector_cosine_ops) WHERE article_id IS NOT NULL AND embedding IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER refresh_article_passages AFTER INSERT OR UPDATE OF title, content, deleted_at, published_at ON kb_articles
FOR EACH ROW EXECUTE FUNCTION refresh_native_passages('article_id');
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS native_passage_post ON assistant_native_passages(post_id, ordinal) WHERE post_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS native_passage_post_embedding_hnsw_idx ON assistant_native_passages USING hnsw(embedding vector_cosine_ops) WHERE post_id IS NOT NULL AND embedding IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER refresh_post_passages AFTER INSERT OR UPDATE OF title, content, deleted_at, moderation_state, canonical_post_id ON posts
FOR EACH ROW EXECUTE FUNCTION refresh_native_passages('post_id');
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS native_passage_changelog ON assistant_native_passages(changelog_id, ordinal) WHERE changelog_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS native_passage_changelog_embedding_hnsw_idx ON assistant_native_passages USING hnsw(embedding vector_cosine_ops) WHERE changelog_id IS NOT NULL AND embedding IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER refresh_changelog_passages AFTER INSERT OR UPDATE OF title, content, deleted_at, published_at ON changelog_entries
FOR EACH ROW EXECUTE FUNCTION refresh_native_passages('changelog_id');
