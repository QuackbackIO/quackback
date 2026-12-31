-- @contract: additive
-- During a rolling deploy or a rollback, a replica on the build before 0333
-- edits a snippet's `audience` or a guidance rule's `agent` and knows nothing
-- of the availability flags. Readers trust a set flag over the legacy column,
-- so such an edit would be ignored for good once the backfill had filled the
-- flags (a rule moved from the Agent to Copilot would stay customer-facing).
--
-- These triggers make a legacy-only edit win: when the legacy column changes
-- and neither flag changes in the same statement, both flags go back to NULL,
-- so every reader derives them from the new legacy value again (and the
-- backfill's follow-up walk may fill them from it). A write from this build
-- always sets the flags with a legacy value derived from them, so it is never
-- caught. Replay-safe: CREATE OR REPLACE for the functions and the triggers.
CREATE OR REPLACE FUNCTION assistant_snippets_legacy_audience_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.audience IS DISTINCT FROM OLD.audience
    AND NEW.available_to_agent IS NOT DISTINCT FROM OLD.available_to_agent
    AND NEW.available_to_copilot IS NOT DISTINCT FROM OLD.available_to_copilot THEN
    NEW.available_to_agent := NULL;
    NEW.available_to_copilot := NULL;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER assistant_snippets_legacy_audience BEFORE UPDATE OF audience ON assistant_snippets
  FOR EACH ROW EXECUTE FUNCTION assistant_snippets_legacy_audience_write();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION assistant_guidance_legacy_agent_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.agent IS DISTINCT FROM OLD.agent
    AND NEW.available_to_agent IS NOT DISTINCT FROM OLD.available_to_agent
    AND NEW.available_to_copilot IS NOT DISTINCT FROM OLD.available_to_copilot THEN
    NEW.available_to_agent := NULL;
    NEW.available_to_copilot := NULL;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE TRIGGER assistant_guidance_rules_legacy_agent BEFORE UPDATE OF agent ON assistant_guidance_rules
  FOR EACH ROW EXECUTE FUNCTION assistant_guidance_legacy_agent_write();
