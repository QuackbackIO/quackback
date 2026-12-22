/**
 * The machinery the runtime access suites share: the slice inventory read
 * three ways, the stand-ins that expose real handlers to a test, and the rules
 * for reading how a call ended.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { scanEntryPoints, type EntryPoint } from '../../scan'
import { resolveSurfaces, type ResolvedSurface } from '../../resolve'
import { evaluate, type Outcome as MatrixOutcome } from '../../matrix'
import type { PrincipalClass } from '../../principals'
import type { PermissionKey } from '@/lib/shared/permissions'
import type { Caller, Workspace } from './world'

export const SRC_ROOT = join(__dirname, '../../../../../..') // apps/web/src

/** Source files of a slice, relative to apps/web/src. A directory covers every route in it. */
export interface Slice {
  serverFunctionFiles: readonly string[]
  routeDirectories: readonly string[]
}

/** A REST call: path parameters, query and JSON body. */
export interface RouteCall {
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
}

type Input = (w: Workspace) => Promise<unknown> | unknown

/**
 * One valid call of an entry point. It holds only what cannot be read from
 * the code. Who may make the call comes from the scanned gate.
 */
export interface SliceCase {
  /**
   * A call the allowed caller can make in `w`, built from rows of `w`. For a
   * server function this is its `data`; for a route it is a {@link RouteCall}.
   */
  input: Input
  /**
   * One input per permission, for an entry point whose required permission
   * depends on the input. Its keys must be the permissions the gate lists.
   */
  variants?: Partial<Record<PermissionKey, Input>>
  /**
   * How the allowed caller's call ends. `succeeds` (the default) means it
   * returns. `passes-gate` is for a call that needs a connected third party to
   * complete: it must get past the gate and may then be rejected for that.
   */
  allowed?: 'succeeds' | 'passes-gate'
  /**
   * The allowed caller's answer carries a row its input planted: a list holds
   * the new ticket, a read returns it. Set it wherever that is true, because an
   * answer that could be empty proves nothing by carrying nothing foreign.
   */
  answersWithRows?: boolean
  /**
   * For an entry point that answers, instead of rejecting, when the rows its
   * input names are not there for the caller: whether `answer` says that none
   * was found or changed. The allowed caller's answer must not say so.
   */
  whenRowsAreUnknown?: (answer: unknown) => boolean
  /**
   * The entry point answers the same whether or not its input matched a row.
   * Nothing can be read from such an answer, so the only judge of a call that
   * names another workspace's rows is that those rows are unchanged after it.
   */
  answerTellsNothing?: boolean
}

export type SliceCases = Record<string, SliceCase>

export const caseKey = (file: string, surface: string): string => `${file}::${surface}`

/** Route files under a slice directory. Co-located helpers start with `-`. */
function routeFiles(dir: string): string[] {
  return readdirSync(join(SRC_ROOT, dir), { withFileTypes: true })
    .filter((e) => e.isFile() && /\.tsx?$/.test(e.name) && !e.name.startsWith('-'))
    .map((e) => `${dir}${e.name}`)
    .sort()
}

/** Every source file of the slice, relative to apps/web/src. */
export function sliceFiles(slice: Slice): string[] {
  return [...slice.serverFunctionFiles, ...slice.routeDirectories.flatMap(routeFiles)]
}

/** The slice's entry points as the static scan reads them from source. */
export function scannedEntryPoints(slice: Slice): EntryPoint[] {
  return sliceFiles(slice).flatMap((file) =>
    scanEntryPoints(file, readFileSync(join(SRC_ROOT, file), 'utf8'))
  )
}

/** What the scanned gates say an entry point requires. */
export interface Requirement {
  /** Every resolved gate of the entry point, for evaluating a principal class. */
  surfaces: ResolvedSurface[]
  /** Permissions the caller must hold, each one on its own enough to refuse without it. */
  permissions: PermissionKey[]
  /** Permissions of which the input decides the one required. */
  dynamicPermissions: PermissionKey[]
  /** Any signed-in person may call it; what they may see is decided per row. */
  endUser: boolean
}

