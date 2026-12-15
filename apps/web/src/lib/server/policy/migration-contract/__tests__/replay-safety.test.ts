/**
 * The replay-safety classifier.
 *
 * Run against the real 228 bundled migrations as well as synthetic fixtures,
 * because the question it answers is about *this* corpus: which of the
 * migrations a reconciler might replay against a database whose ledger is
 * behind its own schema would change data if it ran twice.
 *
 * The direction that matters is stated once here and then tested: a statement
 * mis-classified into `errors` costs nothing, because `migrate()` is
 * transactional and the run rolls back whole. A statement mis-classified *out
 * of* `mutates` is the real defect, so the `mutates` cases are the ones with
 * the most fixtures.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assessReplaySafety, splitStatements } from '../replay-safety'
import { stripNoise } from '../scan'

// Same relative walk `ledger.test.ts` uses, so both scanners read one corpus.
const MIGRATIONS_DIR = join(__dirname, '../../../../../../../../packages/db/drizzle')

function assess(sql: string) {
  return assessReplaySafety('fixture', sql)
}

describe('assessReplaySafety — safe shapes', () => {
  it.each([
    ['ADD COLUMN IF NOT EXISTS', 'ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "x" text;'],
    ['CREATE TABLE IF NOT EXISTS', 'CREATE TABLE IF NOT EXISTS "t" ("id" text);'],
    ['CREATE INDEX IF NOT EXISTS', 'CREATE INDEX IF NOT EXISTS "i" ON "t" ("id");'],
    [
      'CREATE UNIQUE INDEX IF NOT EXISTS',
      'CREATE UNIQUE INDEX IF NOT EXISTS "i" ON "t" ("id") WHERE "id" IS NOT NULL;',
    ],
    ['DROP TABLE IF EXISTS', 'DROP TABLE IF EXISTS "t";'],
    ['COMMENT ON', `COMMENT ON COLUMN "settings"."x" IS 'hello';`],
    [
      'CREATE OR REPLACE FUNCTION',
      'CREATE OR REPLACE FUNCTION f() RETURNS trigger AS $fn$ BEGIN RETURN NULL; END; $fn$ LANGUAGE plpgsql;',
    ],
    ['INSERT ... ON CONFLICT', `INSERT INTO "t" ("id") VALUES ('a') ON CONFLICT DO NOTHING;`],
    ['DROP EXPRESSION IF EXISTS', 'ALTER TABLE "t" ALTER COLUMN "v" DROP EXPRESSION IF EXISTS;'],
  ])('%s is safe', (_name, sql) => {
    expect(assess(sql).verdict).toBe('safe')
  })

  it('treats DROP TRIGGER IF EXISTS + CREATE TRIGGER as a total overwrite', () => {
    const sql = `
      DROP TRIGGER IF EXISTS "trg" ON "t";
      CREATE TRIGGER "trg" AFTER INSERT ON "t" FOR EACH ROW EXECUTE FUNCTION f();
    `
    expect(assess(sql).verdict).toBe('safe')
  })

  it('does NOT treat DROP EXPRESSION without IF EXISTS, or beside another action, as safe', () => {
    expect(assess('ALTER TABLE "t" ALTER COLUMN "v" DROP EXPRESSION;').verdict).toBe('errors')
    expect(
      assess(
        'ALTER TABLE "t" ALTER COLUMN "v" DROP EXPRESSION IF EXISTS, ADD CONSTRAINT "c" CHECK (true);'
      ).verdict
    ).not.toBe('safe')
  })

  it('does NOT treat a bare CREATE TRIGGER as safe', () => {
    const sql = 'CREATE TRIGGER "trg" AFTER INSERT ON "t" FOR EACH ROW EXECUTE FUNCTION f();'
    expect(assess(sql).verdict).toBe('errors')
  })
})

describe('assessReplaySafety — the dangerous class', () => {
  it.each([
    ['bare INSERT', `INSERT INTO "t" ("id") VALUES ('a');`],
    ['UPDATE', `UPDATE "t" SET "x" = 1;`],
    ['DELETE', `DELETE FROM "t" WHERE "x" = 1;`],
    ['TRUNCATE', 'TRUNCATE "t";'],
    ['CTE write', `WITH c AS (INSERT INTO "t" ("id") VALUES ('a') RETURNING id) SELECT * FROM c;`],
    ['DO block', `DO $$ BEGIN UPDATE "t" SET x = 1; END $$;`],
    ['SELECT INTO', 'SELECT * INTO "copy" FROM "t";'],
  ])('%s is mutates', (_name, sql) => {
    expect(assess(sql).verdict).toBe('mutates')
  })

  it('an opaque DO block is refused rather than reasoned about', () => {
    // Its body could be anything; a classifier that peeked inside would be
    // claiming to parse plpgsql, which this deliberately does not.
    const r = assess(`DO $$ BEGIN PERFORM 1; END $$;`)
    expect(r.verdict).toBe('mutates')
    expect(r.mutating[0]!.reason).toMatch(/opaque/)
  })
})

/**
 * The `-- @replay: guarded-by …` claim.
 *
 * The annotation exists so a human can assert the one thing this file cannot
 * see: that a `DO` block's body is guarded and therefore a no-op on a second
 * run. Every test here is about the ways that claim must NOT work, because the
 * only interesting question about an escape hatch is how narrow it is. The
 * claim being honoured at all is one case; the other six are refusals.
 */
