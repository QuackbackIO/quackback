-- Existing threads have no reliable original recipient. Only new mail
-- records one, so this remains a metadata-only change on conversations.
ALTER TABLE "conversations"
  ADD COLUMN IF NOT EXISTS "inbound_address" text,
  ADD COLUMN IF NOT EXISTS "inbound_routing_held" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "email_inbound_addresses" (
  "channel_account_id" uuid NOT NULL,
  "address" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "email_inbound_addresses_pkey" PRIMARY KEY ("channel_account_id", "address"),
  CONSTRAINT "email_inbound_addresses_account_fkey" FOREIGN KEY ("channel_account_id")
    REFERENCES "channel_accounts"("id") ON DELETE CASCADE,
  CONSTRAINT "email_inbound_addresses_normalized" CHECK (address <> '' AND address = lower(btrim(address)))
);
