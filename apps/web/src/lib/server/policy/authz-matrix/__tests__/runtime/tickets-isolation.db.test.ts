/**
 * The tickets slice across two workspaces in one process.
 *
 * Each workspace has a database of its own and is entered the way a request
 * enters it: through a workspace scope that decides which database `db` is.
 * Both are seeded with the same names and titles, so only ids and a planted
 * marker tell a row of one from a row of the other.
 *
 * A wrong database would not look wrong. Its own people, roles and rows agree
 * with each other, so every permission check on it still passes. That is why
 * each attempt here is paired with a control: the same call, with the same
 * ids, is first shown to work at home.
 *
 * For every entry point, in both directions:
 * - a caller signed in to one workspace, or holding one of its keys, is
 *   refused by the other;
 * - a caller who holds every permission in their own workspace calls it there
 *   with ids of real rows in the other. A call that names such a row is
 *   rejected, and no answer carries the other workspace's ids or marker;
 * - the other workspace's rows are the same after the attempt as before it;
 * - the same input then works in the workspace its rows belong to.
 *
 * The process runs as a pooled one, so a `db` call made outside any workspace
 * fails instead of landing in a default database.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

const own = vi.hoisted(() => {
  const shared = process.env.DATABASE_URL!
  const run = `${process.pid}_${Date.now().toString(36)}`
  // No workspace is the default: an unscoped `db` call has nowhere to land.
  delete process.env.DATABASE_URL
  process.env.QUACKBACK_TENANCY = 'pooled'
  // Required by the configuration of a pooled process. Nothing here connects to it.
  process.env.QUACKBACK_CONTROL_DATABASE_URL = 'postgresql://registry.invalid/registry'
  process.env.SECRET_KEY = 'test-secret-key-that-is-at-least-32-characters-long'
  process.env.BASE_URL = 'http://acme.example'
  return { shared, alpha: `qb_access_alpha_${run}`, bravo: `qb_access_bravo_${run}` }
})

vi.mock('@tanstack/react-start', async () => (await import('./harness')).serverFnStandIn())
vi.mock('@tanstack/react-router', async () => (await import('./harness')).fileRouteStandIn())
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('@/lib/server/auth/request-session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRequestSession: async () => (await import('./world')).currentSession(),
}))

import postgres from 'postgres'
import { createDbOnConnection } from '@/lib/server/db'
import {
  createWorkspaceScope,
  runWithWorkspaceScope,
} from '@/lib/server/workspaces/workspace-context'
import {
  makeWorkspaceDescriptor,
  makeWorkspaceSecrets,
} from '@/lib/server/__tests__/workspace-scope'
import { createMigratedDatabase, dropDatabase, siblingDatabaseUrl } from './databases'
import {
  allowedCallerIn,
  buildInput,
  coveredCases,
  describeOutcome,
  loadRuntimeEntries,
  notAdmitted,
  outcomeOfRoute,
  outcomeOfServerFn,
  reportProblems,
  scannedRequirements,
  turnedAway,
  type Outcome,
  type RouteCall,
  type RuntimeEntry,
} from './harness'
import { TICKETS_CASES, TICKETS_SLICE } from './tickets.slice'
import {
  actAs,
  seedWorkspace,
  TICKET_SCOPES,
  type Caller,
  type Workspace,
  type WorkspaceEntry,
} from './world'

const requirements = scannedRequirements(TICKETS_SLICE)

interface Side {
  ws: Workspace
  sql: postgres.Sql
  ownerKey: string
}

let alpha: Side
let bravo: Side
let runtime: Map<string, RuntimeEntry>

/** A way into the workspace whose database is `name`, through a real scope. */
function entryFor(key: string, name: string): { entry: WorkspaceEntry; sql: postgres.Sql } {
  const sql = postgres(siblingDatabaseUrl(own.shared, name), { max: 4, onnotice: () => {} })
  const scope = createWorkspaceScope({
    workspace: makeWorkspaceDescriptor(key),
    db: createDbOnConnection(sql),
    sql: sql as never,
    secrets: makeWorkspaceSecrets(key),
    origin: 'test',
  })
  return { entry: { key, run: (fn) => runWithWorkspaceScope(scope, fn) }, sql }
}

async function openSide(key: string, name: string, marker: string): Promise<Side> {
  const { entry, sql } = entryFor(key, name)
  const ws = await seedWorkspace(entry, marker)
  return { ws, sql, ownerKey: await ws.apiKeyFor(ws.owner, TICKET_SCOPES) }
}

beforeAll(async () => {
  // Migrated separately, so no seeded row has the same id in both.
  await Promise.all([
    createMigratedDatabase(own.shared, own.alpha),
    createMigratedDatabase(own.shared, own.bravo),
  ])
  alpha = await openSide('alpha', own.alpha, 'qbmarkalpha')
  bravo = await openSide('bravo', own.bravo, 'qbmarkbravo')
  runtime = await loadRuntimeEntries(TICKETS_SLICE)
}, 300_000)

afterAll(async () => {
  try {
    await Promise.all([alpha?.sql.end({ timeout: 5 }), bravo?.sql.end({ timeout: 5 })])
  } finally {
    await Promise.all([dropDatabase(own.shared, own.alpha), dropDatabase(own.shared, own.bravo)])
  }
}, 300_000)

const directions = (): Array<[home: Side, other: Side]> => [
  [alpha, bravo],
  [bravo, alpha],
]

const covered = () => coveredCases(TICKETS_CASES, requirements.byKey, runtime)