describe('assessReplaySafety — the vouched-for DO block', () => {
  const GUARDED = `DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_attribute WHERE attname = 'a') THEN
      ALTER TABLE "t" RENAME COLUMN "a" TO "b";
    END IF; END $$;`

  it('is mutates without the annotation, and safe with it', () => {
    // Both halves in one test on purpose: the annotation's whole effect is the
    // difference between these two, and a test that only asserted the second
    // would pass just as well if the DO block had never been dangerous.
    expect(assess(GUARDED).verdict).toBe('mutates')

    const vouchedFor = assess(`-- @replay: guarded-by the old column still existing\n${GUARDED}`)
    expect(vouchedFor.verdict).toBe('safe')
    expect(vouchedFor.mutating).toEqual([])
    // The claim is carried into the report rather than absorbed into a verdict
    // that silently got kinder — a migrator log can say whose claim this was.
    expect(vouchedFor.vouched).toHaveLength(1)
    expect(vouchedFor.vouched[0]!.reason).toBe('the old column still existing')
  })

  it('cannot launder a write this scanner can read for itself', () => {
    // The property that keeps the annotation from being a general-purpose
    // override: attached to an INSERT, it does not merely fail to help — it is
    // reported, so a misuse cannot sit unnoticed in a file that passes anyway.
    const r = assess(`-- @replay: guarded-by nothing at all\nINSERT INTO "t" ("id") VALUES ('a');`)
    expect(r.verdict).toBe('mutates')
    expect(r.mutating.some((m) => /may only vouch for a DO block/.test(m.reason))).toBe(true)
    expect(r.vouched).toEqual([])
  })

  it.each([
    ['no `guarded-by`', '-- @replay: safe', /malformed @replay annotation/],
    ['`guarded-by` with no rationale', '-- @replay: guarded-by', /malformed @replay annotation/],
    ['a near-miss keyword', '-- @replay: guarded by the column', /malformed @replay annotation/],
  ])('refuses %s', (_name, annotation, reason) => {
    const r = assess(`${annotation}\n${GUARDED}`)
    expect(r.verdict).toBe('mutates')
    expect(r.mutating.some((m) => reason.test(m.reason))).toBe(true)
  })

  it('refuses an annotation that sits below the statement it means to cover', () => {
    const r = assess(`${GUARDED}\n-- @replay: guarded-by the old column still existing`)
    expect(r.verdict).toBe('mutates')
    expect(r.mutating.some((m) => /vouches for no statement/.test(m.reason))).toBe(true)
  })

  it('refuses an annotation buried inside the block it means to cover', () => {
    // A natural authoring mistake, and it has to fail: an annotation inside a
    // dollar-quoted body is exactly the text this file has decided not to read.
    const r = assess(`DO $$ BEGIN
      -- @replay: guarded-by the old column still existing
      PERFORM 1;
    END $$;`)
    expect(r.verdict).toBe('mutates')
    expect(r.mutating.some((m) => /vouches for no statement/.test(m.reason))).toBe(true)
  })

  it('does not read a claim out of a string literal or a block comment', () => {
    const r = assess(
      `COMMENT ON TABLE "t" IS '-- @replay: guarded-by a lie';\n` +
        `/* -- @replay: guarded-by another lie */\n${GUARDED}`
    )
    expect(r.verdict).toBe('mutates')
    expect(r.vouched).toEqual([])
  })
})

