import { describe, it, expect, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sql } from 'drizzle-orm'
import { createDb, type Database } from '../client'

/**
 * 0338 adds monitoring to status components. Existing components get a
 * visibility from their segments (narrowed to segments -> 'segments', else
 * 'everyone') and a manual_status equal to their status, as the columns are
 * added. A component an open incident or running maintenance holds shows that
 * row's status, not one a person set, so its manual_status starts at
 * operational: what it returns to when the row ends. The file runs on a migrated database with those two columns dropped
 * again, then a second time after the values change, so a backfill that reads
 * the wrong source or rewrites values on replay fails here. Everything runs in
 * a transaction that is rolled back.
 */
const MIGRATION = readFileSync(
  join(__dirname, '../../drizzle/0338_status_monitoring_schema.sql'),
  'utf8'
)

const DB_URL = process.env.DATABASE_URL
let db: Database | null = null
const dbAvailable = !!DB_URL
if (DB_URL) db = createDb(DB_URL, { max: 1 })

afterAll(async () => {
  // @ts-expect-error optional teardown
  await db?.$client?.end?.()
})

const ROLLBACK = new Error('rollback')

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0]

async function inRolledBackTransaction(fn: (tx: Tx) => Promise<void>): Promise<void> {
  await db!
    .transaction(async (tx) => {
      await fn(tx)
      throw ROLLBACK
    })
    .catch((err) => {
      if (err !== ROLLBACK) throw err
    })
}

interface Row {
  name: string
  visibility: string
  manual_status: string | null
}

