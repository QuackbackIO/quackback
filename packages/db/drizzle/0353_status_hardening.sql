-- @contract: additive
-- The minimum hold a person's action gives a Not posted incident (a dismissal
-- undone, a hidden monitor shown): until hold_until, a post asked for with no
-- person (a workflow's Post step, an API key, an AI assistant) never brings
-- its posting time forward.
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "hold_until" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "status_group_drafts" ADD COLUMN IF NOT EXISTS "hold_until" timestamp with time zone;
