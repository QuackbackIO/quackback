-- @contract: additive
-- Why a monitor downtime ended: 'recovered' when the monitor came back Up,
-- 'check_changed' when an edit to what the monitor checks closed it. Null
-- while the downtime is open.
ALTER TABLE "status_monitor_downtimes" ADD COLUMN IF NOT EXISTS "end_reason" text;
