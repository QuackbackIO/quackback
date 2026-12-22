-- @contract: additive
-- A missing choice on an old schedule must never mean "send". Recover the
-- choice only at upgrade time. Jobs that appear later cannot lift a hold.
-- @replay: guarded-by notify_on_publish being absent, so a replay skips both the column and the backfill
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'changelog_entries'::regclass
      AND attname = 'notify_on_publish'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE changelog_entries ADD COLUMN notify_on_publish boolean;

    -- Drafts haven't been scheduled yet. Keep the editor's usual default.
    UPDATE changelog_entries SET notify_on_publish = true
    WHERE published_at IS NULL AND notified_at IS NULL;

    -- Before this migration only the delayed job held the choice. Match a live
    -- job to its entry and schedule. Unknown or stale choices stay NULL for review.
    -- The job key uses a TypeID: two zero bits then the UUID in Crockford base32.
    WITH schedules AS (
      SELECT id, published_at, updated_at, (
        SELECT 'changelog_' || string_agg(substr('0123456789abcdefghjkmnpqrstvwxyz',
          1 + substring(bits FROM pos FOR 5)::int, 1), '' ORDER BY pos)
        FROM generate_series(1, 130, 5) AS pos
      ) AS entry_key
      FROM (
        SELECT id, published_at, updated_at, B'00' || ('x' || replace(id::text, '-', ''))::bit(128) AS bits
        FROM changelog_entries
        WHERE published_at IS NOT NULL AND notified_at IS NULL
      ) AS unclaimed
    )
    UPDATE changelog_entries AS entry
    SET notify_on_publish = (job.payload #> '{config,notify}')::boolean
    FROM schedules AS s
    JOIN job_queue AS job ON job.queue = 'events'
      AND job.dedupe_key = 'changelog-publish--' || s.entry_key
      AND job.status IN ('pending', 'running')
      AND job.payload->>'hookType' = '__changelog_publish__'
      AND job.payload #>> '{config,changelogId}' = s.entry_key
      AND jsonb_typeof(job.payload #> '{config,notify}') = 'boolean'
      AND job.created_at >= s.updated_at
      AND job.run_at BETWEEN s.published_at - interval '2 seconds' AND s.published_at + interval '2 seconds'
    WHERE entry.id = s.id;
  END IF;
END $$;
