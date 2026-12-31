-- @contract: additive
-- Changelog entries in more than one language.
--
-- `changelog_entries.locale` is the language an entry's own title and body
-- are written in. An entry keeps it when the workspace's main language
-- changes. Entries that exist when the column is added were written in the
-- main language: the one in settings.language_config, else the help center's
-- default language, else English. A stored value that is not shaped like a
-- language tag counts as unset, as do settings that are not valid JSON.
--
-- `changelog_entries.text_revision` counts changes to an entry's title and
-- body, so a version made from an older revision shows as needing an update.
-- @replay: guarded-by changelog_entries.locale not existing yet; once it exists the whole block is skipped
DO $$
DECLARE
  main_language text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'changelog_entries'::regclass
      AND attname = 'locale'
      AND NOT attisdropped
  ) THEN
    ALTER TABLE "changelog_entries" ADD COLUMN "locale" text NOT NULL DEFAULT 'en';
    BEGIN
      SELECT lower(language_config::jsonb ->> 'mainLanguage') INTO main_language
      FROM "settings" LIMIT 1;
    EXCEPTION WHEN others THEN
      main_language := NULL;
    END;
    IF main_language IS NULL OR main_language !~ '^[a-z]{2,3}(-[a-z0-9]{2,8})?$' THEN
      BEGIN
        SELECT lower(help_center_config::jsonb -> 'locales' ->> 'default') INTO main_language
        FROM "settings" LIMIT 1;
      EXCEPTION WHEN others THEN
        main_language := NULL;
      END;
    END IF;
    IF main_language ~ '^[a-z]{2,3}(-[a-z0-9]{2,8})?$' AND main_language <> 'en' THEN
      UPDATE "changelog_entries" SET "locale" = main_language;
    END IF;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "changelog_entries" ADD COLUMN IF NOT EXISTS "text_revision" integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
-- One version of an entry per further language. `status` is the version's
-- own: a published version shows to readers of its language once the entry
-- itself is published. `source_revision` is the entry's text_revision the
-- version was made from, and `source_text` the entry's title and body at that
-- revision. `check_result` holds the checks on an AI draft.
CREATE TABLE IF NOT EXISTS "changelog_entry_translations" (
  "id" uuid PRIMARY KEY NOT NULL,
  "changelog_entry_id" uuid NOT NULL
    CONSTRAINT "changelog_entry_translations_entry_fkey"
    REFERENCES "changelog_entries"("id") ON DELETE cascade,
  "locale" text NOT NULL,
  "title" text NOT NULL,
  "content" text DEFAULT '' NOT NULL,
  "content_json" jsonb,
  "status" text DEFAULT 'draft' NOT NULL,
  "source_revision" integer DEFAULT 1 NOT NULL,
  "source_text" jsonb,
  "check_result" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "changelog_entry_translations_entry_locale_idx"
  ON "changelog_entry_translations" ("changelog_entry_id", "locale");
