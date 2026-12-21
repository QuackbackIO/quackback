/**
 * Process role — controls whether this instance consumes background queues.
 *
 * QUACKBACK_ROLE=web     Serve HTTP only. Queue modules stay producer-only:
 *                        they can enqueue, but nothing claims a job.
 * QUACKBACK_ROLE=worker  Run the job worker — one poll loop per workspace.
 *                        Still serves HTTP (health probes work unchanged);
 *                        don't route user traffic to it.
 * QUACKBACK_ROLE=all     Both — the default. Unset means `all`, which is the
 *                        self-host single-container path.
 * QUACKBACK_ROLE=migrator Reconcile workspace schemas toward the control plane's
 *                        recorded intent, then exit (SAAS-HOSTING-STACK.md
 *                        §10.3). Serves no traffic and runs no queues: it holds
 *                        a DIRECT session-mode connection per workspace it is
 *                        working, which is the one thing that must never share
 *                        a process with the serving tier, because holding a
 *                        connection open is exactly what stops a workspace database
 *                        suspending.
 * QUACKBACK_ROLE=prober  Run uptime checks (the prober) and nothing else: no
 *                        job loops and no sweepers, so a prober placed far
 *                        from the databases never runs their jobs. Still
 *                        serves HTTP for health probes.
 *
 * Whether a process runs the prober is `shouldRunProber`: `prober` and `all`
 * run it, `worker` runs it only with `QUACKBACK_PROBER=on`, and
 * `QUACKBACK_PROBER=off` stops it everywhere.
 *
 * Read directly from process.env (not the zod config) so the check works in
 * any context without a full config load, mirroring `helpCenterDev`.
 *
 * An unrecognised value fails CLOSED — see `UNRECOGNISED_ROLE_FALLBACK`.
 */
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'process-role' })

export const PROCESS_ROLES = ['web', 'worker', 'all', 'migrator', 'prober'] as const
export type ProcessRole = (typeof PROCESS_ROLES)[number]

/**
 * The role an unrecognised value falls back to.
 *
 * **Not `all`.** The old code warned and returned `all`, which is fail-OPEN
 * into the exact topology the design forbids: measured, `QUACKBACK_ROLE=banana`
 * — and `MIGRATOR`, and `Migrator` — booted the job worker and the
 * sweepers together. A typo in a deployment manifest is not a licence to run
 * every background subsystem against every workspace.
 *
 * `web` is the closed direction: it serves HTTP and starts nothing. A fleet
 * that briefly runs no background work is degraded and obvious; a fleet where
 * one mistyped replica runs every worker is neither.
 *
 * The startup path calls {@link assertProcessRoleConfigured} and refuses to
 * boot, so in practice this fallback is the second line, not the first.
 */
const UNRECOGNISED_ROLE_FALLBACK: ProcessRole = 'web'

let warnedInvalid = false

/**
 * Parse `QUACKBACK_ROLE`.
 *
 * The allowlist is over the **environment string**, not over the `ProcessRole`
 * union. Checking the union is what let a case typo through: `MIGRATOR` failed
 * every `raw === '...'` comparison, fell to the default, and the default was
 * `all`. Whitespace is trimmed because a trailing space is an artefact of YAML
 * and shell quoting rather than an intent; case is not folded, because two
 * accepted spellings for one role is how configuration drifts.
 */
function parseRole(raw: string | undefined): { role: ProcessRole; recognised: boolean } {
  if (raw === undefined || raw.trim() === '') return { role: 'all', recognised: true }
  const value = raw.trim()
  if ((PROCESS_ROLES as readonly string[]).includes(value)) {
    return { role: value as ProcessRole, recognised: true }
  }
  return { role: UNRECOGNISED_ROLE_FALLBACK, recognised: false }
}

export function getProcessRole(): ProcessRole {
  const { role, recognised } = parseRole(process.env.QUACKBACK_ROLE)
  if (!recognised && !warnedInvalid) {
    warnedInvalid = true
    log.error(
      { role: process.env.QUACKBACK_ROLE, fallback: role },
      `unrecognised QUACKBACK_ROLE (expected one of ${PROCESS_ROLES.join(' | ')}); ` +
        `falling back to '${role}', which starts NO background work. Fix the value: this ` +
        'process is not doing the job its deployment thinks it is.'
    )
  }
  return role
}

/** Test seam — the warn-once latch would otherwise hide the second case. */
export function __resetRoleWarningForTests(): void {
  warnedInvalid = false
}

export class InvalidProcessRole extends Error {
  constructor(raw: string) {
    super(
      `QUACKBACK_ROLE='${raw}' is not one of ${PROCESS_ROLES.join(' | ')}. Refusing to start: ` +
        'the previous behaviour was to fall back to `all`, which boots the job worker and the ' +
        'sweepers — so a typo silently produced the one topology pooled tenancy forbids.'
    )
    this.name = 'InvalidProcessRole'
  }
}

