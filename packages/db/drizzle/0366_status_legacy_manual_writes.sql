-- @contract: additive
-- v0.16.1 writes status and its history row in the same transaction. Only
-- the history row distinguishes a manual/API edit from an incident or window.
-- New replicas record the computed public status, which can differ from the
-- manual choice even for a manual/API event. Never copy that result back.
ALTER TABLE status_component_events ADD COLUMN IF NOT EXISTS recomputed boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION status_legacy_manual_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE status_components SET manual_status = NEW.status
  WHERE id = NEW.component_id AND check_type = 'manual'
    AND status = NEW.status AND manual_status IS DISTINCT FROM NEW.status;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER status_legacy_manual_write AFTER INSERT ON status_component_events
  FOR EACH ROW WHEN (NOT NEW.recomputed AND NEW.source IN ('manual', 'api'))
  EXECUTE FUNCTION status_legacy_manual_write();
