/**
 * Real-Postgres proof of the two writes behind the identity token expiry rule:
 *
 * - A workspace's first signing secret arrives together with the rule that its
 *   tokens must carry an expiry. A workspace that already had a secret is left
 *   as it was, whatever is done to it afterwards.
 * - A token accepted without a sound expiry is recorded at most once an hour,
 *   including when several requests arrive at once.
 *
 * Runs against a copy of `settings` in a schema of this suite's own, so the
 * racing connections see only this suite's row.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import postgres from 'postgres'

const suite = vi.hoisted(() => ({
  schema: `widget_token_expiry_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
  db: null as unknown,
}))

// Domain code imports the global `db`; point it at this suite's schema.
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: new Proxy(
    {},
    {
      get(_, prop) {
        const target = suite.db as Record<string | symbol, unknown>
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    }
  ),
}))
// The settings cache lives outside this suite's schema: every cached read is
// answered from this suite's row, and forgetting the cache is a no-op.
vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(async () => {}),
}))
vi.mock('../settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings.service')>()),
  getWorkspaceSettingsRow: async () => {
    const { db: scoped, settings: table } = await import('@/lib/server/db')
    const [row] = await scoped.select().from(table).limit(1)
    return row ?? null
  },
}))

import { createDbFromSql } from '@/lib/server/__tests__/db-test-fixture'
import { db, settings } from '@/lib/server/db'
import {
  ensureWidgetSecret,
  getPublicWidgetConfig,
  getWidgetConfig,
  regenerateWidgetSecret,
  updateWidgetConfig,
} from '../settings.widget'
import { TOKEN_EXPIRY_WARNING_THROTTLE_MS, recordTokenExpiryWarning } from '../widget-token-expiry'

let admin: postgres.Sql | null = null
let pool: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create schema ${suite.schema}`)
  await admin.unsafe(`create table ${suite.schema}.settings (like public.settings including all)`)
  pool = postgres(url, {
    max: 6,
    onnotice: () => {},
    connection: { search_path: `${suite.schema}, public` },
  })
  suite.db = createDbFromSql(pool)
  await db.select().from(settings).limit(0)
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}

afterAll(async () => {
  await pool?.end()
  await admin?.unsafe(`drop schema if exists ${suite.schema} cascade`).catch(() => {})
  await admin?.end()
})

async function seedWorkspace(row: {
  widgetSecret?: string | null
  widgetConfig?: string | null
}): Promise<void> {
  await db.delete(settings)
  await db.insert(settings).values({
    name: 'Acme',
    slug: 'acme',
    createdAt: new Date(),
    widgetSecret: row.widgetSecret ?? null,
    widgetConfig:
      row.widgetConfig === undefined ? JSON.stringify({ enabled: true }) : row.widgetConfig,
  })
}

async function stored(): Promise<{ secret: string | null; config: Record<string, unknown> }> {
  const [row] = await db
    .select({ widgetSecret: settings.widgetSecret, widgetConfig: settings.widgetConfig })
    .from(settings)
    .limit(1)
  return { secret: row.widgetSecret, config: JSON.parse(row.widgetConfig ?? '{}') }
}

describe.skipIf(!available)('the expiry rule arrives with the first signing secret', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('stores the secret and the rule together, and keeps the rest of the config', async () => {
    await seedWorkspace({
      widgetConfig: JSON.stringify({ enabled: true, position: 'bottom-left' }),
    })

    const secret = await ensureWidgetSecret()

    const row = await stored()
    expect(secret).toMatch(/^wgt_[a-f0-9]{64}$/)
    expect(row.secret).toBe(secret)
    expect(row.config.requireTokenExpiry).toBe(true)
    expect(row.config.enabled).toBe(true)
    expect(row.config.position).toBe('bottom-left')
  })

  it('sets the rule on a workspace whose config has never been saved', async () => {
    await seedWorkspace({ widgetConfig: null })
    await ensureWidgetSecret()
    expect((await stored()).config.requireTokenExpiry).toBe(true)
    expect((await getWidgetConfig('fresh')).requireTokenExpiry).toBe(true)
  })

  it('returns the same secret on the next call and writes nothing more', async () => {
    await seedWorkspace({})
    const first = await ensureWidgetSecret()
    const before = await stored()
    expect(await ensureWidgetSecret()).toBe(first)
    expect(await stored()).toEqual(before)
  })

  it('mints once when several first calls arrive together', async () => {
    await seedWorkspace({})
    const secrets = await Promise.all([
      ensureWidgetSecret(),
      ensureWidgetSecret(),
      ensureWidgetSecret(),
      ensureWidgetSecret(),
    ])
    const row = await stored()
    expect(new Set(secrets)).toEqual(new Set([row.secret]))
    expect(row.config.requireTokenExpiry).toBe(true)
  })

  it('leaves a workspace that already has a secret without the rule', async () => {
    await seedWorkspace({ widgetSecret: `wgt_${'a'.repeat(64)}` })
    expect(await ensureWidgetSecret()).toBe(`wgt_${'a'.repeat(64)}`)
    expect((await stored()).config).not.toHaveProperty('requireTokenExpiry')
  })

  it('does not add the rule when an existing workspace regenerates its secret', async () => {
    await seedWorkspace({ widgetSecret: `wgt_${'a'.repeat(64)}` })
    const next = await regenerateWidgetSecret()
    const row = await stored()
    expect(row.secret).toBe(next)
    expect(row.config).not.toHaveProperty('requireTokenExpiry')
  })

  it('keeps the rule when a new workspace regenerates its secret', async () => {
    await seedWorkspace({})
    await ensureWidgetSecret()
    await regenerateWidgetSecret()
    expect((await stored()).config.requireTokenExpiry).toBe(true)
  })

  it('keeps the rule through a settings save', async () => {
    await seedWorkspace({})
    await ensureWidgetSecret()
    await updateWidgetConfig({ position: 'bottom-left' })
    const row = await stored()
    expect(row.config.requireTokenExpiry).toBe(true)
    expect(row.config.position).toBe('bottom-left')
  })

  it('never sends the rule or the warning to the widget', async () => {
    await seedWorkspace({})
    await ensureWidgetSecret()
    await recordTokenExpiryWarning('too_long')
    const publicConfig = await getPublicWidgetConfig()
    expect(publicConfig).not.toHaveProperty('requireTokenExpiry')
    expect(publicConfig).not.toHaveProperty('tokenExpiryWarning')
  })
})

describe.skipIf(!available)('recording a token accepted without a sound expiry', () => {
  const at = new Date('2026-06-01T12:00:00.000Z')
  const later = (ms: number) => new Date(at.getTime() + ms)

  it('records the first one, with its kind and time', async () => {
    await seedWorkspace({ widgetSecret: `wgt_${'a'.repeat(64)}` })
    expect(await recordTokenExpiryWarning('missing', at)).toBe(true)
    expect((await stored()).config.tokenExpiryWarning).toEqual({
      at: at.toISOString(),
      kind: 'missing',
    })
  })

  it('keeps the rest of the config when it records', async () => {
    await seedWorkspace({
      widgetSecret: `wgt_${'a'.repeat(64)}`,
      widgetConfig: JSON.stringify({ enabled: true, position: 'bottom-left' }),
    })
    await recordTokenExpiryWarning('missing', at)
    const row = await stored()
    expect(row.config.enabled).toBe(true)
    expect(row.config.position).toBe('bottom-left')
    expect(row.config).not.toHaveProperty('requireTokenExpiry')
  })

  it('does not record again within the hour', async () => {
    await seedWorkspace({ widgetSecret: `wgt_${'a'.repeat(64)}` })
    await recordTokenExpiryWarning('missing', at)
    const almostAnHour = later(TOKEN_EXPIRY_WARNING_THROTTLE_MS - 1)
    expect(await recordTokenExpiryWarning('too_long', almostAnHour)).toBe(false)
    expect((await stored()).config.tokenExpiryWarning).toEqual({
      at: at.toISOString(),
      kind: 'missing',
    })
  })

  it('records again once the hour has passed', async () => {
    await seedWorkspace({ widgetSecret: `wgt_${'a'.repeat(64)}` })
    await recordTokenExpiryWarning('missing', at)
    const anHour = later(TOKEN_EXPIRY_WARNING_THROTTLE_MS)
    expect(await recordTokenExpiryWarning('too_long', anHour)).toBe(true)
    expect((await stored()).config.tokenExpiryWarning).toEqual({
      at: anHour.toISOString(),
      kind: 'too_long',
    })
  })

  it('records once when several requests arrive together', async () => {
    await seedWorkspace({ widgetSecret: `wgt_${'a'.repeat(64)}` })
    const results = await Promise.all([
      recordTokenExpiryWarning('missing', at),
      recordTokenExpiryWarning('missing', at),
      recordTokenExpiryWarning('missing', at),
      recordTokenExpiryWarning('missing', at),
    ])
    expect(results.filter(Boolean)).toHaveLength(1)
  })

  it('survives a settings save made afterwards', async () => {
    await seedWorkspace({ widgetSecret: `wgt_${'a'.repeat(64)}` })
    await recordTokenExpiryWarning('missing', at)
    await updateWidgetConfig({ position: 'bottom-left' })
    expect((await stored()).config.tokenExpiryWarning).toEqual({
      at: at.toISOString(),
      kind: 'missing',
    })
  })
})
