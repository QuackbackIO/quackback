/**
 * The fleet directory: this fleet's registry rows, held in memory.
 *
 * Runs only when the process has a fleet id (`fleet-id.ts`). A process without
 * one starts no loop and resolves every lookup against the registry as it
 * always has.
 *
 * ## The loop
 *
 * Every {@link REFRESH_MS} the process reads its own fleet's rows and hostnames
 * (`pg_cluster_id = <fleet id>`) in one read-only transaction, so the two agree
 * with each other, builds the maps, and swaps them in with one assignment. A
 * reader sees the old directory or the new one, never a mix.
 *
 * Nothing is pushed. A change made in the registry reaches this process at its
 * next good pull; a pull that fails keeps the last good directory, because an
 * old directory serves correctly for everything that has not changed and an
 * empty one serves nothing. Its age is reported by readiness for alerting.
 *
 * The pull has its own one-connection handle so it can never queue behind, or
 * starve, the request path's fallthrough lookups and activity stamps. It is
 * bounded twice: `statement_timeout` is set with `SET LOCAL` inside the
 * transaction (a pooler in transaction mode drops startup parameters), and a
 * JavaScript deadline releases the in-flight latch if the socket itself hangs.
 *
 * A pull every 30 seconds keeps the control database awake. That is the price
 * of serving without it on the request path.
 *
 * ## What reads it
 *
 * The resolver's host and id lookups and the fleet listing (`resolver.ts`).
 * A host the directory does not hold falls through to the single-host registry
 * lookup, so a workspace created since the last pull is served at once; the
 * fallthrough is skipped while the control database is failing.
 */
import postgres from 'postgres'
import { config } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'
import { fleetBootstrap, fleetId } from './fleet-id'
import {
  activeFromRows,
  interpretRow,
  SELECT_COLUMNS,
  type ActiveWorkspaces,
  type RegistryRow,
  type WorkspaceLookup,
} from './registry'

const log = logger.child({ component: 'fleet-directory' })

/** How often each process pulls its fleet's rows. */
export const REFRESH_MS = 30_000
/** Server-side bound on each statement of a pull. */
const PULL_STATEMENT_TIMEOUT_MS = 10_000
/** Client-side bound on a whole pull, connect included. */
const PULL_DEADLINE_MS = 20_000

interface HostnameRow {
  hostname: string
  workspace_key: string
  requested_kind: string
  redirect_to_hostname?: string | null
}

interface Directory {
  fetchedAt: number
  byHostname: ReadonlyMap<string, WorkspaceLookup>
  byKey: ReadonlyMap<string, WorkspaceLookup>
  active: ActiveWorkspaces
}

let current: Directory | null = null
let inFlight: Promise<void> | null = null
/** The last pull failed. Only meaningful once a directory has loaded. */
let lastPullFailed = false
/** The last pull failed for a reason waiting will not fix (auth, config). */
let controlMisconfigured = false
let timer: ReturnType<typeof setInterval> | null = null
let directorySql: postgres.Sql | null = null

function getDirectorySql(): postgres.Sql {
  if (directorySql) return directorySql
  const url = config.controlDatabaseUrl
  if (!url) {
    throw new Error('QUACKBACK_CONTROL_DATABASE_URL is not set; the fleet directory cannot be read')
  }
  directorySql = postgres(url, {
    max: 1,
    // Above the refresh interval, so the socket survives from one pull to the next.
    idle_timeout: Math.ceil(REFRESH_MS / 1000) + 15,
    connect_timeout: 10,
    onnotice: () => {},
  })
  return directorySql
}

class DirectoryPullTimeout extends Error {
  readonly code = 'DIRECTORY_PULL_TIMEOUT'
  constructor() {
    super(`fleet directory pull did not finish within ${PULL_DEADLINE_MS}ms`)
  }
}

/** Node socket errors and the driver's own connection codes. */
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'CONNECTION_CLOSED',
  'CONNECTION_DESTROYED',
  'CONNECTION_ENDED',
  'CONNECT_TIMEOUT',
  'DIRECTORY_PULL_TIMEOUT',
])

