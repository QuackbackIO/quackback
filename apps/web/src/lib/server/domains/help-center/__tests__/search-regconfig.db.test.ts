/**
 * Every text search config the help center indexes with exists in the
 * database. A missing one fails the generated search columns' migration on
 * that Postgres (configs such as `catalan` or `hindi` ship only with newer
 * releases), so a language is mapped to a config only once this passes on
 * the oldest Postgres CI runs.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { LOCALE_TO_REGCONFIG, regconfigForLocale } from '@/lib/server/db'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

const fixture = await createDbTestFixture()

describe.skipIf(!fixture.available)('help center search configs', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('maps every product language to a config this Postgres has', async () => {
    const rows = (await testDb.execute(sql`select cfgname from pg_ts_config`)) as unknown as {
      cfgname: string
    }[]
    const installed = new Set(rows.map((row) => row.cfgname))
    const used = new Set([
      ...Object.values(LOCALE_TO_REGCONFIG),
      ...SUPPORTED_LOCALES.map(regconfigForLocale),
    ])
    expect([...used].filter((config) => !installed.has(config))).toEqual([])
  })
})
