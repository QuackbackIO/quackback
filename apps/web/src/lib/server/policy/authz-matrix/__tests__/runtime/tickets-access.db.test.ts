/**
 * The tickets slice, called for real by every kind of caller, in one
 * single-workspace install.
 *
 * The authorization matrix reads from source which permission each entry point
 * requires. This suite takes that reading as the expectation and proves it at
 * runtime: every server function and REST handler of the slice is called
 * through its real gate, against a real database, by callers who should pass
 * and callers who should not.
 *
 * For each entry point:
 * - the allowed caller gets past the gate with the case's input, which proves
 *   the input is valid and the fixture can sign in at all;
 * - a teammate whose role holds every permission but the required one is
 *   refused, and the refusal names that permission;
 * - a signed-out caller, a portal user and a caller with no key are refused;
 * - each principal class the matrix models gets the outcome the matrix states.
 *
 * Real here: the handlers, the validators, the gate, the permission resolver,
 * the role and assignment rows, the API keys and their scopes. Stood in for:
 * the session cookie (see `world.ts`).
 *
 * The inventory is checked three ways: the entry points the scanner reads from
 * source, the functions and handlers the modules export when imported, and the
 * cases in `tickets.slice.ts` must be the same set. A new entry point in the
 * slice fails here until it has a case.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'

const own = vi.hoisted(() => {
  const shared = process.env.DATABASE_URL!
  const name = `qb_access_single_${process.pid}_${Date.now().toString(36)}`
  const url = new URL(shared)
  url.pathname = `/${name}`
  // The install's one database: every unscoped `db` call lands here.
  process.env.DATABASE_URL = url.toString()
  process.env.SECRET_KEY = 'test-secret-key-that-is-at-least-32-characters-long'
  process.env.BASE_URL = 'http://acme.example'
  return { shared, name }
})

vi.mock('@tanstack/react-start', async () => (await import('./harness')).serverFnStandIn())
vi.mock('@tanstack/react-router', async () => (await import('./harness')).fileRouteStandIn())
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('@/lib/server/auth/request-session', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRequestSession: async () => (await import('./world')).currentSession(),
}))

import { PRINCIPAL_CLASS_BY_ID, type PrincipalClassId } from '../../principals'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import type { PermissionKey } from '@/lib/shared/permissions'
import { createMigratedDatabase, dropDatabase } from './databases'
import {
  allowedCallerIn,
  buildInput,
  caseKey,
  coveredCases,
  describeOutcome,
  loadRuntimeEntries,
  matrixOutcome,
  notAdmitted,
  outcomeOfRoute,
  outcomeOfServerFn,
  reportProblems,
  scannedEntryPoints,
  scannedRequirements,
  turnedAway,
  type Outcome,
  type Requirement,
  type RouteCall,
  type RuntimeEntry,
  type SliceCase,
} from './harness'
import { TICKETS_CASES, TICKETS_SLICE } from './tickets.slice'
import {
  actAs,
  seedWorkspace,
  SIGNED_OUT,
  TICKET_SCOPES,
  type Caller,
  type Workspace,
} from './world'

const scanned = scannedEntryPoints(TICKETS_SLICE)
const requirements = scannedRequirements(TICKETS_SLICE)

let ws: Workspace
let runtime: Map<string, RuntimeEntry>

beforeAll(async () => {
  await createMigratedDatabase(own.shared, own.name)
  // No workspace scope: `db` is the install's one database.
  ws = await seedWorkspace({ key: 'acme', run: (fn) => fn() }, 'qbmarkalpha')
  runtime = await loadRuntimeEntries(TICKETS_SLICE)
}, 300_000)

afterAll(async () => {
  try {
    const pool = (globalThis as { __db?: { $client?: { end?: () => Promise<void> } } }).__db
    await pool?.$client?.end?.()
  } finally {
    await dropDatabase(own.shared, own.name)
  }
}, 300_000)

/** A caller on either kind of entry point: a session, or the key that acts for one. */
interface Presented {
  label: string
  session: Caller
  /** Scopes of the key made for a route call. Undefined is a legacy key with the shared scopes. */
  keyScopes?: readonly ApiKeyScope[]
}

const keys = new Map<string, string>()

async function keyOf(who: Presented): Promise<string | null> {
  const creator = who.session
  if (creator.kind !== 'session') return null
  const id = `${creator.principalId}:${who.keyScopes?.join(',') ?? '*'}`
  let key = keys.get(id)
  if (!key) keys.set(id, (key = await ws.apiKeyFor(creator, who.keyScopes)))
  return key
}

