/**
 * Every text search config the help center indexes with exists in
 * Postgres. A missing one fails the generated search columns' migration on
 * that Postgres (`estonian` ships only from Postgres 18), so a language is
 * mapped to a config only when the oldest supported Postgres, 14, has it.
 * CI's database is newer, so the 14 list is written out here and checked
 * without a database; the database test checks the Postgres CI runs.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { LOCALE_TO_REGCONFIG, regconfigForLocale } from '@/lib/server/db'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

const fixture = await createDbTestFixture()

/**
 * The text search configs PostgreSQL 14 creates (its snowball_create.sql,
 * plus `simple`), the oldest Postgres deploy/self-hosted/README.md supports.
 */
const POSTGRES_14_CONFIGS = new Set([
  'simple',
  'arabic',
  'armenian',
  'basque',
  'catalan',
  'danish',
  'dutch',
  'english',
  'finnish',
  'french',
  'german',
  'greek',
  'hindi',
  'hungarian',
  'indonesian',
  'irish',
  'italian',
  'lithuanian',
  'nepali',
  'norwegian',
  'portuguese',
  'romanian',
  'russian',
  'serbian',
  'spanish',
  'swedish',
  'tamil',
  'turkish',
  'yiddish',
])

const usedConfigs = () =>
  new Set([...Object.values(LOCALE_TO_REGCONFIG), ...SUPPORTED_LOCALES.map(regconfigForLocale)])

describe('help center search configs on the oldest supported Postgres', () => {
  it('maps every language to a config PostgreSQL 14 ships', () => {
    expect([...usedConfigs()].filter((config) => !POSTGRES_14_CONFIGS.has(config))).toEqual([])
  })
})

describe.skipIf(!fixture.available)('help center search configs', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('maps every product language to a config this Postgres has', async () => {
    const rows = (await testDb.execute(sql`select cfgname from pg_ts_config`)) as unknown as {
      cfgname: string
    }[]
    const installed = new Set(rows.map((row) => row.cfgname))
    expect([...usedConfigs()].filter((config) => !installed.has(config))).toEqual([])
  })
})
