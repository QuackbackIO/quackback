-- @contract: additive
-- A portal invitation over the workspace's daily invitation limit is held
-- (status 'held') and sent when the limit allows. The personal message typed
-- with it waits here until that send, then the column is cleared.
ALTER TABLE "invitation" ADD COLUMN IF NOT EXISTS "held_message" text;
