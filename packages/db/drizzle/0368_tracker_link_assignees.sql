-- Optional display metadata. Older workspaces keep their existing links as-is.
ALTER TABLE post_external_links
  ADD COLUMN IF NOT EXISTS remote_assignee_name text,
  ADD COLUMN IF NOT EXISTS remote_assignee_avatar_url text;
--> statement-breakpoint
ALTER TABLE ticket_external_links
  ADD COLUMN IF NOT EXISTS remote_assignee_name text,
  ADD COLUMN IF NOT EXISTS remote_assignee_avatar_url text;
