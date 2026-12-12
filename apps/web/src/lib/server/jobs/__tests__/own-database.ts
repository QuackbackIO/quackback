/**
 * A database of one suite's own, on the test database's server.
 *
 * Most suites share one test database and run beside each other. That works
 * while each touches only rows it made. A suite that runs work over a whole
 * table (a backfill walk, the lease reaper, the prune of finished jobs)
 * cannot keep to its own rows, so it would change what the suites beside it
 * seeded, and they would change what it reads. Such a suite takes a database
 * of its own: created and migrated before its tests, dropped after them.
 *
 * The suite claims it in a `vi.hoisted` block, which runs before the harness
 * and the app config read `DATABASE_URL`:
 *
 *   const own = await vi.hoisted(async () => {
 *     const { claimOwnDatabase } = await import('@/lib/server/jobs/__tests__/own-database')
 *     return claimOwnDatabase('my_suite')
 *   })
 *   beforeAll(() => createOwnDatabase(own), OWN_DATABASE_TIMEOUT_MS)
 *   afterAll(async () => {
 *     await closeHarness()
 *     await dropOwnDatabase(own)
 *   }, OWN_DATABASE_TIMEOUT_MS)
 *
 * This file imports nothing from the app, so loading it that early loads
 * nothing that reads the variable.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import postgres from 'postgres'

export interface OwnDatabase {
  /** The shared test database, where the suite's database is created and dropped. */
  shared: string
  name: string
  url: string
  /** Set once this suite has created the database, so it never drops one it did not make. */
  created: boolean
}

/** Creating, migrating or dropping can take minutes on a loaded server. */
export const OWN_DATABASE_TIMEOUT_MS = 240_000

/**
 * Name the suite's database and point `DATABASE_URL` at it. `label` is lower
 * case letters, digits and underscores.
 */
export function claimOwnDatabase(label: string): OwnDatabase {
  if (!/^[a-z][a-z0-9_]*$/.test(label)) throw new Error(`invalid database label "${label}"`)
  const shared = process.env.DATABASE_URL!
  const suffix = `${process.pid}_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
  const name = `qb_${label}_${suffix}`
  if (name.length > 63) throw new Error(`database label "${label}" is too long`)
  const url = new URL(shared)
  url.pathname = `/${name}`
  process.env.DATABASE_URL = url.toString()
  return { shared, name, url: url.toString(), created: false }
}

async function onShared(own: OwnDatabase, statement: string): Promise<void> {
  const admin = postgres(own.shared, { max: 1, onnotice: () => {} })
  try {
    await admin.unsafe(statement)
  } finally {
    await admin.end({ timeout: 5 }).catch(() => {})
  }
}

/** Create the suite's database and migrate it the way a self-hosted install boots. */
export async function createOwnDatabase(own: OwnDatabase): Promise<void> {
  await onShared(own, `CREATE DATABASE ${own.name}`)
  own.created = true
  await new Promise<void>((resolve, reject) => {
    const child = spawn('bun', ['src/migrate.ts'], {
      cwd: path.resolve(__dirname, '../../../../../../../packages/db'),
      env: { ...process.env, DATABASE_URL: own.url },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (chunk) => (output += String(chunk)))
    child.stderr.on('data', (chunk) => (output += String(chunk)))
    child.on('error', reject)
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`migrating ${own.name} failed:\n${output}`))
    )
  })
}

/**
 * Drop the suite's database once its connections are closed, but only if this
 * suite created it: a failed create leaves alone a database of the same name
 * that something else made. Dropping waits
 * for a checkpoint, which a loaded server can take minutes over.
 */
export async function dropOwnDatabase(own: OwnDatabase): Promise<void> {
  process.env.DATABASE_URL = own.shared
  if (!own.created) return
  await onShared(own, `DROP DATABASE IF EXISTS ${own.name} WITH (FORCE)`)
}