describe.skipIf(!dbAvailable)('migration 0338 status monitoring', () => {
  it('backfills visibility from segments and manual_status from status, once', async () => {
    let first: Row[] = []
    let replayed: Row[] = []
    await inRolledBackTransaction(async (tx) => {
      await tx.execute(sql`
        ALTER TABLE status_components DROP COLUMN visibility, DROP COLUMN manual_status
      `)
      await tx.execute(sql`
        INSERT INTO status_components (id, name, status, segment_ids) VALUES
          (gen_random_uuid(), 'Acme API', 'operational', '[]'::jsonb),
          (gen_random_uuid(), 'Acme Billing', 'major_outage', '["seg_a"]'::jsonb),
          (gen_random_uuid(), 'Acme Search', 'degraded_performance', '[]'::jsonb),
          (gen_random_uuid(), 'Acme Checkout', 'major_outage', '[]'::jsonb),
          (gen_random_uuid(), 'Acme Docs', 'under_maintenance', '[]'::jsonb),
          (gen_random_uuid(), 'Acme Mail', 'partial_outage', '[]'::jsonb)
      `)
      // Checkout is held by an open incident and Docs by a running window.
      // Mail was set by hand: the incident it was in is resolved, and the
      // one still open was deleted, so neither holds it.
      await tx.execute(sql`
        WITH incidents AS (
          INSERT INTO status_incidents (id, kind, title, status, deleted_at) VALUES
            (gen_random_uuid(), 'incident', 'Acme open', 'identified', NULL),
            (gen_random_uuid(), 'maintenance', 'Acme window', 'in_progress', NULL),
            (gen_random_uuid(), 'incident', 'Acme over', 'resolved', NULL),
            (gen_random_uuid(), 'incident', 'Acme removed', 'investigating', now())
          RETURNING id, title
        )
        INSERT INTO status_incident_components (incident_id, component_id, component_status)
        SELECT i.id, c.id, c.status
        FROM incidents i
        JOIN status_components c ON c.name = CASE i.title
          WHEN 'Acme open' THEN 'Acme Checkout'
          WHEN 'Acme window' THEN 'Acme Docs'
          ELSE 'Acme Mail'
        END
      `)
      const read = async () =>
        (await tx.execute(sql`
          SELECT name, visibility, manual_status FROM status_components
          WHERE name LIKE 'Acme %' ORDER BY name
        `)) as unknown as Row[]

      await tx.execute(sql.raw(MIGRATION))
      first = await read()

      await tx.execute(sql`
        UPDATE status_components SET visibility = 'hidden', manual_status = 'partial_outage'
        WHERE name = 'Acme API'
      `)
      await tx.execute(sql.raw(MIGRATION))
      replayed = await read()
    })

    expect(first).toEqual([
      { name: 'Acme API', visibility: 'everyone', manual_status: 'operational' },
      { name: 'Acme Billing', visibility: 'segments', manual_status: 'major_outage' },
      { name: 'Acme Checkout', visibility: 'everyone', manual_status: 'operational' },
      { name: 'Acme Docs', visibility: 'everyone', manual_status: 'operational' },
      { name: 'Acme Mail', visibility: 'everyone', manual_status: 'partial_outage' },
      { name: 'Acme Search', visibility: 'everyone', manual_status: 'degraded_performance' },
    ])
    expect(replayed).toEqual([
      { name: 'Acme API', visibility: 'hidden', manual_status: 'partial_outage' },
      { name: 'Acme Billing', visibility: 'segments', manual_status: 'major_outage' },
      { name: 'Acme Checkout', visibility: 'everyone', manual_status: 'operational' },
      { name: 'Acme Docs', visibility: 'everyone', manual_status: 'operational' },
      { name: 'Acme Mail', visibility: 'everyone', manual_status: 'partial_outage' },
      { name: 'Acme Search', visibility: 'everyone', manual_status: 'degraded_performance' },
    ])
  })

  it('gives a new component the defaults of a visible manual monitor', async () => {
    let row: Record<string, unknown> | undefined
    await inRolledBackTransaction(async (tx) => {
      const rows = (await tx.execute(sql`
        INSERT INTO status_components (id, name) VALUES (gen_random_uuid(), 'Acme API')
        RETURNING check_type, visibility, publish_mode, down_status, escalation_minutes,
          config_revision, slow_as_degraded, manual_status
      `)) as unknown as Record<string, unknown>[]
      row = rows[0]
    })
    expect(row).toEqual({
      check_type: 'manual',
      visibility: 'everyone',
      publish_mode: 'confirm_first',
      down_status: 'major_outage',
      escalation_minutes: 10,
      config_revision: 0,
      slow_as_degraded: false,
      manual_status: null,
    })
  })

  it('seeds the built-in probe source once, with no label', async () => {
    let sources: unknown[] = []
    await inRolledBackTransaction(async (tx) => {
      await tx.execute(sql.raw(MIGRATION))
      sources = (await tx.execute(sql`
        SELECT id, kind, label, enabled, shard_count FROM status_monitor_sources WHERE kind = 'probe'
      `)) as unknown as unknown[]
    })
    expect(sources).toEqual([
      { id: 'builtin', kind: 'probe', label: null, enabled: true, shard_count: 1 },
    ])
  })

  it('allows one open downtime per monitor and any number of ended ones', async () => {
    let outcome: { secondOpen: string; afterEnd: number } | null = null
    await inRolledBackTransaction(async (tx) => {
      const [component] = (await tx.execute(sql`
        INSERT INTO status_components (id, name) VALUES (gen_random_uuid(), 'Acme API')
        RETURNING id
      `)) as unknown as { id: string }[]
      const insertDowntime = (endedAt: string | null) =>
        tx.execute(sql`
          INSERT INTO status_monitor_downtimes (id, component_id, started_at, ended_at)
          VALUES (gen_random_uuid(), ${component!.id}, now(), ${endedAt}::timestamptz)
        `)

      await insertDowntime(null)
      let secondOpen = 'inserted'
      await tx
        .transaction(async (sp) => {
          await sp.execute(sql`
            INSERT INTO status_monitor_downtimes (id, component_id, started_at)
            VALUES (gen_random_uuid(), ${component!.id}, now())
          `)
        })
        .catch((err: { cause?: { code?: string }; code?: string }) => {
          secondOpen = err.cause?.code ?? err.code ?? 'error'
        })

      // Closing the open one makes room for the next.
      await tx.execute(sql`
        UPDATE status_monitor_downtimes SET ended_at = now() WHERE component_id = ${component!.id}
      `)
      await insertDowntime(null)
      await insertDowntime('2026-01-01T00:00:00Z')
      const [{ n }] = (await tx.execute(sql`
        SELECT count(*)::int AS n FROM status_monitor_downtimes WHERE component_id = ${component!.id}
      `)) as unknown as { n: number }[]
      outcome = { secondOpen, afterEnd: n }
    })
    expect(outcome).toEqual({ secondOpen: '23505', afterEnd: 3 })
  })
})
