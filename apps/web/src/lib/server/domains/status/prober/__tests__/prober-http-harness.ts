/**
 * Shared set-up for the prober backend suites that run on real Postgres:
 * a scratch schema holding copies of the tables a prober touches, and an
 * HTTP backend whose requests go straight to the app's handler
 * (`prober-api.ts`) instead of the network.
 *
 * Each suite mocks `@/lib/server/db` to a proxy over `scratch.db` itself
 * (vi.mock is per file), then calls `openScratch`.
 */
import { testDatabaseUnusable } from '@/lib/server/__tests__/test-database'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { createHttpBackend, type HttpProberBackend } from '../prober-http-backend'
import { createProberApi, hashProberKey, type ProberApi } from '../prober-api'
import { singleDatabaseProberState } from '../prober-local'
import { PROBER_API_PATH } from '../prober-api-paths'

export const PROBER_TABLES = [
  'status_monitor_sources',
  'status_monitor_leases',
  'status_monitor_prober_claims',
  'status_components',
  'status_component_groups',
  'status_group_drafts',
  'status_incidents',
  'status_monitor_state',
  'status_monitor_source_state',
  'status_monitor_downtimes',
  'status_maintenance_windows',
  'status_incident_components',
  'status_monitor_rollups',
  'status_monitor_failures',
  // An Up looks for conversations linked to the incident.
  'status_incident_conversations',
]

export interface Scratch {
  available: boolean
  db: ReturnType<typeof drizzle> | null
  /** Empty every table. */
  reset(): Promise<void>
  close(): Promise<void>
}

/** Copy the prober's tables into `schema` and point `target.db` at them. */
export async function openScratch(schema: string, target: { db: unknown }): Promise<Scratch> {
  let admin: postgres.Sql | null = null
  let pool: postgres.Sql | null = null
  try {
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('no test database')
    admin = postgres(url, { max: 2, onnotice: () => {} })
    await admin.unsafe(`create schema ${schema}`)
    for (const table of PROBER_TABLES) {
      await admin.unsafe(`create table ${schema}."${table}" (like public."${table}" including all)`)
    }
    pool = postgres(url, {
      max: 6,
      onnotice: () => {},
      connection: { search_path: schema, application_name: schema, lock_timeout: 15_000 },
    })
    target.db = drizzle(pool)
  } catch (error) {
    await admin?.end().catch(() => {})
    // A test database that cannot be used fails the file. It never skips.
    throw testDatabaseUnusable(error)
  }
  const a = admin
  const p = pool
  return {
    available: true,
    db: drizzle(p),
    async reset() {
      for (const table of [...PROBER_TABLES].reverse()) {
        await a.unsafe(`delete from ${schema}."${table}"`)
      }
    },
    async close() {
      await p.end()
      await a.unsafe(`drop schema if exists ${schema} cascade`).catch(() => {})
      await a.end()
    },
  }
}

export const KEY_A = 'a'.repeat(40)
export const KEY_B = 'b'.repeat(40)
export { hashProberKey }

/** The app's handler over this database, as the route serves it. */
export function testProberApi(): ProberApi {
  return createProberApi({ state: singleDatabaseProberState })
}

/** An HTTP backend whose every request is answered by `api` in process. */
export function loopbackHttpBackend(
  api: ProberApi,
  input: { sourceId: string; key: string; owner: string }
): HttpProberBackend {
  return createHttpBackend({
    apiUrl: 'http://localhost:3000',
    ...input,
    fetch: (async (url: string | URL, init?: RequestInit) => {
      const method = new URL(url).pathname.slice(PROBER_API_PATH.length)
      return api.handle(method, new Request(url, init))
    }) as typeof fetch,
  })
}
