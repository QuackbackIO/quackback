/**
 * The real fixture and the real preflight against real servers: a test
 * database that cannot be used fails, it does not skip, and nothing but the
 * database TEST_DATABASE_URL names is ever opened.
 *
 * Every address here is either that database's own server (scratch databases
 * are created on it and dropped) or a port that was just found closed. The
 * driver is wrapped so each case can list every connection string it was
 * handed, which is how "no other database was tried" is proved.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** Every connection string handed to the driver since the last reset. */
const opened = vi.hoisted(() => [] as string[])
vi.mock('postgres', async (original) => {
  const actual = await original<{ default: (...args: unknown[]) => unknown }>()
  const connect = (...args: unknown[]) => {
    opened.push(String(args[0]))
    return actual.default(...args)
  }
  return { ...actual, default: Object.assign(connect, actual.default) }
})

import postgres from 'postgres'
import { requireTestDatabase, testRunEnvironment } from './test-database'

const chosen = requireTestDatabase()
const suffix = randomUUID().replace(/-/g, '').slice(0, 10)
/** Exists, with no tables at all. */
const EMPTY = `quackback_test_empty_${suffix}`
/** Exists, with a migration ledger that stops after the first migration. */
const BEHIND = `quackback_test_behind_${suffix}`
/** Never created. */
const MISSING = `quackback_test_missing_${suffix}`
const SECRET = 'wrong-Passw0rd-for-this-test'

/** The chosen server, with another database name or password. */
function onChosenServer(change: { database?: string; password?: string }): string {
  const url = new URL(chosen.url)
  if (change.database) url.pathname = `/${change.database}`
  if (change.password) url.password = change.password
  return url.toString()
}

/** A loopback port nothing listens on: bound, read, and released. */
async function closedPort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

let admin: ReturnType<typeof postgres>
let unreachable: string

beforeAll(async () => {
  admin = postgres(chosen.adminUrl, { max: 1, onnotice: () => {} })
  await admin.unsafe(`CREATE DATABASE ${EMPTY}`)
  await admin.unsafe(`CREATE DATABASE ${BEHIND}`)
  const behind = postgres(onChosenServer({ database: BEHIND }), { max: 1, onnotice: () => {} })
  try {
    const { bundledMigrations } = await import('./test-database-preflight')
    await behind.unsafe(`CREATE SCHEMA drizzle`)
    await behind.unsafe(
      `CREATE TABLE drizzle.__drizzle_migrations (id serial primary key, hash text not null, created_at bigint)`
    )
    await behind`INSERT INTO drizzle.__drizzle_migrations (hash, created_at)
                 VALUES ('first', ${bundledMigrations()[0]!.when})`
  } finally {
    await behind.end({ timeout: 5 })
  }
  unreachable = `postgresql://postgres:${SECRET}@127.0.0.1:${await closedPort()}/quackback_test`
  // Creating and dropping a database waits on a checkpoint, which a busy
  // server can take a while to finish.
}, 60_000)

afterAll(async () => {
  await admin.unsafe(`DROP DATABASE IF EXISTS ${EMPTY} WITH (FORCE)`)
  await admin.unsafe(`DROP DATABASE IF EXISTS ${BEHIND} WITH (FORCE)`)
  await admin.end({ timeout: 5 })
}, 60_000)

