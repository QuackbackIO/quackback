/**
 * The steps that run outside drizzle's migration transaction, against a real
 * Postgres.
 *
 * The property this file exists for is not obvious and cannot be mocked:
 * **`CREATE INDEX CONCURRENTLY IF NOT EXISTS` treats an INVALID index as
 * present.** It emits a notice, skips the build and returns success — so
 * "re-run the migrator" does not heal an invalid index, it certifies one. That
 * is measured here rather than asserted, because the whole heal ordering
 * (drop, *then* build) rests on it being true.
 *
 * Two notes on method:
 *
 * - The invalid index is produced by flipping `pg_index.indisvalid`, which is a
 *   catalogue-level stand-in for an interrupted build. Its **fidelity is
 *   established elsewhere**: `FLEET-MIGRATIONS.md` records a real
 *   `CREATE INDEX CONCURRENTLY` killed mid-flight producing exactly this
 *   catalogue state. A unit test that had to race a real build would be timing
 *   dependent; the live kill is the evidence, this is the regression net.
 * - Each run gets its own scratch database, so nothing depends on the shared
 *   `quackback_test` and no assertion counts rows it does not own.
 */
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import postgres from 'postgres'
import {
  assertMigrationPreflight,
  dropInvalidIndexes,
  ensureConcurrentIndexes,
  ensureExtensions,
  listInvalidIndexes,
  preflightProblems,
  readPreflightFacts,
  verifySchemaPostconditions,
  CONCURRENT_INDEX_SPECS,
  MigrationPreflightError,
  REQUIRED_EXTENSIONS,
  type ConcurrentIndexSpec,
  type IndexBuildEvent,
  type PreflightFacts,
} from '@quackback/db/schema-ops'

const ADMIN_URL =
  process.env.DRIFT_CHECK_DATABASE_URL ?? 'postgresql://postgres:password@localhost:5432/postgres'
const SCRATCH = `qb_p10_ops_${randomUUID().replace(/-/g, '').slice(0, 12)}`

const SCRATCH_URL = ADMIN_URL.replace(/\/[^/]+$/, `/${SCRATCH}`)

let admin: postgres.Sql
let sql: postgres.Sql

async function invalidate(indexName: string) {
  await sql.unsafe(
    `UPDATE pg_index SET indisvalid = false WHERE indexrelid = '${indexName}'::regclass`
  )
}

beforeAll(async () => {
  admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} })
  await admin.unsafe(`CREATE DATABASE ${SCRATCH}`)
  sql = postgres(SCRATCH_URL, { max: 2, onnotice: () => {} })
}, 60_000)