/**
 * SQLSTATE classes that say "try again": connection exceptions (08), resource
 * limits (53, e.g. too many connections) and operator intervention (57: a
 * statement timeout, a shutdown, a server still starting).
 */
const TRANSIENT_SQLSTATE_CLASSES: ReadonlySet<string> = new Set(['08', '53', '57'])

/**
 * Is this a failure the control database recovers from by itself?
 *
 * Anything not recognised is treated as not transient: an error nobody
 * anticipated should fail readiness and be looked at, not be waited out.
 */
export function isTransientControlError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code
  if (typeof code !== 'string') return false
  if (TRANSIENT_CODES.has(code)) return true
  return /^[0-9A-Z]{5}$/.test(code) && TRANSIENT_SQLSTATE_CLASSES.has(code.slice(0, 2))
}

async function pull(sql: postgres.Sql, fleet: string): Promise<Directory> {
  const fetchedAt = Date.now()
  const { workspaces, hostnames } = await sql.begin(
    'isolation level repeatable read read only',
    async (tx) => {
      await tx.unsafe(`SET LOCAL statement_timeout = ${PULL_STATEMENT_TIMEOUT_MS}`)
      const workspaces = (await tx.unsafe(
        `SELECT ${SELECT_COLUMNS}, a.last_active_at
           FROM cp_workspace_registry r
           LEFT JOIN cp_workspace_activity a ON a.workspace_key = r.workspace_key
          WHERE r.pg_cluster_id = $1
          ORDER BY r.workspace_key`,
        [fleet]
      )) as unknown as RegistryRow[]
      const hostnames = (await tx.unsafe(
        `SELECT h.hostname, h.workspace_key, h.kind::text AS requested_kind,
                h.redirect_to_hostname
           FROM cp_workspace_hostnames h JOIN cp_workspace_registry r
             ON r.workspace_key = h.workspace_key
          WHERE r.pg_cluster_id = $1`,
        [fleet]
      )) as unknown as HostnameRow[]
      return { workspaces, hostnames }
    }
  )
  return buildDirectory(workspaces, hostnames, fetchedAt)
}

/**
 * Rows to maps. Each record is validated once per pull; its hostnames share
 * that verdict, except a redirect-only hostname, which is a different answer
 * for the same record.
 */
function buildDirectory(
  rows: readonly RegistryRow[],
  hostRows: readonly HostnameRow[],
  fetchedAt: number
): Directory {
  const rowsByKey = new Map<string, RegistryRow>()
  const byKey = new Map<string, WorkspaceLookup>()
  for (const row of rows) {
    rowsByKey.set(row.workspace_key, row)
    byKey.set(row.workspace_key, interpretRow(row, row.primary_hostname))
  }
  const byHostname = new Map<string, WorkspaceLookup>()
  for (const h of hostRows) {
    const row = rowsByKey.get(h.workspace_key)
    const base = byKey.get(h.workspace_key)
    if (!row || !base) continue
    if (h.requested_kind === 'platform_redirect') {
      byHostname.set(
        h.hostname,
        interpretRow(
          {
            ...row,
            requested_kind: h.requested_kind,
            redirect_to_hostname: h.redirect_to_hostname,
          },
          h.hostname
        )
      )
    } else {
      byHostname.set(h.hostname, base.kind === 'ok' ? base : { ...base, hostname: h.hostname })
    }
  }
  const active = activeFromRows(rows, (row) => byKey.get(row.workspace_key) as WorkspaceLookup)
  return { fetchedAt, byHostname, byKey, active }
}

function withDeadline<T>(promise: Promise<T>): Promise<T> {
  let deadline: ReturnType<typeof setTimeout> | undefined
  // A late rejection after the deadline won must not surface as unhandled.
  promise.catch(() => {})
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(new DirectoryPullTimeout()), PULL_DEADLINE_MS)
    }),
  ]).finally(() => clearTimeout(deadline))
}

/**
 * Pull once and swap. Never throws. A call made while a pull is running joins
 * it rather than starting a second one.
 */