/** Call a server function as `who`, or a route with the key that acts for `who`. */
async function call(entry: RuntimeEntry, input: unknown, who: Presented): Promise<Outcome> {
  if (entry.kind === 'server-fn') {
    return actAs(who.session, () => outcomeOfServerFn(() => entry.call(input)))
  }
  const key = await keyOf(who)
  return outcomeOfRoute(() => entry.call(input as RouteCall, key))
}

const covered = () => coveredCases(TICKETS_CASES, requirements.byKey, runtime)

/** The input of a case for each permission it can require. */
function inputsByPermission(
  c: SliceCase,
  requirement: Requirement
): Array<[PermissionKey, SliceCase['input']]> {
  return [
    ...requirement.permissions.map((p) => [p, c.input] as [PermissionKey, SliceCase['input']]),
    ...requirement.dynamicPermissions.map(
      (p) => [p, c.variants?.[p] ?? c.input] as [PermissionKey, SliceCase['input']]
    ),
  ]
}

describe('tickets slice: inventory', () => {
  it('reads every gate of the slice without an error', () => {
    expect(requirements.errors).toEqual([])
  })

  it('has the same entry points in source, at runtime and in the cases', () => {
    const inSource = scanned.map((e) => caseKey(e.file, e.surface)).sort()
    const atRuntime = [...runtime.keys()].sort()
    const inCases = Object.keys(TICKETS_CASES).sort()
    expect(inSource.length).toBeGreaterThan(0)
    expect(new Set(inSource).size).toBe(inSource.length)
    expect(atRuntime).toEqual(inSource)
    expect(inCases).toEqual(inSource)
  })

  it('finds a gate on every entry point', () => {
    const problems = scanned
      .filter((e) => !e.gated || !requirements.byKey.has(caseKey(e.file, e.surface)))
      .map((e) => `${caseKey(e.file, e.surface)} holds no gate the scanner can read`)
    reportProblems('entry points without a gate', problems)
  })

  it('has one input per permission where the input decides the permission', () => {
    const problems: string[] = []
    for (const [key, c] of Object.entries(TICKETS_CASES)) {
      const wanted = [...(requirements.byKey.get(key)?.dynamicPermissions ?? [])].sort()
      const given = Object.keys(c.variants ?? {}).sort()
      if (wanted.join() !== given.join()) {
        problems.push(`${key}: variants [${given}] but the gate lists [${wanted}]`)
      }
    }
    reportProblems('cases whose variants do not match the gate', problems)
  })
})