beforeEach(() => {
  opened.length = 0
  // The fixture allows one instance per module, so each case loads its own.
  vi.resetModules()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

/** Load a fresh fixture module under this environment and create the fixture. */
async function createFixture(
  env: { TEST_DATABASE_URL: string | undefined; DATABASE_URL?: string },
  options: { probePosts?: boolean } = {}
) {
  vi.stubEnv('TEST_DATABASE_URL', env.TEST_DATABASE_URL)
  if (env.DATABASE_URL !== undefined) vi.stubEnv('DATABASE_URL', env.DATABASE_URL)
  const { createDbTestFixture } = await import('./db-test-fixture')
  const { posts } = await import('@/lib/server/db')
  return createDbTestFixture(
    options.probePosts
      ? { probe: async (db) => void (await db.select({ id: posts.id }).from(posts).limit(0)) }
      : {}
  )
}

async function failure(run: Promise<unknown>): Promise<Error> {
  const outcome = await run.then(
    () => null,
    (error: unknown) => error
  )
  if (!(outcome instanceof Error)) throw new Error('expected the fixture to fail, and it did not')
  return outcome
}

describe('the fixture, when the test database cannot be used', () => {
  it('fails on an unreachable server, and opens nothing else', async () => {
    const error = await failure(createFixture({ TEST_DATABASE_URL: unreachable }))
    expect(error.message).toContain('cannot be used')
    expect(error.message).toContain('ECONNREFUSED')
    expect(error.message).toContain('No other database was tried')
    expect(error.message).toContain('postgresql://postgres:***@127.0.0.1:')
    expect(`${error.message}\n${error.stack}`).not.toContain(SECRET)
    expect(opened).toEqual([unreachable])
  })

  it('does not fall back to DATABASE_URL when the test database is unreachable', async () => {
    // DATABASE_URL names a database that works. The old fixture would have
    // used it, and after it a local development database.
    const error = await failure(
      createFixture({ TEST_DATABASE_URL: unreachable, DATABASE_URL: chosen.url })
    )
    expect(error.message).toContain('cannot be used')
    expect(opened).toEqual([unreachable])
  })

  it('fails on a wrong password', async () => {
    const url = onChosenServer({ password: SECRET })
    const error = await failure(createFixture({ TEST_DATABASE_URL: url }))
    expect(error.message).toContain('cannot be used')
    expect(error.message).toMatch(/password authentication failed/i)
    expect(`${error.message}\n${error.stack}`).not.toContain(SECRET)
    expect(opened).toEqual([url])
  })

  it('fails on a database that does not exist', async () => {
    const url = onChosenServer({ database: MISSING })
    const error = await failure(createFixture({ TEST_DATABASE_URL: url }))
    expect(error.message).toContain('cannot be used')
    expect(error.message).toContain(`"${MISSING}" does not exist`)
    expect(opened).toEqual([url])
  })

  it('fails on a database that was never migrated, and says how to migrate it', async () => {
    const url = onChosenServer({ database: EMPTY })
    const error = await failure(createFixture({ TEST_DATABASE_URL: url }, { probePosts: true }))
    expect(error.message).toContain(`/${EMPTY} cannot be used`)
    expect(error.message).toContain('relation "posts" does not exist')
    expect(error.message).toContain('DATABASE_URL="$TEST_DATABASE_URL" bun run db:migrate')
    expect(opened).toEqual([url])
  })

  it('fails when TEST_DATABASE_URL is not set, without opening DATABASE_URL', async () => {
    const error = await failure(
      createFixture({ TEST_DATABASE_URL: undefined, DATABASE_URL: chosen.url })
    )
    expect(error.message).toContain('TEST_DATABASE_URL is not set')
    expect(opened).toEqual([])
  })

  it.each([
    ['empty', ''],
    ['whitespace', '  \n'],
  ])('fails when TEST_DATABASE_URL is %s, without opening DATABASE_URL', async (_label, value) => {
    const error = await failure(
      createFixture({ TEST_DATABASE_URL: value, DATABASE_URL: chosen.url })
    )
    expect(error.message).toContain('set but empty')
    expect(opened).toEqual([])
  })

  it('refuses a reachable database that is not a test database, without opening it', async () => {
    // The server's own `postgres` database: it exists and would accept the
    // connection, which is exactly why the name is checked first.
    const error = await failure(createFixture({ TEST_DATABASE_URL: chosen.adminUrl }))
    expect(error.message).toContain('not a test database')
    expect(opened).toEqual([])
  })
})

describe('the fixture, on the chosen test database', () => {
  it('opens exactly that database and runs a test inside a transaction', async () => {
    const fixture = await createFixture(
      { TEST_DATABASE_URL: chosen.url, DATABASE_URL: unreachable },
      { probePosts: true }
    )
    try {
      expect(fixture.available).toBe(true)
      expect(opened).toEqual([chosen.url])
      const { testDb } = await import('./db-test-fixture')
      const { sql } = await import('@/lib/server/db')
      await fixture.begin()
      const rows = await testDb.execute(sql`select current_database() as name`)
      expect((rows as unknown as { name: string }[])[0]!.name).toBe(chosen.database)
      await fixture.rollback()
    } finally {
      await fixture.close()
    }
  })
})

describe('the preflight that runs before any test file', () => {
  async function preflight(env: Record<string, string | undefined>) {
    const { preflightTestDatabase } = await import('./test-database-preflight')
    const notices: string[] = []
    const result = preflightTestDatabase(env, (line) => notices.push(line))
    return { result, notices }
  }

  it('passes a migrated test database', async () => {
    const { result, notices } = await preflight({ TEST_DATABASE_URL: chosen.url })
    await expect(result).resolves.toBe('ready')
    expect(notices).toEqual([])
    expect(opened).toEqual([chosen.url])
  })

  it('lets the run go on with a notice when no database was chosen', async () => {
    const { result, notices } = await preflight({ DATABASE_URL: chosen.url })
    await expect(result).resolves.toBe('no-database')
    expect(notices.join('\n')).toContain('TEST_DATABASE_URL is not set')
    expect(opened).toEqual([])
  })

  it.each([
    ['empty', '', 'set but empty'],
    ['not a test database', 'postgresql://postgres:x@127.0.0.1:1/quackback', 'not a test database'],
    ['malformed', 'quackback_test', 'not a usable postgres://'],
  ])('stops the run when TEST_DATABASE_URL is %s', async (_label, value, expected) => {
    const { result } = await preflight({ TEST_DATABASE_URL: value, DATABASE_URL: chosen.url })
    expect((await failure(result)).message).toContain(expected)
    expect(opened).toEqual([])
  })

  it('stops the run on an unreachable server', async () => {
    const { result } = await preflight({ TEST_DATABASE_URL: unreachable, DATABASE_URL: chosen.url })
    const error = await failure(result)
    expect(error.message).toContain('cannot be used')
    expect(error.message).toContain('ECONNREFUSED')
    expect(`${error.message}\n${error.stack}`).not.toContain(SECRET)
    expect(opened).toEqual([unreachable])
  })

  it('stops the run on a database that was never migrated', async () => {
    const url = onChosenServer({ database: EMPTY })
    const error = await failure((await preflight({ TEST_DATABASE_URL: url })).result)
    expect(error.message).toContain('no migration has been applied')
    expect(error.message).toContain('bun run db:migrate')
    expect(opened).toEqual([url])
  })

  it('stops the run on a database that is behind this checkout', async () => {
    const url = onChosenServer({ database: BEHIND })
    const error = await failure((await preflight({ TEST_DATABASE_URL: url })).result)
    expect(error.message).toMatch(/\d+ migration\(s\) not applied, first \d{4}_/)
    expect(opened).toEqual([url])
  })
})

describe('a whole test run', () => {
  const repoRoot = path.resolve(__dirname, '../../../../../..')
  // A small suite on the fixture, and one that opens its own connection.
  const suites = [
    'apps/web/src/lib/server/__tests__/onboarding-progress.db.test.ts',
    'apps/web/src/lib/server/domains/settings/__tests__/widget-config-race.db.test.ts',
  ]

  interface Report {
    numTotalTestSuites: number
    numFailedTestSuites: number
    numPassedTests: number
    numPendingTests: number
    numTodoTests: number
    testResults: { status: string; message: string }[]
  }

  /** Run those suites in a vitest of their own, as `bun run test` would. */
  function run(env: Record<string, string | undefined>): Promise<{
    code: number | null
    output: string
    report: Report | null
  }> {
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^(VITEST|TEST_DATABASE_URL$)/.test(key))
    )
    const reportDir = mkdtempSync(path.join(tmpdir(), 'test-database-run-'))
    const reportFile = path.join(reportDir, 'report.json')
    return new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        [
          'node_modules/vitest/vitest.mjs',
          'run',
          '--reporter=json',
          `--outputFile=${reportFile}`,
          ...suites,
        ],
        { cwd: repoRoot, env: { ...inherited, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }
      )
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => (stdout += String(chunk)))
      child.stderr.on('data', (chunk) => (stderr += String(chunk)))
      child.on('exit', (code) => {
        let report: Report | null = null
        try {
          report = JSON.parse(readFileSync(reportFile, 'utf8')) as Report
        } catch {
          // The preflight stopped the run before any report was written.
        }
        rmSync(reportDir, { recursive: true, force: true })
        resolve({ code, output: `${stdout}\n${stderr}`, report })
      })
    })
  }

  // A checkout whose own .env names a test database has chosen one, so "not
  // set" cannot be produced for a child run there. CI has no .env. The same
  // case is covered in-process above either way.
  const dotenvChooses = testRunEnvironment(repoRoot, {}).fromDotenv

  it.skipIf(dotenvChooses)(
    'fails both suites, and skips nothing, when TEST_DATABASE_URL is not set',
    async () => {
      // DATABASE_URL names a working database: the run must not use it.
      const { code, output, report } = await run({ DATABASE_URL: chosen.url })
      expect(code).toBe(1)
      expect(output).toContain('TEST_DATABASE_URL is not set')
      expect(report?.numFailedTestSuites).toBe(2)
      expect(report?.numPassedTests).toBe(0)
      expect(report?.numPendingTests).toBe(0)
      expect(report?.testResults.map((suite) => suite.status)).toEqual(['failed', 'failed'])
    },
    120_000
  )

  it('stops before any suite when the test database is unreachable', async () => {
    const { code, output, report } = await run({
      TEST_DATABASE_URL: unreachable,
      DATABASE_URL: chosen.url,
    })
    expect(code).toBe(1)
    expect(output).toContain('cannot be used')
    expect(output).toContain('No other database was tried')
    expect(output).not.toContain(SECRET)
    expect(report?.numPassedTests ?? 0).toBe(0)
    expect(report?.numPendingTests ?? 0).toBe(0)
  }, 120_000)

  it('runs both suites on the chosen database', async () => {
    const { code, report } = await run({ TEST_DATABASE_URL: chosen.url, DATABASE_URL: unreachable })
    expect(code).toBe(0)
    expect(report?.numFailedTestSuites).toBe(0)
    expect(report?.numPendingTests).toBe(0)
    expect(report?.numPassedTests).toBeGreaterThan(0)
  }, 120_000)
})