/**
 * Refuse to boot on an unrecognised role.
 *
 * The fallback above keeps a running process safe; this keeps a mistyped one
 * from running at all, which is the outcome an operator can actually see.
 */
export function assertProcessRoleConfigured(env: NodeJS.ProcessEnv = process.env): void {
  const raw = env.QUACKBACK_ROLE
  if (!parseRole(raw).recognised) throw new InvalidProcessRole(String(raw))
  if (env.QUACKBACK_PROBER_API_URL?.trim()) {
    if (parseRole(raw).role !== 'prober') {
      throw new Error(
        'QUACKBACK_PROBER_API_URL is set, which makes this process a prober in another place; ' +
          'set QUACKBACK_ROLE=prober with it, or unset it.'
      )
    }
    if (!env.QUACKBACK_PROBER_KEY?.trim()) {
      throw new Error('QUACKBACK_PROBER_API_URL is set without QUACKBACK_PROBER_KEY.')
    }
  }
}

/**
 * Whether this process is a prober in another place: `QUACKBACK_ROLE=prober`
 * with `QUACKBACK_PROBER_API_URL`. It reaches the app only through that URL
 * (`domains/status/prober/prober-http-backend.ts`), never a database, so
 * startup does nothing else.
 */
export function isRemoteProber(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseRole(env.QUACKBACK_ROLE).role === 'prober' && !!env.QUACKBACK_PROBER_API_URL?.trim()
}

/**
 * Whether this process should claim jobs and run the periodic sweepers wired in
 * startup.ts.
 *
 * An allowlist rather than `!== 'web'`, and that is load-bearing: the old form
 * would have said *true* for every role added after it, so `migrator` would have
 * silently booted the job worker's fifteen queues and six sweepers alongside a
 * fleet migration. A negative test over an open set answers for values it has
 * never heard of.
 */
export function shouldRunWorkers(): boolean {
  const role = getProcessRole()
  return role === 'worker' || role === 'all'
}

/** Whether this process is the fleet migrator. Serves nothing, queues nothing. */
export function isMigratorRole(): boolean {
  return getProcessRole() === 'migrator'
}

/**
 * `QUACKBACK_PROBER`: `auto` (unset), `on` or `off`.
 *
 * - `auto`: the `prober` and `all` roles run the prober; nothing else does.
 * - `on`: a `worker` runs it as well, so a deployment with one worker replica
 *   and web replicas can check monitors without a separate prober process.
 * - `off`: no process runs it, whatever its role.
 *
 * `web` and `migrator` never run it. An unrecognised value is logged and read
 * as `auto`, so a typo neither stops monitoring on a single-container install
 * nor starts a second prober inside a worker.
 */
export type ProberSetting = 'auto' | 'on' | 'off'

const PROBER_SETTINGS: readonly ProberSetting[] = ['auto', 'on', 'off']

let warnedInvalidProber = false

export function getProberSetting(env: NodeJS.ProcessEnv = process.env): ProberSetting {
  const raw = env.QUACKBACK_PROBER?.trim()
  if (!raw) return 'auto'
  if ((PROBER_SETTINGS as readonly string[]).includes(raw)) return raw as ProberSetting
  if (!warnedInvalidProber) {
    warnedInvalidProber = true
    log.error(
      { value: env.QUACKBACK_PROBER },
      `unrecognised QUACKBACK_PROBER (expected one of ${PROBER_SETTINGS.join(' | ')}); reading it as 'auto'`
    )
  }
  return 'auto'
}

/** Whether this process runs the prober (uptime checks). An allowlist, like `shouldRunWorkers`. */
export function shouldRunProber(env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = getProberSetting(env)
  if (setting === 'off') return false
  const role = getProcessRole()
  if (role === 'prober' || role === 'all') return true
  return role === 'worker' && setting === 'on'
}

/**
 * Whether this process watches for checked monitors that no process checks
 * (`domains/status/prober/prober-coverage.ts`): a `worker` on `auto` in a
 * single-database deployment. That is the web + worker split, where nothing
 * runs checks unless a `prober` replica does or the worker opts in. The worker
 * does not take the checks over itself: it would compete for the lease with a
 * `prober` replica placed for its outbound address. `all` and `on` check in
 * this process, `off` is a choice, and a pooled fleet runs its probers as a
 * service of their own.
 */
export function shouldWatchProberCoverage(
  pooled: boolean,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (pooled) return false
  return getProcessRole() === 'worker' && getProberSetting(env) === 'auto'
}

/** Test seam for the QUACKBACK_PROBER warn-once latch. */
export function __resetProberWarningForTests(): void {
  warnedInvalidProber = false
}
