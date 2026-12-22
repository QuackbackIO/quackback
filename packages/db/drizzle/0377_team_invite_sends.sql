-- @contract: additive
-- One row for every team invitation email: the first send and each resend. The
-- daily team invitation limit counts these rows, so canceling an invitation
-- does not make room for another. No foreign key: a send still counts after
-- its invitation is gone. Rows older than a day are dropped by later sends.
CREATE TABLE IF NOT EXISTS "team_invite_sends" (
  "invitation_id" uuid NOT NULL,
  "sent_at" timestamp with time zone NOT NULL,
  CONSTRAINT "team_invite_sends_pk" PRIMARY KEY ("invitation_id", "sent_at")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "team_invite_sends_sent_at_idx" ON "team_invite_sends" ("sent_at");
--> statement-breakpoint
-- Invitations sent in the last day keep their place. An earlier resend of one
-- cannot be told from its last send, so each counts once.
INSERT INTO "team_invite_sends" ("invitation_id", "sent_at")
SELECT "id", "last_sent_at"
FROM "invitation"
WHERE "kind" = 'team'
  AND "last_sent_at" > now() - interval '24 hours'
ON CONFLICT DO NOTHING;