export function refreshDirectory(): Promise<void> {
  const fleet = fleetId()
  if (fleet === null) return Promise.resolve()
  inFlight ??= runPull(fleet).finally(() => {
    inFlight = null
  })
  return inFlight
}

async function runPull(fleet: string): Promise<void> {
  const firstLoad = current === null
  try {
    const next = await withDeadline(pull(getDirectorySql(), fleet))
    current = next
    if (firstLoad || lastPullFailed) {
      log.info({ workspaces: next.byKey.size }, 'fleet directory loaded')
    }
    lastPullFailed = false
    controlMisconfigured = false
  } catch (err) {
    lastPullFailed = true
    controlMisconfigured = !isTransientControlError(err)
    const ageMs = directoryAgeMs()
    if (controlMisconfigured) {
      log.error({ err, ageMs }, 'fleet directory pull failed and will not recover by retrying')
    } else {
      log.warn({ err, ageMs }, 'fleet directory pull failed; keeping the last directory')
    }
  }
}

/**
 * Start the loop: one pull now, then one every {@link REFRESH_MS}. A no-op
 * without a fleet id, and idempotent.
 */
export function startDirectory(): void {
  if (fleetId() === null || timer !== null) return
  void refreshDirectory()
  timer = setInterval(() => void refreshDirectory(), REFRESH_MS)
  timer.unref?.()
}

function directoryAgeMs(): number | null {
  return current === null ? null : Date.now() - current.fetchedAt
}

/** The directory's answer for a normalised hostname, or undefined when it holds none. */
export function directoryHost(hostname: string): WorkspaceLookup | undefined {
  return current?.byHostname.get(hostname)
}

/** The directory's answer for a workspace key, or undefined when it holds none. */
export function directoryWorkspace(workspaceKey: string): WorkspaceLookup | undefined {
  return current?.byKey.get(workspaceKey)
}

/** This fleet's active workspaces, or null before the first pull has loaded. */
export function directoryActive(): ActiveWorkspaces | null {
  return current?.active ?? null
}

/**
 * A directory is loaded and the last pull failed: the control database is not
 * answering, so a lookup the directory cannot answer should not try it either.
 */
export function directoryControlDown(): boolean {
  return current !== null && lastPullFailed
}

export interface DirectoryStatus {
  loaded: boolean
  ready: boolean
  /** Milliseconds since the directory in use was read; null before the first. */
  ageMs: number | null
  workspaces: number
  problem: 'not_loaded' | 'empty' | 'control_misconfigured' | null
}

/**
 * For readiness. Ready means a directory is loaded, it holds at least one
 * workspace (or the fleet is bootstrapping), and the last failure, if any, was
 * one that recovers by itself. Age is reported, never gated on.
 */
export function directoryStatus(): DirectoryStatus {
  const ageMs = directoryAgeMs()
  if (current === null) {
    return { loaded: false, ready: false, ageMs, workspaces: 0, problem: 'not_loaded' }
  }
  const workspaces = current.byKey.size
  const problem: DirectoryStatus['problem'] = controlMisconfigured
    ? 'control_misconfigured'
    : workspaces === 0 && !fleetBootstrap()
      ? 'empty'
      : null
  return { loaded: true, ready: problem === null, ageMs, workspaces, problem }
}

/** Stop the loop and close the directory's connection. */
export async function stopDirectory(): Promise<void> {
  if (timer !== null) clearInterval(timer)
  timer = null
  const sql = directorySql
  directorySql = null
  if (sql) await sql.end({ timeout: 5 }).catch(() => {})
}

/** Test seam: swap the directory's connection. */
export function __setDirectorySqlForTests(sql: postgres.Sql | null): void {
  directorySql = sql
}

/** Test seam: forget everything, as a fresh process would. */
export function __resetDirectoryForTests(): void {
  if (timer !== null) clearInterval(timer)
  timer = null
  current = null
  inFlight = null
  lastPullFailed = false
  controlMisconfigured = false
  directorySql = null
}