function requirementOf(key: string, surfaces: ResolvedSurface[]): Requirement {
  const permissions = new Set<PermissionKey>()
  const dynamicPermissions = new Set<PermissionKey>()
  let endUser = false
  for (const { authz } of surfaces) {
    if (authz.type === 'permission') {
      permissions.add(authz.permission)
      authz.also?.forEach((permission) => permissions.add(permission))
    } else if (authz.type === 'scoped_read' && authz.permissions.length === 1) {
      permissions.add(authz.permissions[0]!)
      authz.also?.forEach((permission) => permissions.add(permission))
    } else if (authz.type === 'dynamic_permission') {
      authz.also?.forEach((permission) => permissions.add(permission))
      authz.permissions.forEach((p) => dynamicPermissions.add(p))
    } else if (authz.type === 'role_gate') {
      if (authz.permission) permissions.add(authz.permission)
    } else if (authz.type === 'end_user') endUser = true
    else {
      // A gate kind no slice has needed yet. Teach the suites what refusal
      // means for it before adding such an entry point to a slice.
      throw new Error(`${key}: the runtime access suites do not cover '${authz.type}' gates`)
    }
  }
  return {
    surfaces,
    permissions: [...permissions],
    dynamicPermissions: [...dynamicPermissions],
    endUser,
  }
}

/** What the scanned gates say each entry point of the slice requires, by case key. */
export function scannedRequirements(slice: Slice): {
  byKey: Map<string, Requirement>
  errors: string[]
} {
  const files = new Set(sliceFiles(slice))
  const { surfaces, errors } = resolveSurfaces(SRC_ROOT)
  const grouped = new Map<string, ResolvedSurface[]>()
  for (const s of surfaces) {
    if (!files.has(s.file)) continue
    const key = caseKey(s.file, s.surface)
    grouped.set(key, [...(grouped.get(key) ?? []), s])
  }
  const byKey = new Map<string, Requirement>()
  for (const [key, group] of grouped) byKey.set(key, requirementOf(key, group))
  return { byKey, errors: errors.filter((e) => [...files].some((f) => e.includes(f))) }
}

/**
 * Whether the matrix says `cls` passes every gate of an entry point: `n/a`
 * when the class cannot present its credentials to that kind of entry point.
 */
export function matrixOutcome(cls: PrincipalClass, requirement: Requirement): MatrixOutcome {
  const outcomes = requirement.surfaces.map((surface) => evaluate(cls, surface))
  if (outcomes.includes('n/a')) return 'n/a'
  return outcomes.includes('deny') ? 'deny' : 'allow'
}

// ---------------------------------------------------------------------------
// Stand-ins that hand a test the real handlers
// ---------------------------------------------------------------------------

const SERVER_FN = Symbol.for('quackback.test.serverFn')

type Validator = { parse?: (data: unknown) => unknown } | ((data: unknown) => unknown) | undefined

function validated(validator: Validator, data: unknown): unknown {
  if (!validator) return data
  if (typeof validator === 'function') return validator(data)
  return typeof validator.parse === 'function' ? validator.parse(data) : data
}

/**
 * `@tanstack/react-start` for a test: a server function is its validator
 * followed by its handler, called directly.
 */
export function serverFnStandIn(): Record<string, unknown> {
  return {
    createServerFn: () => {
      let validator: Validator
      const chain: Record<string, unknown> = {}
      const setValidator = (v: Validator) => {
        validator = v
        return chain
      }
      chain.validator = setValidator
      chain.inputValidator = setValidator
      chain.middleware = () => chain
      chain.handler = (handler: (args: { data: unknown }) => Promise<unknown>) =>
        Object.assign(
          async (args?: { data?: unknown }) => handler({ data: validated(validator, args?.data) }),
          { [SERVER_FN]: true }
        )
      return chain
    },
    createServerOnlyFn: (fn: unknown) => fn,
  }
}

/** `@tanstack/react-router` for a test: a file route is its options. */
export function fileRouteStandIn(): Record<string, unknown> {
  return { createFileRoute: () => (options: unknown) => ({ options }) }
}

