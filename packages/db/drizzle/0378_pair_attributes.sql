-- @contract: additive
-- The startup backfill walks existing pairs in short transactions. New
-- links copy their values in the link transaction and must never be replayed.
INSERT INTO upgrade_state (key, value)
VALUES ('pair_attributes_cutoff', clock_timestamp()::text)
ON CONFLICT (key) DO NOTHING;
