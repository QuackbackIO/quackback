-- @contract: additive
-- The interface language of the Messenger or portal a visitor wrote a
-- conversation's first message from, so a workflow can send its messages in
-- that language before anything else is known about the visitor. Null for
-- conversations that already exist, and for those started by email.
ALTER TABLE "conversations"
  ADD COLUMN IF NOT EXISTS "visitor_locale" text;