export type ServerFnCall = (data: unknown) => Promise<unknown>
export type RouteCallFn = (call: RouteCall, apiKey: string | null) => Promise<Response>

export type RuntimeEntry =
  { kind: 'server-fn'; call: ServerFnCall } | { kind: 'route'; call: RouteCallFn }

type RouteHandler = (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>

/** `routes/api/v1/tickets/$ticketId.status.ts` to `/api/v1/tickets/<id>/status`. */
function routeUrl(file: string, call: RouteCall): string {
  const path = file
    .replace(/^routes/, '')
    .replace(/\.tsx?$/, '')
    .split(/[/.]/)
    .filter((segment) => segment !== 'index')
    .map((segment) => {
      if (!segment.startsWith('$')) return segment
      const value = call.params?.[segment.slice(1)]
      if (value === undefined) throw new Error(`${file}: no value for path parameter ${segment}`)
      return encodeURIComponent(value)
    })
    .join('/')
  const query = new URLSearchParams(call.query ?? {}).toString()
  return `http://acme.example${path}${query ? `?${query}` : ''}`
}

/**
 * Import every module of the slice and collect what it really exports: each
 * server function, and each HTTP method handler of each route.
 */
export async function loadRuntimeEntries(slice: Slice): Promise<Map<string, RuntimeEntry>> {
  const entries = new Map<string, RuntimeEntry>()
  for (const file of slice.serverFunctionFiles) {
    const mod = (await import(/* @vite-ignore */ join(SRC_ROOT, file))) as Record<string, unknown>
    for (const [name, value] of Object.entries(mod)) {
      if (typeof value !== 'function' || !(SERVER_FN in value)) continue
      const call = value as unknown as (args: { data: unknown }) => Promise<unknown>
      entries.set(caseKey(file, name), { kind: 'server-fn', call: (data) => call({ data }) })
    }
  }
  for (const file of slice.routeDirectories.flatMap(routeFiles)) {
    const mod = (await import(/* @vite-ignore */ join(SRC_ROOT, file))) as {
      Route?: { options?: { server?: { handlers?: Record<string, RouteHandler> } } }
    }
    const handlers = mod.Route?.options?.server?.handlers ?? {}
    for (const [method, handler] of Object.entries(handlers)) {
      entries.set(caseKey(file, method), {
        kind: 'route',
        call: (call, apiKey) => {
          const headers = new Headers({ 'content-type': 'application/json' })
          if (apiKey) headers.set('authorization', `Bearer ${apiKey}`)
          const request = new Request(routeUrl(file, call), {
            method,
            headers,
            body: call.body === undefined ? undefined : JSON.stringify(call.body),
          })
          return handler({ request, params: call.params ?? {} })
        },
      })
    }
  }
  return entries
}

// ---------------------------------------------------------------------------
// Reading how a call ended
// ---------------------------------------------------------------------------

/** How a call ended, in a form both a server function and a route can report. */
export type Outcome =
  | { ended: 'returned'; value: unknown }
  /** Refused at the gate: no session, no key, or a missing permission or scope. */
  | { ended: 'refused'; message: string }
  /** Past the gate, then refused by the domain with a client error (4xx). */
  | { ended: 'rejected'; status: number; message: string }
  /** Anything else: a crash, a 5xx, or an error that carries no status. */
  | { ended: 'failed'; message: string }

const GATE_REFUSAL = /^(Authentication required|Access denied)/

/** Call a server function and classify how it ended. */
export async function outcomeOfServerFn(call: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { ended: 'returned', value: await call() }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (GATE_REFUSAL.test(message)) return { ended: 'refused', message }
    const status = (error as { statusCode?: unknown }).statusCode
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return { ended: 'rejected', status, message }
    }
    // A schema refusing the input is the handler's 400.
    if ((error as { name?: string }).name === 'ZodError') {
      return { ended: 'rejected', status: 400, message }
    }
    return { ended: 'failed', message }
  }
}

