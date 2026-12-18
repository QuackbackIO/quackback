-- @contract: additive
-- Whether a monitor's response time is charted on the public status page.
-- Off by default: a monitor shows its chart only once someone turns it on.
ALTER TABLE "status_components" ADD COLUMN IF NOT EXISTS "show_response_time" boolean DEFAULT false NOT NULL;
