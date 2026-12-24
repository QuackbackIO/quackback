/**
 * Databases of the runtime access suites' own.
 *
 * The suites commit real rows and call real handlers, so each one works in a
 * database nothing else touches: created from the shared test server, migrated
 * the way an install boots, and dropped when the suite ends. A suite with two
 * workspaces migrates each one separately, so the rows a migration seeds get
 * different ids in each.
 *
 * A suite picks its database names in a `vi.hoisted` block, before anything
 * reads `DATABASE_URL`, and passes them here.
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import postgres from 'postgres'

const PACKAGES_DB = path.resolve(__dirname, '../../../../../../../../../packages/db')

/** The shared test database URL with another database name in its place. */
export function siblingDatabaseUrl(sharedUrl: string, name: string): string {
  const url = new URL(sharedUrl)
  url.pathname = `/${name}`
  return url.toString()
}

async function onServer(sharedUrl: string, statement: string): Promise<void> {
  const admin = postgres(sharedUrl, { max: 1, onnotice: () => {} })
  try {
    await admin.unsafe(statement)
  } finally {
    await admin.end({ timeout: 5 }).catch(() => {})
  }
}

/** Create `name` and migrate it. */
export async function createMigratedDatabase(sharedUrl: string, name: string): Promise<void> {
  // Creating a database copies the server's template, and is refused while
  // another session is using that template. That passes, so wait and retry.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await onServer(sharedUrl, `CREATE DATABASE ${name}`)
      break
    } catch (error) {
      const busy = /is being accessed by other users/.test(String(error))
      if (!busy || attempt === 5) throw error
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
    }
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn('bun', ['src/migrate.ts'], {
      cwd: PACKAGES_DB,
      env: { ...process.env, DATABASE_URL: siblingDatabaseUrl(sharedUrl, name) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stdout.on('data', (chunk) => (output += String(chunk)))
    child.stderr.on('data', (chunk) => (output += String(chunk)))
    child.on('error', reject)
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`migrating ${name} failed:\n${output}`))
    )
  })
}

/** Drop a suite's database. Its own connections must be closed first. */
export async function dropDatabase(sharedUrl: string, name: string): Promise<void> {
  await onServer(sharedUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
}
