/**
 * Ingest liveness in the registry database (a pooled deployment), against
 * real Postgres: a schema of this suite's own stands in for the registry
 * database. Before its migration has created the table, ingest reads as not
 * alive and stamps do nothing; after, it tracks the unbroken run of stamps.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import { afterAll, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import { createRegistryIngestLiveness } from '../status.ingest-liveness'

const schema = `ingest_liveness_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

const DDL = `
CREATE TABLE "cp_status_ingest_liveness" (
  "role" text PRIMARY KEY,
  "alive_at" timestamptz NOT NULL,
  "alive_since" timestamptz
);
`

let admin: postgres.Sql | null = null
let scoped: postgres.Sql | null = null
let available = false
try {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('no test database')
  admin = postgres(url, { max: 1, onnotice: () => {} })
  await admin.unsafe(`create schema ${schema}`)
  scoped = postgres(url, { max: 1, onnotice: () => {}, connection: { search_path: schema } })
  available = true
} catch (error) {
  // A test database that cannot be used fails this file. It never skips.
  throw testDatabaseUnusable(error)
}

afterAll(async () => {
  await scoped?.end()
  await admin?.unsafe(`drop schema if exists ${schema} cascade`).catch(() => {})
  await admin?.end()
})

const T0 = Date.UTC(2026, 0, 5, 12, 0, 0)
const at = (ms: number) => new Date(T0 + ms)

describe.skipIf(!available)('ingest liveness in the registry database (real Postgres)', () => {
  it('reads as not alive until the table exists, then follows the run of stamps', async () => {
    const store = createRegistryIngestLiveness(() => scoped!)
    await store.stamp('web', at(0))
    expect(await store.aliveSince(at(0))).toBeNull()

    await scoped!.unsafe(DDL)
    await store.stamp('web', at(0))
    await store.stamp('web', at(15_000))
    expect(await store.aliveSince(at(20_000))).toEqual(at(0))

    // A gap of over 40 s: not alive, then a new run from the next stamp.
    expect(await store.aliveSince(at(60_000))).toBeNull()
    await store.stamp('web', at(60_000))
    expect(await store.aliveSince(at(60_000))).toEqual(at(60_000))
  })
})