/** Call a route and classify how it ended. 401 and 403 from the key gate are refusals. */
export async function outcomeOfRoute(call: () => Promise<Response>): Promise<Outcome> {
  let response: Response
  try {
    response = await call()
  } catch (error) {
    return { ended: 'failed', message: error instanceof Error ? error.message : String(error) }
  }
  const text = await response.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    // Not JSON: keep the text.
  }
  if (response.status < 400) return { ended: 'returned', value: body }
  const message =
    (body as { error?: { message?: string } } | null)?.error?.message ?? `HTTP ${response.status}`
  if (response.status === 401) return { ended: 'refused', message }
  // Every key call counts against one address's per-minute allowance. Running
  // out says nothing about the caller, so it must not pass for a rejection.
  if (response.status === 429) return { ended: 'failed', message: `rate limited: ${message}` }
  if (response.status === 403 && /^(Requires the '|This API key is missing the ')/.test(message)) {
    return { ended: 'refused', message }
  }
  if (response.status < 500) return { ended: 'rejected', status: response.status, message }
  return { ended: 'failed', message: `HTTP ${response.status}: ${message}` }
}

export const describeOutcome = (o: Outcome): string =>
  o.ended === 'returned' ? 'returned' : `${o.ended}: ${'message' in o ? o.message : ''}`

/**
 * Fail with the problems found. On CI the output is public, so it says only
 * how many entry points failed; a local run prints each one.
 */
export function reportProblems(what: string, problems: string[]): void {
  if (problems.length === 0) return
  const detail = process.env.CI
    ? 'Run this file locally for the list.'
    : `\n${problems.map((p) => `  - ${p}`).join('\n')}`
  throw new Error(`${what}: ${problems.length} problem(s). ${detail}`)
}

/** A case joined with what the scan and the imported modules say about its entry point. */
export interface CoveredCase {
  key: string
  case: SliceCase
  requirement: Requirement
  entry: RuntimeEntry
}

/** The cases all three inventories agree on. The inventory check reports the rest. */
export function coveredCases(
  cases: SliceCases,
  requirements: Map<string, Requirement>,
  runtime: Map<string, RuntimeEntry>
): CoveredCase[] {
  return Object.entries(cases).flatMap(([key, c]) => {
    const requirement = requirements.get(key)
    const entry = runtime.get(key)
    return requirement && entry ? [{ key, case: c, requirement, entry }] : []
  })
}

/** Who makes the allowed call in `w`: the requester on an end-user entry point, else the owner. */
export const allowedCallerIn = (w: Workspace, requirement: Requirement): Caller =>
  requirement.endUser ? w.portalUser : w.owner

/** An input, and the ids of the rows that building it planted. */
export interface BuiltInput {
  input: unknown
  planted: string[]
}

/** Build an input in `w`, noting which rows it planted. */
export async function buildInput(w: Workspace, input: SliceCase['input']): Promise<BuiltInput> {
  const already = new Set(w.plantedIds)
  const built = await input(w)
  return { input: built, planted: [...w.plantedIds].filter((id) => !already.has(id)) }
}

/**
 * Why the allowed caller's call did not end the way the case says it should,
 * or null when it did. Returning is not enough where the answer could be the
 * same for a caller who reached nothing: it must not be the case's "nothing
 * found" answer, and must carry a planted row where the case says it does.
 */
export function notAdmitted(c: SliceCase, outcome: Outcome, built: BuiltInput): string | null {
  if (outcome.ended === 'rejected' && c.allowed === 'passes-gate') return null
  if (outcome.ended !== 'returned') return `got "${describeOutcome(outcome)}"`
  if (c.whenRowsAreUnknown?.(outcome.value) === true) return 'answered as if its rows were unknown'
  if (c.answersWithRows) {
    const text = JSON.stringify(outcome.value) ?? ''
    if (!built.planted.some((id) => text.includes(id))) return 'answered without its planted rows'
  }
  return null
}

/**
 * Whether a call that names rows the caller may not reach was turned away:
 * rejected, or answered in the case's own "nothing found" form.
 */
export const turnedAway = (c: SliceCase, outcome: Outcome): boolean =>
  outcome.ended === 'rejected' ||
  (outcome.ended === 'returned' &&
    (c.answerTellsNothing === true || c.whenRowsAreUnknown?.(outcome.value) === true))