/** Make the call inside `side`, as `session` or with `apiKey`. */
function callIn(
  side: Side,
  entry: RuntimeEntry,
  input: unknown,
  session: Caller,
  apiKey: string
): Promise<Outcome> {
  return side.ws.run(() =>
    entry.kind === 'server-fn'
      ? actAs(session, () => outcomeOfServerFn(() => entry.call(input)))
      : outcomeOfRoute(() => entry.call(input as RouteCall, apiKey))
  )
}

const SLICE_TABLES = `
  SELECT table_name FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    AND (table_name LIKE 'ticket%' OR table_name LIKE 'conversation%' OR table_name = 'settings')
  ORDER BY table_name`

/** A digest of every row in the slice's tables of one workspace. */
async function fingerprint(side: Side): Promise<string> {
  const tables = await side.sql.unsafe<{ table_name: string }[]>(SLICE_TABLES)
  const parts = tables.map(
    ({ table_name }) =>
      `SELECT '${table_name}' AS t, coalesce(md5(string_agg(md5(r::text), '' ORDER BY md5(r::text))), '') AS h FROM "${table_name}" r`
  )
  const rows = await side.sql.unsafe<{ t: string; h: string }[]>(parts.join(' UNION ALL '))
  return rows.map((r) => `${r.t}:${r.h}`).join('|')
}

/** Ids of the other workspace's planted rows that `value` names. */
const idsOf = (value: unknown, other: Side): string[] => {
  const text = JSON.stringify(value) ?? ''
  return [...other.ws.plantedIds].filter((id) => text.includes(id))
}

/**
 * The other workspace's ids and marker in an answer. What the call itself sent
 * is not counted: a refusal may quote the id it was asked for.
 */
function carriedBack(answer: Outcome, input: unknown, other: Side): string[] {
  const sent = JSON.stringify(input) ?? ''
  const text = JSON.stringify(answer) ?? ''
  return [...other.ws.plantedIds, other.ws.marker].filter(
    (token) => text.includes(token) && !sent.includes(token)
  )
}

describe('tickets slice: two workspaces', () => {
  it('seeds two workspaces that share no planted id', () => {
    expect(alpha.ws.plantedIds.size).toBeGreaterThan(0)
    for (const id of alpha.ws.plantedIds) expect(bravo.ws.plantedIds.has(id)).toBe(false)
    expect(alpha.ws.marker).not.toBe(bravo.ws.marker)
  })

  it('refuses a caller of one workspace in the other', async () => {
    const problems: string[] = []
    for (const { key, case: c, requirement, entry } of covered()) {
      for (const [home, other] of directions()) {
        // The other workspace's own caller, key and input, presented at home.
        const outcome = await callIn(
          home,
          entry,
          await c.input(other.ws),
          allowedCallerIn(other.ws, requirement),
          other.ownerKey
        )
        if (outcome.ended !== 'refused') {
          problems.push(
            `${key}: ${home.ws.key} answered a caller of ${other.ws.key} with "${describeOutcome(outcome)}"`
          )
        }
      }
    }
    reportProblems('entry points that admitted a caller of another workspace', problems)
  }, 300_000)

  it('keeps one workspace out of reach of ids from the other', async () => {
    const problems: string[] = []
    const seen = { named: 0, unnamed: 0 }
    for (const { key, case: c, requirement, entry } of covered()) {
      for (const [home, other] of directions()) {
        const where = `${key} (${home.ws.key} with ids of ${other.ws.key})`

        // A real call of the other workspace. When it names rows there, it is
        // the attempt. When it names none, there is no id to carry across, so
        // the attempt is the caller's own call at home, read for foreign rows.
        const foreign = await buildInput(other.ws, c.input)
        const named = idsOf(foreign.input, other).length > 0
        const attempted = named ? foreign : await buildInput(home.ws, c.input)
        const input = attempted.input
        seen[named ? 'named' : 'unnamed'] += 1
        const before = await fingerprint(other)

        const attempt = await callIn(
          home,
          entry,
          input,
          allowedCallerIn(home.ws, requirement),
          home.ownerKey
        )

        if (attempt.ended === 'refused' || attempt.ended === 'failed') {
          // The caller is allowed at home, so neither says anything about isolation.
          problems.push(`${where}: could not be judged, "${describeOutcome(attempt)}"`)
        } else if (named && !turnedAway(c, attempt)) {
          problems.push(`${where}: answered a call that names its rows`)
        } else if (!named) {
          const problem = notAdmitted(c, attempt, attempted)
          if (problem) problems.push(`${where}: its own call ${problem}`)
        }
        const carried = carriedBack(attempt, input, other)
        if (carried.length > 0) problems.push(`${where}: the answer carries ${carried.join(', ')}`)
        if ((await fingerprint(other)) !== before) {
          problems.push(`${where}: rows of ${other.ws.key} changed`)
        }

        // Control: the foreign input is a valid call where its rows live.
        const control = await callIn(
          other,
          entry,
          foreign.input,
          allowedCallerIn(other.ws, requirement),
          other.ownerKey
        )
        const problem = notAdmitted(c, control, foreign)
        if (problem) problems.push(`${where}: control ${problem}`)
      }
    }
    // Both kinds must occur, or one of the two rules above judged nothing.
    expect(seen.named).toBeGreaterThan(0)
    expect(seen.unnamed).toBeGreaterThan(0)
    reportProblems('entry points that reached across workspaces', problems)
  }, 300_000)
})