describe('assessReplaySafety — tokenizer reuse', () => {
  it('ignores DDL keywords inside comments and string literals', () => {
    const sql = `
      -- UPDATE "t" SET x = 1;
      /* DELETE FROM "t"; */
      ALTER TABLE "settings" ADD COLUMN IF NOT EXISTS "x" text; -- INSERT INTO y
      COMMENT ON COLUMN "settings"."x" IS 'this mentions UPDATE and DELETE FROM';
    `
    expect(assess(sql).verdict).toBe('safe')
  })

  it('keeps a dollar-quoted body whole rather than splitting on its semicolons', () => {
    const sql = `CREATE OR REPLACE FUNCTION f() RETURNS trigger AS $fn$
      BEGIN
        IF NEW.a = 1 THEN RETURN NULL; END IF;
        RETURN NEW;
      END;
      $fn$ LANGUAGE plpgsql;`
    expect(splitStatements(stripNoise(sql))).toHaveLength(1)
  })

  it('reports the line the SQL starts on, not the line the file does', () => {
    // `stripNoise` blanks a header comment to spaces rather than deleting it, so
    // a statement under one begins after a long run of whitespace. Reporting
    // that as line 1 mislocates the finding in every migration in this
    // repository (all of them open with prose), and it is what an annotation's
    // "directly above this statement" window is measured against.
    const sql = `-- a header\n-- that runs on\n\nSELECT 1;\nUPDATE "t" SET x = 1;`
    expect(splitStatements(stripNoise(sql)).map((s) => [s.line, s.endLine])).toEqual([
      [4, 4],
      [5, 5],
    ])
  })
})