afterAll(async () => {
  await sql?.end({ timeout: 5 }).catch(() => {})
  await admin?.unsafe(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`).catch(() => {})
  await admin?.end({ timeout: 5 }).catch(() => {})
}, 60_000)

beforeEach(async () => {
  await sql.unsafe(`DROP TABLE IF EXISTS widgets CASCADE`)
  await sql.unsafe(`CREATE TABLE widgets (id serial PRIMARY KEY, name text, code text UNIQUE)`)
  await sql.unsafe(
    `INSERT INTO widgets (name, code) SELECT 'w'||g, 'c'||g FROM generate_series(1,50) g`
  )
})

describe('the reason the heal has to come first', () => {
  it('CREATE INDEX CONCURRENTLY IF NOT EXISTS SKIPS an invalid index and reports success', async () => {
    await sql.unsafe(`CREATE INDEX widgets_name_idx ON widgets (name)`)
    await invalidate('widgets_name_idx')
    expect((await listInvalidIndexes(sql)).map((i) => i.name)).toEqual(['widgets_name_idx'])

    // The migrator's own build step, verbatim in shape. It succeeds.
    await sql.unsafe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS widgets_name_idx ON widgets (name)`)

    // ...and the index is still invalid. This is the whole defect: a migrator
    // built on `IF NOT EXISTS` alone exits 0 having repaired nothing, forever.
    expect((await listInvalidIndexes(sql)).map((i) => i.name)).toEqual(['widgets_name_idx'])
  })

  it('dropping first makes the same build actually rebuild it, valid', async () => {
    await sql.unsafe(`CREATE INDEX widgets_name_idx ON widgets (name)`)
    await invalidate('widgets_name_idx')

    const healed = await dropInvalidIndexes(sql)
    expect(healed.dropped.map((i) => i.name)).toEqual(['widgets_name_idx'])
    expect(healed.skipped).toEqual([])

    await sql.unsafe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS widgets_name_idx ON widgets (name)`)
    expect(await listInvalidIndexes(sql)).toEqual([])
    const [row] = await sql.unsafe(
      `SELECT indisvalid FROM pg_index WHERE indexrelid = 'widgets_name_idx'::regclass`
    )
    expect(row!.indisvalid).toBe(true)
  })
})

describe('dropInvalidIndexes', () => {
  it('leaves a constraint-backed invalid index alone, and says so', async () => {
    // DROP INDEX cannot remove one ("constraint ... requires it"), and an
    // invalid index there means a failed ADD CONSTRAINT ... USING INDEX, which
    // is a different repair. Guessing at it automatically would be worse than
    // reporting it.
    await invalidate('widgets_code_key')
    const healed = await dropInvalidIndexes(sql)
    expect(healed.dropped).toEqual([])
    expect(healed.skipped.map((i) => i.name)).toEqual(['widgets_code_key'])
    expect(healed.skipped[0]!.constraintBacked).toBe(true)
    // Still there — nothing was silently destroyed to make the sweep pass.
    expect((await listInvalidIndexes(sql)).map((i) => i.name)).toEqual(['widgets_code_key'])
  })

  it('is a no-op on a healthy database', async () => {
    await sql.unsafe(`CREATE INDEX widgets_name_idx ON widgets (name)`)
    expect(await dropInvalidIndexes(sql)).toEqual({ dropped: [], skipped: [], busy: [] })
  })

  it('finds an invalid index with no name it was told to look for', async () => {
    // The derivation-free half. `widgets_adhoc_idx` is in no list anywhere; the
    // sweep sees it because it asks the catalogue rather than a set of expected
    // names.
    await sql.unsafe(`CREATE INDEX widgets_adhoc_idx ON widgets (name, code)`)
    await invalidate('widgets_adhoc_idx')
    expect((await listInvalidIndexes(sql)).map((i) => i.name)).toEqual(['widgets_adhoc_idx'])
  })
})

/**
 * A real `CREATE INDEX CONCURRENTLY` on another connection, held in its last
 * phase by an older repeatable-read snapshot. Until `finish()` it looks exactly
 * like a killed build in the catalogue (`indisvalid = false`), which is what
 * another replica booting, or a restart mid-build, sees.
 */
async function startLiveBuild(name: string, ddl: string) {
  const holder = postgres(SCRATCH_URL, { max: 1, onnotice: () => {} })
  const builder = postgres(SCRATCH_URL, { max: 1, onnotice: () => {} })
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let snapshotTaken!: () => void
  const taken = new Promise<void>((resolve) => (snapshotTaken = resolve))
  const held = holder.begin('isolation level repeatable read', async (tx) => {
    await tx`SELECT 1`
    snapshotTaken()
    await gate
  })
  await taken
  const build = builder.unsafe(ddl).then(() => undefined)
  const deadline = Date.now() + 15_000
  for (;;) {
    const [row] = await sql.unsafe<{ phase: string; indisvalid: boolean }[]>(
      `SELECT p.phase, i.indisvalid
         FROM pg_stat_progress_create_index p
         JOIN pg_index i ON i.indexrelid = p.index_relid
        WHERE p.index_relid = to_regclass($1)`,
      [name]
    )
    if (row?.phase === 'waiting for old snapshots' && row.indisvalid === false) break
    if (Date.now() > deadline) throw new Error(`build of ${name} never reached its last phase`)
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return {
    async finish() {
      release()
      await held
      await build
      await holder.end({ timeout: 5 })
      await builder.end({ timeout: 5 })
    },
  }
}

/** Settles within `ms`, or reports that it was still waiting. */
async function within<T>(ms: number, work: Promise<T>): Promise<T | 'still waiting'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<'still waiting'>((resolve) => {
    timer = setTimeout(() => resolve('still waiting'), ms)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function indexState(name: string): Promise<'missing' | 'valid' | 'invalid'> {
  const [row] = await sql.unsafe<{ indisvalid: boolean | null }[]>(
    `SELECT (SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass($1)) AS indisvalid`,
    [name]
  )
  if (row!.indisvalid === null) return 'missing'
  return row!.indisvalid ? 'valid' : 'invalid'
}

describe('an index another session is still building', () => {
  const LIVE = 'widgets_name_idx'
  const LIVE_DDL = `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${LIVE} ON widgets (name)`

  it('the heal leaves it to its builder, and still drops a leftover nobody is building', async () => {
    await sql.unsafe(`DROP TABLE IF EXISTS gadgets`)
    await sql.unsafe(`CREATE TABLE gadgets (id serial PRIMARY KEY, label text)`)
    await sql.unsafe(`CREATE INDEX gadgets_label_idx ON gadgets (label)`)
    await invalidate('gadgets_label_idx')

    const live = await startLiveBuild(LIVE, LIVE_DDL)
    let healed: Awaited<ReturnType<typeof dropInvalidIndexes>> | 'still waiting'
    try {
      healed = await within(10_000, dropInvalidIndexes(sql))
    } finally {
      await live.finish()
    }

    expect(healed).not.toBe('still waiting')
    if (healed === 'still waiting') return
    expect(healed.dropped.map((i) => i.name)).toEqual(['gadgets_label_idx'])
    expect(healed.busy.map((i) => i.name)).toEqual([LIVE])
    // The build finished and its index survived the boot that ran beside it.
    expect(await indexState(LIVE)).toBe('valid')
    expect(await indexState('gadgets_label_idx')).toBe('missing')
    await sql.unsafe(`DROP TABLE gadgets`)
  }, 30_000)

  it('the deferred build leaves it to its builder instead of dropping it', async () => {
    const spec: ConcurrentIndexSpec = { name: LIVE, concurrent: true, ddl: LIVE_DDL }
    const live = await startLiveBuild(LIVE, LIVE_DDL)
    let rebuilt: string[] | 'still waiting'
    try {
      rebuilt = await within(10_000, ensureConcurrentIndexes(sql, [spec]))
    } finally {
      await live.finish()
    }

    expect(rebuilt).toEqual([])
    expect(await indexState(LIVE)).toBe('valid')
  }, 30_000)

  it('a boot does not queue behind a build of another index on the same table', async () => {
    // CREATE INDEX CONCURRENTLY IF NOT EXISTS takes the table lock before it
    // looks up the name, so even for an index that is already valid it waits
    // behind a running build, and can deadlock with it.
    await sql.unsafe(`CREATE INDEX widgets_code_lower_idx ON widgets (lower(code))`)
    const spec: ConcurrentIndexSpec = {
      name: 'widgets_code_lower_idx',
      concurrent: true,
      ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS widgets_code_lower_idx ON widgets (lower(code))',
    }
    const live = await startLiveBuild(LIVE, LIVE_DDL)
    let rebuilt: string[] | 'still waiting'
    try {
      rebuilt = await within(5_000, ensureConcurrentIndexes(sql, [spec]))
    } finally {
      await live.finish()
    }

    expect(rebuilt).toEqual([])
    expect(await indexState(LIVE)).toBe('valid')
    expect(await indexState('widgets_code_lower_idx')).toBe('valid')
  }, 30_000)

  it('the heal gives up on a busy table and drops the leftover on the next run', async () => {
    await sql.unsafe(`CREATE INDEX ${LIVE} ON widgets (name)`)
    await invalidate(LIVE)

    // A long transaction holding the table: DROP INDEX would queue behind it,
    // and every read of the table would queue behind the DROP.
    const reader = postgres(SCRATCH_URL, { max: 1, onnotice: () => {} })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let locked!: () => void
    const isLocked = new Promise<void>((resolve) => (locked = resolve))
    const held = reader.begin(async (tx) => {
      await tx`LOCK TABLE widgets IN ACCESS SHARE MODE`
      locked()
      await gate
    })
    await isLocked
    let healed: Awaited<ReturnType<typeof dropInvalidIndexes>> | 'still waiting'
    try {
      healed = await within(5_000, dropInvalidIndexes(sql, { lockTimeoutMs: 200 }))
    } finally {
      release()
      await held
      await reader.end({ timeout: 5 })
    }

    expect(healed).not.toBe('still waiting')
    if (healed === 'still waiting') return
    expect(healed.dropped).toEqual([])
    expect(healed.busy.map((i) => i.name)).toEqual([LIVE])
    expect(await indexState(LIVE)).toBe('invalid')

    const next = await dropInvalidIndexes(sql)
    expect(next.dropped.map((i) => i.name)).toEqual([LIVE])
    expect(await indexState(LIVE)).toBe('missing')
  }, 30_000)
})

describe('a build in another database on the same server', () => {
  // Two databases cloned from one template hold the same index under the same
  // OID, and the progress view lists builds from every database on the
  // server. A rebuild of the copy in B must not pass for a build of the
  // leftover in A.
  const TEMPLATE = `${SCRATCH}_t`
  const A = `${SCRATCH}_a`
  const B = `${SCRATCH}_b`
  const TWIN = 'gizmos_twin_idx'
  const urlOf = (db: string) => ADMIN_URL.replace(/\/[^/]+$/, `/${db}`)

  it('neither the check nor the build in A takes it for a build of its own leftover', async () => {
    const dropAll = () =>
      Promise.all(
        [A, B, TEMPLATE].map((db) => admin.unsafe(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`))
      )
    await dropAll()
    // Every database made below is dropped however the test ends.
    try {
      await build()
    } finally {
      await dropAll().catch(() => {})
    }
  }, 60_000)

  async function build() {
    await admin.unsafe(`CREATE DATABASE ${TEMPLATE}`)
    const template = postgres(urlOf(TEMPLATE), { max: 1, onnotice: () => {} })
    // The index expression waits on an advisory lock, so a rebuild in B can be
    // held in progress for as long as the test needs.
    await template.unsafe(`
      CREATE TABLE gizmos (id int PRIMARY KEY, name text);
      INSERT INTO gizmos SELECT g, 'g' || g FROM generate_series(1, 5) g;
      CREATE FUNCTION held(t text) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
        BEGIN PERFORM pg_advisory_xact_lock_shared(4242); RETURN t; END $$;
      CREATE INDEX ${TWIN} ON gizmos (held(name));
      UPDATE pg_index SET indisvalid = false WHERE indexrelid = '${TWIN}'::regclass;
    `)
    await template.end({ timeout: 5 })
    await admin.unsafe(`CREATE DATABASE ${A} TEMPLATE ${TEMPLATE}`)
    await admin.unsafe(`CREATE DATABASE ${B} TEMPLATE ${TEMPLATE}`)

    const inA = postgres(urlOf(A), { max: 1, onnotice: () => {} })
    const holder = postgres(urlOf(B), { max: 1, onnotice: () => {} })
    const rebuilder = postgres(urlOf(B), { max: 1, onnotice: () => {} })
    let rebuild: Promise<unknown> | undefined
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let locked!: () => void
    const lockTaken = new Promise<void>((resolve) => (locked = resolve))
    const held = holder.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(4242)`
      locked()
      await gate
    })
    try {
      // If the holder fails before it takes the lock, fail now, not at the timeout.
      const endedEarly = held.then(() => {
        throw new Error('the lock holder ended before taking the lock')
      })
      endedEarly.catch(() => {})
      await Promise.race([lockTaken, endedEarly])
      const [twinInA] = await inA.unsafe<{ oid: number }[]>(
        `SELECT '${TWIN}'::regclass::oid AS oid`
      )
      // A plain REINDEX keeps the index's OID, so B's progress row names the
      // OID the leftover has in A.
      rebuild = rebuilder.unsafe(`REINDEX INDEX ${TWIN}`).then(() => undefined)
      const deadline = Date.now() + 15_000
      for (;;) {
        const rows = await admin.unsafe<{ index_relid: number }[]>(
          `SELECT p.index_relid FROM pg_stat_progress_create_index p
             JOIN pg_database d ON d.oid = p.datid
            WHERE d.datname = $1`,
          [B]
        )
        if (rows.length > 0) {
          expect(rows.map((r) => r.index_relid)).toEqual([twinInA!.oid])
          break
        }
        if (Date.now() > deadline) throw new Error(`the rebuild in ${B} never started`)
        await new Promise((resolve) => setTimeout(resolve, 50))
      }

      const report = await verifySchemaPostconditions(inA)
      expect(report.observed.invalidIndexes.map((i) => i.name)).toEqual([TWIN])
      expect(report.observed.buildingIndexes).toEqual([])
      expect(report.violations.some((v) => v.detail.includes(TWIN))).toBe(true)

      const spec: ConcurrentIndexSpec = {
        name: TWIN,
        concurrent: false,
        ddl: `CREATE INDEX IF NOT EXISTS ${TWIN} ON gizmos (held(name))`,
      }
      expect(await ensureConcurrentIndexes(inA, [spec])).toEqual([TWIN])
      const [state] = await inA.unsafe<{ indisvalid: boolean }[]>(
        `SELECT indisvalid FROM pg_index WHERE indexrelid = '${TWIN}'::regclass`
      )
      expect(state!.indisvalid).toBe(true)
    } finally {
      release()
      await held.catch(() => {})
      await rebuild?.catch(() => {})
      await Promise.all([inA, holder, rebuilder].map((c) => c.end({ timeout: 5 }).catch(() => {})))
    }
  }
})

describe('verifySchemaPostconditions', () => {
  it('reports an invalid index as a violation', async () => {
    await sql.unsafe(`CREATE INDEX widgets_name_idx ON widgets (name)`)
    await invalidate('widgets_name_idx')
    const report = await verifySchemaPostconditions(sql)
    expect(report.ok).toBe(false)
    expect(report.violations.some((v) => v.kind === 'invalid_index')).toBe(true)
    expect(report.violations.find((v) => v.kind === 'invalid_index')!.detail).toContain(
      'widgets_name_idx'
    )
  })

  it('reports every concurrent index as missing on a database that has none', async () => {
    const report = await verifySchemaPostconditions(sql)
    expect(report.ok).toBe(false)
    const missing = report.violations.filter((v) => v.kind === 'missing_index')
    expect(missing).toHaveLength(CONCURRENT_INDEX_SPECS.length)
  })

  it('reports every required extension as missing when none is installed', async () => {
    const report = await verifySchemaPostconditions(sql)
    const missingExt = report.violations.filter((v) => v.kind === 'missing_extension')
    expect(missingExt.map((v) => v.detail)).toEqual(
      REQUIRED_EXTENSIONS.map((e) => `extension ${e} is not installed`)
    )
  })

  it('reports a missing or invalid background index as pending work, not a violation', async () => {
    const deferred: ConcurrentIndexSpec[] = [
      {
        name: 'widgets_deferred_code_idx',
        concurrent: true,
        ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS widgets_deferred_code_idx ON widgets (code)',
      },
      {
        name: 'widgets_deferred_never_idx',
        concurrent: true,
        ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS widgets_deferred_never_idx ON widgets (name)',
      },
    ]
    await sql.unsafe(`CREATE INDEX widgets_deferred_code_idx ON widgets (code)`)
    await invalidate('widgets_deferred_code_idx')

    const report = await verifySchemaPostconditions(sql, { deferredIndexSpecs: deferred })
    expect(report.observed.pendingIndexes.sort()).toEqual([
      'widgets_deferred_code_idx',
      'widgets_deferred_never_idx',
    ])
    const named = report.violations.filter((v) => v.detail.includes('widgets_deferred_'))
    expect(named).toEqual([])

    // The same invalid index, not on the background list, is a violation.
    const plain = await verifySchemaPostconditions(sql)
    expect(plain.violations.some((v) => v.detail.includes('widgets_deferred_code_idx'))).toBe(true)
    await sql.unsafe(`DROP INDEX widgets_deferred_code_idx`)
  })

  it('reports an index another session is still building as building, not a violation', async () => {
    // A real build, not a flipped flag: the catalogue reads the same for a
    // build in progress and a killed one, and only the progress view tells
    // them apart.
    const BUILDING = 'widgets_name_code_idx'

    // Made before the build starts (it takes a lock the build would block). A real leftover on the same table: a build that was killed, not one that
    // is running. Matching by table instead of by index would hide it.
    const LEFTOVER = 'widgets_code_leftover_idx'
    await sql.unsafe(`CREATE INDEX ${LEFTOVER} ON widgets (code, name)`)
    await invalidate(LEFTOVER)
    const live = await startLiveBuild(
      BUILDING,
      `CREATE INDEX CONCURRENTLY ${BUILDING} ON widgets (name, code)`
    )
    let report: Awaited<ReturnType<typeof verifySchemaPostconditions>>
    try {
      report = await verifySchemaPostconditions(sql)
    } finally {
      await live.finish()
    }

    expect(report.violations.filter((v) => v.detail.includes(BUILDING))).toEqual([])
    expect(report.violations.some((v) => v.detail.includes(LEFTOVER))).toBe(true)
    expect(report.observed.invalidIndexes.map((i) => i.name)).toEqual([LEFTOVER])
    expect(report.observed.buildingIndexes).toEqual([BUILDING])
    expect(await indexState(BUILDING)).toBe('valid')
  }, 30_000)

  it('keeps a required boot index that another session is building as a violation', async () => {
    const BOOT = CONCURRENT_INDEX_SPECS[0]!.name
    const live = await startLiveBuild(BOOT, `CREATE INDEX CONCURRENTLY ${BOOT} ON widgets (name)`)
    let report: Awaited<ReturnType<typeof verifySchemaPostconditions>>
    try {
      report = await verifySchemaPostconditions(sql)
    } finally {
      await live.finish()
    }

    const named = report.violations.filter((v) => v.detail.includes(BOOT))
    expect(named.map((v) => v.kind)).toEqual(['invalid_index'])
    expect(named[0]!.detail).toContain('still being built by another session')
    expect(report.observed.buildingIndexes).toEqual([])
  }, 30_000)

  it('derives what must exist from the creator list, not from a second list', async () => {
    // A hand-maintained "expected indexes" list would drift the day someone
    // added a spec. This asserts the two are the same object, so they cannot.
    const report = await verifySchemaPostconditions(sql)
    expect(report.observed.missingIndexes).toEqual(CONCURRENT_INDEX_SPECS.map((s) => s.name))
  })
})

describe('ensureConcurrentIndexes', () => {
  const spec: ConcurrentIndexSpec = {
    name: 'widgets_name_idx',
    concurrent: true,
    ddl: 'CREATE INDEX CONCURRENTLY IF NOT EXISTS widgets_name_idx ON widgets (name)',
  }

  async function isValid(name: string): Promise<boolean> {
    const [row] = await sql.unsafe(
      `SELECT indisvalid FROM pg_index WHERE indexrelid = '${name}'::regclass`
    )
    return row!.indisvalid as boolean
  }

  it('drops and rebuilds a spec index a killed build left INVALID', async () => {
    // Without the guard the build below is the verbatim IF NOT EXISTS that the
    // first describe proves skips an invalid index.
    await sql.unsafe(`CREATE INDEX widgets_name_idx ON widgets (name)`)
    await invalidate('widgets_name_idx')

    const rebuilt = await ensureConcurrentIndexes(sql, [spec])

    expect(rebuilt).toEqual(['widgets_name_idx'])
    expect(await isValid('widgets_name_idx')).toBe(true)
  })

  it('leaves a valid spec index in place', async () => {
    await sql.unsafe(`CREATE INDEX widgets_name_idx ON widgets (name)`)
    const [before] = await sql.unsafe(`SELECT 'widgets_name_idx'::regclass::oid AS oid`)

    expect(await ensureConcurrentIndexes(sql, [spec])).toEqual([])

    const [after] = await sql.unsafe(`SELECT 'widgets_name_idx'::regclass::oid AS oid`)
    expect(after!.oid).toBe(before!.oid)
  })

  it('builds a spec index that does not exist yet', async () => {
    expect(await ensureConcurrentIndexes(sql, [spec])).toEqual([])
    expect(await isValid('widgets_name_idx')).toBe(true)
  })

  it('reports each build it does, and nothing for an index that is already valid', async () => {
    const events: IndexBuildEvent[] = []
    const record = (e: IndexBuildEvent) => events.push(e)

    await ensureConcurrentIndexes(sql, [spec], record)
    expect(events.map((e) => [e.phase, e.name, e.reason])).toEqual([
      ['start', 'widgets_name_idx', 'missing'],
      ['done', 'widgets_name_idx', 'missing'],
    ])
    expect(events[1]!.durationMs).toBeGreaterThanOrEqual(0)

    events.length = 0
    await ensureConcurrentIndexes(sql, [spec], record)
    expect(events).toEqual([])

    await invalidate('widgets_name_idx')
    await ensureConcurrentIndexes(sql, [spec], record)
    expect(events.map((e) => [e.phase, e.reason])).toEqual([
      ['start', 'invalid'],
      ['done', 'invalid'],
    ])
  })
})

describe('migration preflight', () => {
  const healthy: PreflightFacts = {
    serverVersion: '18.1',
    serverVersionNum: 180001,
    database: 'qb',
    user: 'quackback',
    canCreateTemp: true,
    extensions: {
      vector: { available: '0.8.1', installed: '0.8.1' },
      pg_trgm: { available: '1.6', installed: null },
    },
  }

  it('passes this test server', async () => {
    expect(preflightProblems(await readPreflightFacts(sql))).toEqual([])
  })

  it('passes a healthy server', () => {
    expect(preflightProblems(healthy)).toEqual([])
  })

  it('names an old PostgreSQL server', () => {
    const problems = preflightProblems({
      ...healthy,
      serverVersion: '13.9',
      serverVersionNum: 130009,
    })
    expect(problems).toEqual([
      'PostgreSQL 14 or newer is required, but this server runs 13.9. Upgrade PostgreSQL.',
    ])
  })

  it('names a missing pgvector', () => {
    const problems = preflightProblems({
      ...healthy,
      extensions: { ...healthy.extensions, vector: { available: null, installed: null } },
    })
    expect(problems).toEqual([
      'The "vector" extension (pgvector) is not available on this server. Install pgvector ' +
        '0.5.0 or newer for your PostgreSQL version (or use the pgvector/pgvector Docker image).',
    ])
  })

  it('names an available pgvector that is too old for HNSW', () => {
    const problems = preflightProblems({
      ...healthy,
      extensions: { ...healthy.extensions, vector: { available: '0.4.4', installed: null } },
    })
    expect(problems).toEqual([
      'pgvector 0.4.4 is available on this server, but HNSW indexes need 0.5.0 or newer. ' +
        'Upgrade the pgvector package on the database server.',
    ])
  })

  it('asks for ALTER EXTENSION when a newer pgvector is available than the one installed', () => {
    const problems = preflightProblems({
      ...healthy,
      extensions: { ...healthy.extensions, vector: { available: '0.8.1', installed: '0.4.4' } },
    })
    expect(problems).toEqual([
      'pgvector 0.4.4 is installed in database "qb", but HNSW indexes need 0.5.0 or newer. ' +
        'Run as a superuser: ALTER EXTENSION vector UPDATE;',
    ])
  })

  it('asks for a package upgrade when the installed pgvector is the newest available', () => {
    const problems = preflightProblems({
      ...healthy,
      extensions: { ...healthy.extensions, vector: { available: '0.4.4', installed: '0.4.4' } },
    })
    expect(problems).toEqual([
      'pgvector 0.4.4 is installed in database "qb", but HNSW indexes need 0.5.0 or newer. ' +
        'Upgrade the pgvector package on the database server, then run as a superuser: ' +
        'ALTER EXTENSION vector UPDATE;',
    ])
  })

  it('compares versions numerically, not as text', () => {
    const problems = preflightProblems({
      ...healthy,
      extensions: { ...healthy.extensions, vector: { available: '0.10.0', installed: '0.10.0' } },
    })
    expect(problems).toEqual([])
  })

  it('names a missing pg_trgm', () => {
    const problems = preflightProblems({
      ...healthy,
      extensions: { ...healthy.extensions, pg_trgm: { available: null, installed: null } },
    })
    expect(problems).toEqual([
      'The "pg_trgm" extension is not available on this server. ' +
        'Install the PostgreSQL contrib package for your PostgreSQL version.',
    ])
  })

  it('names a missing TEMPORARY privilege', () => {
    const problems = preflightProblems({ ...healthy, canCreateTemp: false })
    expect(problems).toEqual([
      'The database user "quackback" lacks the TEMPORARY privilege on database "qb", ' +
        'which the upgrade needs. Run as a superuser: GRANT TEMPORARY ON DATABASE "qb" TO "quackback";',
    ])
  })

  it('requires only what the run will exercise', () => {
    const broken: PreflightFacts = {
      ...healthy,
      serverVersion: '13.9',
      serverVersionNum: 130009,
      canCreateTemp: false,
      extensions: {
        vector: { available: null, installed: null },
        pg_trgm: { available: null, installed: null },
      },
    }
    const none = { migrationsPending: false, extensions: false, tempTables: false }
    expect(preflightProblems(broken, none)).toEqual([])
    expect(preflightProblems(broken, { ...none, tempTables: true })).toEqual([
      expect.stringContaining('lacks the TEMPORARY privilege'),
    ])
    expect(preflightProblems(broken, { ...none, migrationsPending: true })).toEqual([
      expect.stringContaining('PostgreSQL 14 or newer is required'),
    ])
    expect(preflightProblems(broken, { ...none, extensions: true })).toEqual([
      expect.stringContaining('"vector" extension'),
      expect.stringContaining('"pg_trgm" extension'),
    ])
  })

  it('lists every problem in one readable error', () => {
    const err = new MigrationPreflightError(['first problem', 'second problem'])
    expect(err.message).toBe(
      'The database is not ready for this version of Quackback; no migrations were applied.\n' +
        '  - first problem\n' +
        '  - second problem'
    )
  })

  it('reads a missing TEMPORARY privilege from the catalogue, and explains a failed CREATE EXTENSION', async () => {
    const role = `qb_p10_lowpriv_${randomUUID().replace(/-/g, '').slice(0, 8)}`
    await admin.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD 'lowpriv'`)
    await admin.unsafe(`REVOKE TEMPORARY ON DATABASE ${SCRATCH} FROM PUBLIC`)
    const url = new URL(ADMIN_URL)
    url.username = role
    url.password = 'lowpriv'
    url.pathname = `/${SCRATCH}`
    const low = postgres(url.toString(), { max: 1, onnotice: () => {} })
    try {
      const facts = await readPreflightFacts(low)
      expect(facts.canCreateTemp).toBe(false)
      expect(facts.user).toBe(role)
      await expect(assertMigrationPreflight(low)).rejects.toThrow(/TEMPORARY privilege/)
      // This role cannot create extensions, and the scratch database has none.
      await expect(ensureExtensions(low)).rejects.toThrow(
        /Could not create the "vector" extension in database "qb_p10_ops_\w+".*CREATE EXTENSION IF NOT EXISTS vector;/s
      )
    } finally {
      await low.end({ timeout: 5 }).catch(() => {})
      await admin.unsafe(`GRANT TEMPORARY ON DATABASE ${SCRATCH} TO PUBLIC`).catch(() => {})
      await admin.unsafe(`DROP ROLE IF EXISTS ${role}`).catch(() => {})
    }
  })
})
