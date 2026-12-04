-- @contract: additive
-- Email-only status subscribers. A visitor without an account subscribes with
-- an address; the subscription waits here until the emailed link is confirmed
-- (only the SHA-256 of the link's token is stored). A confirmed address
-- becomes a contact person with an ordinary status subscription.
CREATE TABLE IF NOT EXISTS "status_subscription_requests" (
  "id" uuid PRIMARY KEY NOT NULL,
  "email" text NOT NULL,
  "token_hash" text NOT NULL,
  "scope" text NOT NULL,
  "component_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "incident_id" uuid
    CONSTRAINT "status_subscription_requests_incident_id_status_incidents_id_fk"
    REFERENCES "status_incidents"("id") ON DELETE cascade,
  "expires_at" timestamp with time zone NOT NULL,
  "confirmed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "status_subscription_requests_token_hash_idx"
  ON "status_subscription_requests" ("token_hash");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_subscription_requests_email_idx"
  ON "status_subscription_requests" ("email");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_subscription_requests_expires_idx"
  ON "status_subscription_requests" ("expires_at");
--> statement-breakpoint

-- "Get updates for this incident": one person following one incident.
CREATE TABLE IF NOT EXISTS "status_incident_subscriptions" (
  "id" uuid PRIMARY KEY NOT NULL,
  "principal_id" uuid NOT NULL
    CONSTRAINT "status_incident_subscriptions_principal_id_principal_id_fk"
    REFERENCES "principal"("id") ON DELETE cascade,
  "incident_id" uuid NOT NULL
    CONSTRAINT "status_incident_subscriptions_incident_fk"
    REFERENCES "status_incidents"("id") ON DELETE cascade,
  "source" text NOT NULL,
  "unsubscribed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "status_incident_subscriptions_principal_incident_idx"
  ON "status_incident_subscriptions" ("principal_id", "incident_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "status_incident_subscriptions_incident_idx"
  ON "status_incident_subscriptions" ("incident_id");
