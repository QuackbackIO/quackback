-- @contract: additive
-- Stored notifications carry public TypeIDs in JSON, while current access
-- checks join on indexed UUIDs. Decode only the selected recipient's references.
-- Old and new notifications share the same path, without a table rewrite.
-- Invalid targets are hidden, including non-canonical and overflowing suffixes.
CREATE OR REPLACE FUNCTION qb_notification_target_id(value text, prefix text)
RETURNS uuid
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $body$
DECLARE
  alphabet CONSTANT text := '0123456789abcdefghjkmnpqrstvwxyz';
  suffix text;
  digit integer;
  bits bit(128) := 0::bit(128);
BEGIN
  IF length(value) <> length(prefix) + 27 OR left(value, length(prefix)+1) <> prefix || '_' THEN
    RETURN NULL;
  END IF;
  suffix := right(value,26);
  FOR i IN 1..26 LOOP
    digit := strpos(alphabet,substr(suffix,i,1)) - 1;
    IF digit < 0 OR (i=1 AND digit>7) THEN RETURN NULL; END IF;
    bits := (bits << 5) | digit::bit(128);
  END LOOP;
  RETURN (lpad(to_hex(substring(bits,1,64)::bigint),16,'0') ||
          lpad(to_hex(substring(bits,65,64)::bigint),16,'0'))::uuid;
END
$body$;
