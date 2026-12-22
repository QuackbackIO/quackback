-- @contract: additive
-- One row for every portal invitation email: the first send, each resend and
-- each release of a held invitation. The daily invitation limit counts these
-- rows, so a resend takes a place of its own. No foreign key: a send still
-- counts after its invitation is gone. Rows older than a day are pruned.
CREATE TABLE IF NOT EXISTS "portal_invite_sends" (
  "invitation_id" uuid NOT NULL,
  "sent_at" timestamp with time zone NOT NULL,
  CONSTRAINT "portal_invite_sends_pk" PRIMARY KEY ("invitation_id", "sent_at")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "portal_invite_sends_sent_at_idx" ON "portal_invite_sends" ("sent_at");
--> statement-breakpoint
-- Invitations sent in the last day keep their place. An earlier resend of one
-- cannot be told from its last send, so each counts once.
INSERT INTO "portal_invite_sends" ("invitation_id", "sent_at")
SELECT "id", "last_sent_at"
FROM "invitation"
WHERE "kind" = 'portal'
  AND "last_sent_at" > now() - interval '24 hours'
ON CONFLICT DO NOTHING;
