-- Initialize extensions
-- This runs after the database is created, as POSTGRES_USER.

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS vector;

-- No grants here. POSTGRES_USER is the superuser that created pg_cron, so it
-- already has the cron schema, and the app schedules nothing through pg_cron.
-- A grant to a fixed role name fails when POSTGRES_USER is not 'postgres',
-- and a failed init script stops Postgres partway through its first start.
