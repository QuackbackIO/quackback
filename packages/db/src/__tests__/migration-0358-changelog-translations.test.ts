import { describe, it, expect, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { createDb, type Database } from '../client'

/**
 * 0358 labels every existing changelog entry with the workspace's main
 * language as it adds the column: entries held only main-language text until
 * then. The guarded block runs against scratch tables, once per kind of
 * stored settings, and a second time after an entry changes language, so a
 * backfill that ignores the main language, fails on settings that are not
 * JSON, or rewrites labels on replay fails here.
 */
const BACKFILL = readFileSync(
  join(__dirname, '../../drizzle/0359_changelog_translations.sql'),
  'utf8'
)
  .split('--> statement-breakpoint')[0]!
  .replace(/"settings"/g, '"_m0358_settings"')
  .replace(/"changelog_entries"/g, '"_m0358_entries"')
  .replace(/'changelog_entries'/g, "'_m0358_entries'")

const DB_URL = process.env.DATABASE_URL
let db: Database | null = null
const dbAvailable = !!DB_URL
if (DB_URL) db = createDb(DB_URL, { max: 1 })

afterAll(async () => {
  // @ts-expect-error optional teardown
  await db?.$client?.end?.()
})

const ROLLBACK = new Error('rollback')

async function labelsAfterMigration(
  languageConfig: string | null,
  helpCenterConfig: string | null
): Promise<{ first: string[]; replayed: string[] }> {
  let result: { first: string[]; replayed: string[] } | null = null
  await db!
    .transaction(async (tx) => {
      await tx.execute(sql`
        CREATE TABLE "_m0358_settings" (
          "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          "language_config" text,
          "help_center_config" text
        )
      `)
      await tx.execute(sql`
        CREATE TABLE "_m0358_entries" (
          "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          "title" text NOT NULL
        )
      `)
      await tx.execute(
        sql`INSERT INTO "_m0358_settings" (language_config, help_center_config) VALUES (${languageConfig}, ${helpCenterConfig})`
      )
      await tx.execute(sql`INSERT INTO "_m0358_entries" (title) VALUES ('a'), ('b')`)
      const read = async () =>
        (
          (await tx.execute<{ locale: string }>(
            sql`SELECT locale FROM "_m0358_entries" ORDER BY title`
          )) as unknown as { locale: string }[]
        ).map((r) => r.locale)

      await tx.execute(sql.raw(BACKFILL))
      const first = await read()
      await tx.execute(sql`UPDATE "_m0358_entries" SET locale = 'nl' WHERE title = 'b'`)
      await tx.execute(sql.raw(BACKFILL))
      result = { first, replayed: await read() }
      throw ROLLBACK
    })
    .catch((err) => {
      if (err !== ROLLBACK) throw err
    })
  return result!
}

describe.skipIf(!dbAvailable)('migration 0358 changelog entry locale', () => {
  it('labels existing entries with the main language from the language settings', async () => {
    const r = await labelsAfterMigration('{"mainLanguage":"pt-br"}', '{"locales":{"default":"fr"}}')
    expect(r.first).toEqual(['pt-br', 'pt-br'])
    expect(r.replayed).toEqual(['pt-br', 'nl'])
  })

  it("falls back to the help center's default language, then English", async () => {
    expect((await labelsAfterMigration(null, '{"locales":{"default":"fr"}}')).first).toEqual([
      'fr',
      'fr',
    ])
    expect((await labelsAfterMigration('not json', '{"locales":{"default":"es"}}')).first).toEqual([
      'es',
      'es',
    ])
    expect(
      (await labelsAfterMigration('{"mainLanguage":"not a language"}', 'not json')).first
    ).toEqual(['en', 'en'])
    expect((await labelsAfterMigration(null, null)).first).toEqual(['en', 'en'])
  })
})
