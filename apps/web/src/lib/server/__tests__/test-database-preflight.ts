/**
 * Runs once before any test file (vitest `globalSetup`). It checks the
 * database TEST_DATABASE_URL names, so a wrong choice stops the run at the
 * start with one message instead of surfacing as suites that skip.
 *
 * - Not set at all: the run goes on, for the many tests that need no
 *   database. The database tests then fail with instructions.
 * - Set, but empty, malformed or not a test database: the run stops.
 * - Set and well formed, but unreachable, never migrated or behind this
 *   checkout's migrations: the run stops.
 *
 * It connects only to the URL it was given.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import postgres from 'postgres'
import {
  chooseTestDatabase,
  isLinkedWorktree,
  setupCommand,
  testDatabaseFailure,
  testRunEnvironment,
  TEST_DATABASE_ENV,
} from './test-database'

export type PreflightResult = 'ready' | 'no-database'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../../..')

interface JournalEntry {
  /** What the migrator stamps into the ledger row for this migration. */
  when: number
  tag: string
}

/** Every migration this checkout ships, in journal order. */
export function bundledMigrations(repoRoot: string = REPO_ROOT): JournalEntry[] {
  const journal = JSON.parse(
    readFileSync(path.join(repoRoot, 'packages/db/drizzle/meta/_journal.json'), 'utf8')
  ) as { entries: JournalEntry[] }
  return journal.entries
}

/** The `when` of every migration the database records, empty when it has no ledger. */
async function appliedMigrations(sql: postgres.Sql): Promise<Set<number>> {
  try {
    const rows = await sql<{ created_at: string | number }[]>`
      SELECT created_at FROM drizzle.__drizzle_migrations`
    return new Set(rows.map((row) => Number(row.created_at)))
  } catch (error) {
    // 42P01 undefined_table, 3F000 invalid_schema_name: never migrated.
    const code = (error as { code?: string } | null)?.code
    if (code === '42P01' || code === '3F000') return new Set()
    throw error
  }
}

export async function preflightTestDatabase(
  env: Record<string, string | undefined> = process.env,
  notify: (line: string) => void = (line) => process.stderr.write(`${line}\n`)
): Promise<PreflightResult> {
  const choice = chooseTestDatabase(env)
  if (!choice.ok) {
    if (choice.problem !== 'unset') throw new Error(choice.message)
    notify(
      `${TEST_DATABASE_ENV} is not set: tests that need a database will fail. ` +
        `Run \`${setupCommand(isLinkedWorktree())}\`, or see CONTRIBUTING.md (Testing).`
    )
    return 'no-database'
  }

  const sql = postgres(choice.url, { max: 1, connect_timeout: 10, onnotice: () => {} })
  try {
    let applied: Set<number>
    try {
      await sql`select 1`
      applied = await appliedMigrations(sql)
    } catch (error) {
      throw testDatabaseFailure(choice, error)
    }
    if (applied.size === 0) {
      throw testDatabaseFailure(choice, 'no migration has been applied')
    }
    const missing = bundledMigrations().filter((entry) => !applied.has(entry.when))
    if (missing.length > 0) {
      throw testDatabaseFailure(
        choice,
        `${missing.length} migration(s) not applied, first ${missing[0]!.tag}`
      )
    }
    return 'ready'
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {})
  }
}

export default async function setup(): Promise<(() => void) | void> {
  const { env, fromDotenv } = testRunEnvironment(REPO_ROOT)
  const result = await preflightTestDatabase(env)
  if (result === 'ready' && fromDotenv) {
    const choice = chooseTestDatabase(env)
    if (choice.ok) process.stderr.write(`Test database: ${choice.display} (from .env)\n`)
  }
  if (result === 'no-database') {
    // Said again after the run, below the failures: a suite that opens its
    // own connection fails with a bare refused connection to the closed port.
    return () => {
      const choice = chooseTestDatabase(env)
      if (!choice.ok) process.stderr.write(`\n${choice.message}\n`)
    }
  }
}