describe('tickets slice: who may call what', () => {
  it('admits the allowed caller with the input of each case', async () => {
    const problems: string[] = []
    for (const { key, case: c, requirement, entry } of covered()) {
      const who = {
        label: 'allowed',
        session: allowedCallerIn(ws, requirement),
        keyScopes: TICKET_SCOPES,
      }
      for (const input of [c.input, ...Object.values(c.variants ?? {})]) {
        const built = await buildInput(ws, input)
        const problem = notAdmitted(c, await call(entry, built.input, who), built)
        if (problem) problems.push(`${key}: ${problem}`)
      }
    }
    reportProblems('entry points that did not admit the allowed caller', problems)
  }, 300_000)

  it('refuses a teammate who holds every permission but the required one', async () => {
    const problems: string[] = []
    const lacked = new Set<PermissionKey>()
    for (const { key, case: c, requirement, entry } of covered()) {
      for (const [permission, input] of inputsByPermission(c, requirement)) {
        const who = {
          label: `all but ${permission}`,
          session: await ws.teammateLacking(permission),
          keyScopes: TICKET_SCOPES,
        }
        const outcome = await call(entry, await input(ws), who)
        lacked.add(permission)
        // The refusal must name the permission: any other refusal would pass
        // for a reason the gate metadata does not describe.
        if (outcome.ended !== 'refused' || !outcome.message.includes(`'${permission}'`)) {
          problems.push(`${key}: ${who.label} got "${describeOutcome(outcome)}"`)
        }
      }
    }
    expect(lacked.size).toBeGreaterThan(1)

    // Control: the same teammate passes a gate that asks for something else,
    // so the refusals above come from the one missing permission and not from
    // a role that resolves to nothing.
    for (const permission of lacked) {
      const elsewhere = covered().find(
        ({ requirement }) =>
          requirement.permissions.length > 0 &&
          requirement.dynamicPermissions.length === 0 &&
          !requirement.permissions.includes(permission)
      )
      if (!elsewhere) {
        problems.push(`no entry point in the slice asks for something other than ${permission}`)
        continue
      }
      const who = {
        label: `all but ${permission}`,
        session: await ws.teammateLacking(permission),
        keyScopes: TICKET_SCOPES,
      }
      const outcome = await call(elsewhere.entry, await elsewhere.case.input(ws), who)
      if (outcome.ended === 'refused' || outcome.ended === 'failed') {
        problems.push(`${elsewhere.key}: ${who.label} got "${describeOutcome(outcome)}"`)
      }
    }
    reportProblems('entry points that admitted a caller without the permission', problems)
  }, 300_000)

  it('refuses a caller who presents nothing', async () => {
    const problems: string[] = []
    for (const { key, case: c, entry } of covered()) {
      const outcome = await call(entry, await c.input(ws), { label: 'nobody', session: SIGNED_OUT })
      if (outcome.ended !== 'refused') problems.push(`${key}: got "${describeOutcome(outcome)}"`)
    }
    reportProblems('entry points that admitted a caller with no session or key', problems)
  }, 300_000)

  it('gives each principal class the outcome the matrix states', async () => {
    // The classes that sign in through this slice's gates. Widget visitors
    // sign in through a gate of their own, whose entry points are not in it.
    const classes: Array<[PrincipalClassId, () => Presented]> = [
      ['admin', () => ({ label: 'owner', session: ws.owner })],
      ['member', () => ({ label: 'manager', session: ws.manager })],
      ['portal_user', () => ({ label: 'portal user', session: ws.otherPortalUser })],
      ['full_api_key', () => ({ label: 'owner key', session: ws.owner })],
      [
        'scoped_api_key',
        () => ({
          label: 'owner key with read scopes',
          session: ws.owner,
          keyScopes: [...(PRINCIPAL_CLASS_BY_ID.scoped_api_key.mcpScopes ?? [])] as ApiKeyScope[],
        }),
      ],
    ]
    const problems: string[] = []
    const seen = { allow: 0, deny: 0 }
    for (const { key, case: c, requirement, entry } of covered()) {
      for (const [classId, present] of classes) {
        const cls = PRINCIPAL_CLASS_BY_ID[classId]
        const expected = matrixOutcome(cls, requirement)
        if (expected === 'n/a') continue
        // Where the input decides the permission, the matrix allows a class
        // that holds any one of them. It passes with the inputs that need one
        // it holds.
        const inputs =
          expected === 'allow' && requirement.dynamicPermissions.length > 0
            ? requirement.dynamicPermissions
                .filter((p) => cls.permissions.has(p))
                .map((p) => c.variants?.[p] ?? c.input)
            : [c.input]
        for (const input of inputs) {
          const outcome = await call(entry, await input(ws), present())
          seen[expected] += 1
          const refused = outcome.ended === 'refused'
          const ok = expected === 'deny' ? refused : !refused && outcome.ended !== 'failed'
          if (!ok) {
            problems.push(
              `${key}: matrix says ${expected} for ${classId}, got "${describeOutcome(outcome)}"`
            )
          }
        }
      }
    }
    // Both outcomes must occur, or the classes told nothing apart.
    expect(seen.allow).toBeGreaterThan(0)
    expect(seen.deny).toBeGreaterThan(0)
    reportProblems('entry points whose outcome differs from the matrix', problems)
  }, 300_000)

  it("keeps one requester's rows from another requester", async () => {
    const problems: string[] = []
    const seen = { named: 0, unnamed: 0 }
    for (const { key, case: c, requirement, entry } of covered()) {
      if (!requirement.endUser) continue
      // Rows planted while building the input belong to the first requester.
      const { input, planted: theirs } = await buildInput(ws, c.input)
      const sent = JSON.stringify(input) ?? ''
      const named = theirs.some((id) => sent.includes(id))
      seen[named ? 'named' : 'unnamed'] += 1

      const outcome = await call(entry, input, { label: 'another', session: ws.otherPortalUser })

      if (outcome.ended === 'refused' || outcome.ended === 'failed') {
        // Any signed-in person passes this gate, so neither says anything about the rows.
        problems.push(`${key}: could not be judged, "${describeOutcome(outcome)}"`)
      } else if (named && !turnedAway(c, outcome)) {
        problems.push(`${key}: answered a call that names another requester's rows`)
      }
      // A refusal may quote the id it was asked for; anything else of theirs must not appear.
      const text = JSON.stringify(outcome) ?? ''
      const carried = theirs.filter((id) => text.includes(id) && !sent.includes(id))
      if (carried.length > 0) problems.push(`${key}: the answer carries ${carried.join(', ')}`)
    }
    expect(seen.named).toBeGreaterThan(0)
    expect(seen.unnamed).toBeGreaterThan(0)
    reportProblems('entry points that showed one requester the rows of another', problems)
  }, 300_000)
})
