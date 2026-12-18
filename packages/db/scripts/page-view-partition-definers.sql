-- Optional SECURITY DEFINER helpers for page_views partition maintenance when
-- the application connects as a runtime role that does not own public.page_views.
--
-- Postgres lets only the owner of a partitioned table create or drop its
-- partitions. Where deployments separate the migration/owner role from the
-- runtime role, the daily page-view-partitions job and insert repair fail with
-- "permission denied for schema public".
--
-- Run this script once per database AS THE OWNER OF public.page_views (typically
-- the migration role), then grant EXECUTE to the runtime role:
--
--   GRANT EXECUTE ON FUNCTION
--     public.qb_page_view_partitions_ensure(integer, integer),
--     public.qb_page_view_partition_ensure_day(date),
--     public.qb_page_view_partitions_drop_before(integer)
--   TO <runtime_role>;
--
-- packages/db/src/page-view-partitions.ts detects these functions via
-- to_regprocedure() and calls them when present, falling back to direct DDL
-- when they are not installed. Idempotent: re-running replaces the function
-- bodies while preserving existing grants.

CREATE OR REPLACE FUNCTION public.qb_page_view_partitions_ensure(p_from integer, p_to integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  d date;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_from < -7 OR p_to > 62 OR p_from > p_to THEN
    RAISE EXCEPTION 'page_views partition window % .. % is outside -7 .. 62', p_from, p_to;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('page_views partition ddl'));
  FOR i IN p_from..p_to LOOP
    d := current_date + i;
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.page_views FOR VALUES FROM (%L) TO (%L)',
      'page_views_' || to_char(d, 'YYYYMMDD'), d, d + 1
    );
  END LOOP;
END
$fn$;

CREATE OR REPLACE FUNCTION public.qb_page_view_partition_ensure_day(p_day date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF p_day IS NULL OR p_day < current_date - 31 OR p_day > current_date + 36500 THEN
    RAISE EXCEPTION 'page_views partition day % is outside current_date -31 .. +36500', p_day;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('page_views partition ddl'));
  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.page_views FOR VALUES FROM (%L) TO (%L)',
    'page_views_' || to_char(p_day, 'YYYYMMDD'), p_day, p_day + 1
  );
END
$fn$;

-- Drops only children of public.page_views named page_views_YYYYMMDD whose day
-- is before current_date - p_retention_days. The 30-day floor prevents a caller
-- from accidentally emptying recent data.
CREATE OR REPLACE FUNCTION public.qb_page_view_partitions_drop_before(p_retention_days integer)
RETURNS SETOF text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  cutoff text;
  child text;
BEGIN
  IF p_retention_days IS NULL OR p_retention_days < 30 OR p_retention_days > 3650 THEN
    RAISE EXCEPTION 'page_views retention % days is outside 30 .. 3650', p_retention_days;
  END IF;
  cutoff := to_char(current_date - p_retention_days, 'YYYYMMDD');
  PERFORM pg_advisory_xact_lock(hashtext('page_views partition ddl'));
  FOR child IN
    SELECT c.relname
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE i.inhparent = 'public.page_views'::regclass
       AND n.nspname = 'public'
       AND c.relname ~ '^page_views_[0-9]{8}$'
       AND substring(c.relname from 12) < cutoff
     ORDER BY c.relname
  LOOP
    EXECUTE format('DROP TABLE IF EXISTS public.%I', child);
    RETURN NEXT child;
  END LOOP;
END
$fn$;

REVOKE ALL ON FUNCTION public.qb_page_view_partitions_ensure(integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.qb_page_view_partition_ensure_day(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.qb_page_view_partitions_drop_before(integer) FROM PUBLIC;