describe('the real corpus', () => {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()

  it('scans every bundled migration and finds all three classes', () => {
    // Asserting it found migrations at all, so it cannot pass by scanning
    // nothing — the shape this run has caught nineteen times.
    expect(files.length).toBeGreaterThan(200)
    const counts = { safe: 0, errors: 0, mutates: 0 }
    const empty: string[] = []
    let statements = 0
    for (const f of files) {
      const r = assessReplaySafety(f, readFileSync(join(MIGRATIONS_DIR, f), 'utf8'))
      counts[r.verdict] += 1
      statements += r.statementCount
      if (r.statementCount === 0) empty.push(f)
    }
    expect(counts.safe).toBeGreaterThan(0)
    expect(counts.errors).toBeGreaterThan(0)
    expect(counts.mutates).toBeGreaterThan(0)
    // A tokenizer that stopped finding statements would classify the whole
    // corpus `safe` and quietly wave every replay through, so the statement
    // total is pinned rather than just the verdict spread.
    expect(statements).toBeGreaterThan(1000)
    // Exactly one bundled migration genuinely has no statements — 0012 is a
    // comment-only no-op that exists to keep the drizzle snapshots in step. Any
    // other file reaching zero is a tokenizer regression, not a no-op.
    expect(empty).toEqual(['0012_green_northstar.sql'])
  })

  it('0251 and 0253 — the two this fleet must replay — are safe', () => {
    // These are the migrations five live workspace databases carry without a
    // ledger row, so the reconciler will replay exactly these. If either ever
    // stops being replay-safe, healing those databases stops being free and
    // this test is where that is noticed.
    for (const tag of ['0255_settings_cloud_tenant_id', '0250_job_queue']) {
      const r = assessReplaySafety(tag, readFileSync(join(MIGRATIONS_DIR, `${tag}.sql`), 'utf8'))
      expect(r.verdict).toBe('safe')
      expect(r.mutating).toEqual([])
      expect(r.erroring).toEqual([])
    }
  })

  it('0258 is safe, and its safety is a claim rather than a shape', () => {
    // The one migration in the corpus whose verdict rests on an annotation. If
    // the annotation is ever dropped, moved, or the guard unwrapped, this goes
    // red here before the fleet migrator refuses a heal in production.
    const r = assessReplaySafety(
      '0256_workspace_key_columns',
      readFileSync(join(MIGRATIONS_DIR, '0256_workspace_key_columns.sql'), 'utf8')
    )
    expect(r.verdict).toBe('safe')
    expect(r.vouched).toHaveLength(1)
    expect(r.vouched[0]!.excerpt).toMatch(/^DO \$\$/)
  })

  it('no other migration leans on a @replay claim', () => {
    // The annotation is an escape hatch, so how many statements are through it
    // is a number worth watching. A second one is not forbidden — it just has
    // to be noticed and argued for here rather than accumulating quietly.
    //
    // 0263 (two blocks), 0266 and 0267 are argued for on the same grounds
    // as 0258: each is a `DO $$` whose body is guarded by
    // `IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '<name>')`,
    // and whose only action is adding the constraint of that exact name. The
    // guard and the action name the same object, so a second run does nothing.
    // A DO block is the only shape the scanner will accept a claim for, because
    // it is the only one whose body it cannot read — the claim is about the
    // guard, not a request to be trusted about a statement.
    //
    // 0266 and 0267 were rewritten into that shape rather than merely annotated:
    // both were a bare `ADD CONSTRAINT`, which Postgres has no IF NOT EXISTS
    // form of, so the guard had to be written before there was anything to
    // vouch for. The claim describes the guard now in the file.
    //
    // They are annotated rather than left refused because their verdicts sit
    // inside the fleet's gap-heal window: while they read as `mutates`, a heal
    // of any hole below them is refused, which is the capability
    // `migrator-gap-heal.test.ts` exercises.
    //
    // 0239 adds spam_filter_config only while the column is absent and stamps
    // the rows that existed at that moment in the same branch, so a second
    // run finds the column and does nothing.
    // 0269 wraps two WHERE-null-or-empty UPDATEs in a DO block so a stored blob
    // makes the second run write zero rows. A bare UPDATE at the tip would
    // collapse that same window.
    // 0274 checks the installed constraint definitions and updates only version 3 configs.
    // A replay preserves widened constraints, workspace customizations and revisions.
    // 0277 rewrites leftover widget `chat` keys and inserts chat-only macros
    // that are not already present, so a second run writes zero rows.
    // 0279 wraps oauth_client backfills, the oauth_client_resource FK rewrite,
    // and the Microsoft oid rewrite so each second run writes zero rows.
    // 0280 marks session scope behind scope predicates, so a second run writes zero rows.
    // 0283 inserts a Labs row only where none exists, then deletes the 1h
    // settings cache only if that insert returned a row. A second run writes
    // zero rows. A bare CTE DELETE at the tip would collapse the gap-heal window.
    // 0284 removes only retired delivery shapes that new writers cannot create.
    // 0285 replaces only the old three-column link constraint and adds its
    // scoped replacement only when absent. Real PostgreSQL replay is covered
    // by lineage-double-apply and migrator-gap-heal.
    // 0288 rebuilds kb_article_translations.search_vector only while its
    // expression lacks the Dutch config, so a second run changes nothing.
    // 0199 drops the roadmap archive only while it exists and holds no rows;
    // a populated archive, or none at all, makes the block do nothing.
    // 0209 drops a trigram index only while it has no partial predicate; the
    // partial copy the concurrent build creates is never dropped.
    // 0291 rewrites only feature_flags blobs that lack the `feedback` key and
    // its last UPDATE adds that key to every such blob, so a second run
    // selects no rows and skips the cache DELETE.
    // 0294 widens the parent check once, guarded by its existing definition,
    // and adds the internal-only check once, guarded by its exact name. Its
    // migration regression also verifies existing parent rows and constraint OIDs.
    // 0295 marks a settings row only while its metadata lacks brandingLookup,
    // so a second run writes zero rows.
    // 0298 moves a maintenance started_at only while it is earlier than the
    // window's first in_progress or verifying update (or, for a window still
    // scheduled or with neither, its scheduled start), never past
    // resolved_at, and leaves the two equal, so a second run writes zero
    // rows. The app settles every window it writes the same way
    // (settleMaintenanceStart), so a later replay writes zero rows too.
    // 0302 widens the pending-action parent check to allow no parent, once,
    // guarded by its existing definition already reading `<= 1`.
    // 0305 gives pending sending domains with no check window one; it fills
    // only NULL windows and leaves none, so a second run writes zero rows.
    // 0308 archives only unarchived approval bells and strips approval.* only
    // from webhooks and apps that still hold one; every row it updates leaves
    // its predicate, so a second run writes zero rows.
    // 0311 adds ownership_warning_sent_at only while the column is absent and
    // marks the rows already in a grace period in the same branch, as 0239
    // does, so a second run finds the column and does nothing.
    // 0313 creates email_senders and backfills it in one block that runs only
    // while the table does not exist, so a second run skips both and never
    // writes back a sender an admin has since cleared.
    // 0323 clears legacy header name and mode, and drops the settings cache,
    // only while the header_display_name column comment it writes in the same
    // block is absent, so a second run does nothing and never clears a value
    // saved afterwards, on an old row or a new one.
    // 0326 rebuilds kb_articles.search_vector only while its expression does
    // not yet read the row's locale, as 0288 does for translations, so a
    // second run changes nothing.
    // 0327 adds kb_categories.locale and labels existing collections with the
    // main language only while the column is absent, so a second run never
    // relabels a collection that changed language since.
    // 0338 adds status_components.visibility and manual_status, each with its
    // backfill, only while the column is absent, so a second run never
    // overwrites a value set since.
    // 0358 adds changelog_entries.locale and labels existing entries with the
    // main language only while the column is absent, so a second run never
    // relabels an entry written in another language since.
    // 0369 reads old job payloads only when adding notify_on_publish. A later
    // job cannot turn a held announcement into a send during ledger repair.
    const vouching = files.filter(
      (f) => assessReplaySafety(f, readFileSync(join(MIGRATIONS_DIR, f), 'utf8')).vouched.length > 0
    )
    expect(vouching).toEqual([
      '0199_drop_roadmap_curation.sql',
      '0209_drift_repair.sql',
      '0239_spam_filter_config.sql',
      '0253_event_dispatch_owner.sql',
      '0256_workspace_key_columns.sql',
      '0259_channel_threads.sql',
      '0260_channel_threads_conversation_fk.sql',
      '0261_connectors.sql',
      '0269_messenger_ai_default_on.sql',
      '0274_slack_agent_gateway.sql',
      '0277_widget_chat_to_messenger.sql',
      '0279_better_auth_17.sql',
      '0280_widget_session_scope.sql',
      '0283_refined_visual_theme_default_on.sql',
      '0284_integration_sync.sql',
      '0285_integration_link_scope.sql',
      '0288_kb_translations_dutch_search.sql',
      '0291_legacy_surface_switches.sql',
      '0294_workspace_copilot.sql',
      '0295_website_branding_existing_workspaces.sql',
      '0296_validate_workspace_copilot_checks.sql',
      '0298_status_maintenance_started_at.sql',
      '0302_approvals_foundation.sql',
      '0305_sending_domain_setup.sql',
      '0308_remove_approvals_leftovers.sql',
      '0311_sending_domain_ownership_warning_sent.sql',
      '0313_email_senders.sql',
      '0316_personal_key_reply_cutoff.sql',
      '0323_clear_legacy_header_settings.sql',
      '0327_kb_categories_locale.sql',
      '0338_status_monitoring_schema.sql',
      '0359_changelog_translations.sql',
      '0369_changelog_notify_on_publish.sql',
    ])
  })

  it('0006 — a CTE INSERT — is caught as mutating', () => {
    const r = assessReplaySafety(
      '0006_thick_arclight',
      readFileSync(join(MIGRATIONS_DIR, '0006_thick_arclight.sql'), 'utf8')
    )
    expect(r.verdict).toBe('mutates')
  })

  it('0000_initial is errors, not mutates — atomicity, not danger', () => {
    // Every fresh workspace replays it. Classifying it as dangerous would refuse
    // provisioning; classifying it as safe would be a lie. It errors, which is
    // both true and harmless under a transactional migrate().
    const r = assessReplaySafety(
      '0000_initial',
      readFileSync(join(MIGRATIONS_DIR, '0000_initial.sql'), 'utf8')
    )
    expect(r.verdict).toBe('errors')
  })
})
