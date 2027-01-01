/**
 * Running claimed work — the half of the queue that executes outside a
 * transaction.
 *
 * Everything in this module assumes an open workspace scope: `db` resolves to the
 * workspace's pool, and `job_queue` is that workspace's own table. `loops.ts` owns
 * opening the scope and the timers; this file owns what happens inside one.
 *
 * The load-bearing property is that **no transaction is open while a handler
 * runs**. The claim commits, the handler runs for as long as it takes, and the
 * lease is extended by heartbeat. That is what lets a job outlive a transaction
 * — `help-center-translate` needs 120 seconds today, and an export build or an
 * AI call can need far more.
 *
 * Configuration is read from `process.env` directly rather than through the zod
 * config, matching `process-role.ts`: these knobs must work in any context,
 * including a worker process that has not loaded the full application config.
 */
import { errorMessageForLog } from '@quackback/logger/errors'
import { logger } from '@/lib/server/logger'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { runWithAuditAttribution, SYSTEM_ATTRIBUTION } from '@/lib/server/audit/attribution'
import { config } from '@/lib/server/config'
import { withPausedCustomDomainOrigin } from '@/lib/server/domains/plan-limits/plan-limits.custom-domain'
import {
  claimById,
  claimJobs,
  completeJob,
  failJob,
  heartbeatJob,
  peekRunnableJob,
  pruneTerminalJobs,
  reapExpiredLeases,
  rescheduleJob,
  type ClaimedJob,
  type QueueClaimSpec,
  type ReapResult,
} from './job-queue'
import {
  concurrencyFor,
  fleetConcurrencyFor,
  findJobDefinition,
  isScheduled,
  isTerminalJobError,
  jobDefinitions,
  leaseMsFor,
  maxAttemptsFor,
  retentionOverrides,
  retryBackoffMs,
  WaitingRetryError,
  RetryAfterError,
  RescheduleJobError,
  runnableJobDefinitions,
  runnableQueues,
  type DynamicSchedule,
  type JobDefinition,
  type JobHandler,
} from './definitions'
import { enqueueJob } from './job-queue'
import {
  latestSlotAtOrBefore,
  nextSlotAfter,
  parseCron,
  slotKey,
  slotSpreadMs,
  stableFraction,
  type ParsedCron,
} from './cron'

const log = logger.child({ component: 'job-runner' })

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) {
    log.warn({ [name]: raw, fallback }, 'invalid job-loop setting, using the default')
    return fallback
  }
  return n
}

export interface RunnerConfig {
  /** Poll fallback interval. The correctness floor when a NOTIFY is lost. */
  pollIntervalMs: number
  /** Ceiling on rows claimed from ONE queue in a single pass. */
  batchSize: number
  /** How often expired leases are reclaimed. */
  reapIntervalMs: number
  /**
   * How often terminal rows past retention are pruned. Deliberately much slower
   * than `reapIntervalMs`: a lost lease has to be noticed quickly, an aged row
   * does not, and the prune is a table scan on every workspace in a pooled
   * fleet. Slack payload privacy does not ride on this clock — `completeJob`
   * scrubs a `slack-hook` payload the moment the job succeeds.
   */
  pruneIntervalMs: number
  /** How long terminal rows are kept. Must exceed any live cron slot key. */
  retentionMs: number
  /**
   * Ceiling on jobs running at once in one workspace's loop.
   *
   * Defaults to the sum of every definition's `concurrency`, which is exactly
   * what the reference allowed (one BullMQ `Worker` per queue, each at its own
   * concurrency), so the default binds nothing and single-workspace behaviour does
   * not move. It exists because a pooled process runs one loop per workspace, and
   * a fleet operator sizing connections cares about the product, not the term.
   */
  maxConcurrency: number
}

/** Sum of every registered queue's concurrency — the reference's own ceiling. */
export function totalDeclaredConcurrency(): number {
  return jobDefinitions().reduce((n, def) => n + concurrencyFor(def), 0)
}

export function runnerConfig(): RunnerConfig {
  return {
    pollIntervalMs: envInt('JOB_POLL_INTERVAL_MS', 1_000, 50, 600_000),
    batchSize: envInt('JOB_BATCH_SIZE', 5, 1, 100),
    reapIntervalMs: envInt('JOB_REAP_INTERVAL_MS', 15_000, 500, 3_600_000),
    pruneIntervalMs: envInt('JOB_PRUNE_INTERVAL_MS', 3_600_000, 1_000, 86_400_000),
    retentionMs: envInt('JOB_RETENTION_MS', 7 * 24 * 60 * 60 * 1000, 60_000, 365 * 86_400_000),
    maxConcurrency: envInt('JOB_MAX_CONCURRENCY', totalDeclaredConcurrency(), 1, 512),
  }
}

/** All queue names the job worker will claim for. */
export function activeQueueNames(): string[] {
  return jobDefinitions().map((d) => d.name)
}

/**
 * Handler modules, imported once and memoised.
 *
 * The reason this exists is a hazard measured on the BullMQ side of the house: a
 * `Worker` constructed inside a request's workspace scope inherits that scope for
 * every job it ever processes, because the scope is AsyncLocalStorage and the
 * constructor captured it. It was not a theoretical shape — the queue modules
 * that armed lazily on first enqueue armed inside whatever request reached them
 * first. No such module is left, but the *import* hazard below outlives them.
 *
 * This queue does not have that shape — `loops.ts` opens a fresh
 * `withWorkspaceScopeById(...)` around every pass, so a handler always runs inside
 * the scope of the job it is running, never one captured earlier. But the
 * *import* is a second, quieter version of the same risk: `def.handler()` is a
 * dynamic import, and a module executing top-level work would run it inside
 * whichever workspace's scope happened to trigger the first import.
 *
 * `primeJobHandlers()` closes that by importing every module once, at tier
 * start, **before any workspace scope is open**. The memo is then a pure function
 * lookup. A miss still resolves rather than failing — a direct `runJob` in a
 * test must work — but it says so, because a miss in a running tier means a
 * module is being imported under a workspace scope.
 */
const handlerMemo = new Map<string, JobHandler>()

export async function primeJobHandlers(): Promise<void> {
  if (getCurrentWorkspace()) {
    // Priming is the thing that must happen OUTSIDE a scope. If a caller has one
    // open, priming here would defeat its own purpose silently.
    log.error(
      'primeJobHandlers() was called inside a workspace scope — handler modules would ' +
        'be imported under that workspace. Prime before opening any scope.'
    )
    return
  }
  for (const def of jobDefinitions()) {
    if (handlerMemo.has(def.name)) continue
    try {
      handlerMemo.set(def.name, await def.handler())
    } catch (err) {
      log.error({ err, queue: def.name }, 'could not load job handler')
    }
  }
}

/** Test/shutdown seam: drop the memo so a new definition list is picked up. */
export function resetJobHandlers(): void {
  handlerMemo.clear()
}

async function resolveHandler(def: JobDefinition): Promise<JobHandler> {
  const memo = handlerMemo.get(def.name)
  if (memo) return memo
  if (getCurrentWorkspace()) {
    log.warn(
      { queue: def.name },
      'job handler module imported inside a workspace scope — prime handlers at tier start'
    )
  }
  const handler = await def.handler()
  handlerMemo.set(def.name, handler)
  return handler
}

/**
 * Stable fields on every job-execution line. IDs only — never `payload`.
 *
 * `event` is the filter key (`job.started`, `job.finished`, `job.retrying`,
 * `job.failed`). `QUACKBACK_ROLE=worker` already binds `service_name` to
 * `quackback-worker`, so a Railway search on `event` + `workspace_key` is the
 * whole execution trace.
 */
function jobFields(job: ClaimedJob, extra: Record<string, unknown> = {}) {
  return {
    workspace_key: job.workspaceKey ?? getCurrentWorkspace()?.workspaceKey ?? null,
    queue: job.queue,
    job_id: job.jobId,
    attempt: job.attempts,
    max_attempts: job.maxAttempts,
    dedupe_key: job.dedupeKey,
    ...extra,
  }
}

function failOutcome(outcome: 'retrying' | 'failed' | 'lease-lost'): string {
  return outcome === 'lease-lost' ? 'lease_lost' : outcome
}

/**
 * Run one job to completion, with a heartbeat holding the lease open.
 *
 * The heartbeat runs at a third of the lease so two consecutive misses still
 * leave a margin before the reaper takes the job. A heartbeat that finds the
 * lease gone is logged at error: it means the reaper decided this worker was
 * dead while it was in fact still working, which is either a lease set too short
 * for the work or a stalled process — both worth seeing.
 */
/** Whether this job runs for a workspace whose settings can be read. Never throws. */
function hasWorkspaceToAsk(): boolean {
  try {
    return !config.isPooledTenancy || getCurrentWorkspace() !== null
  } catch {
    return false
  }
}

export async function runJob(job: ClaimedJob): Promise<'succeeded' | 'failed' | 'retrying'> {
  const def = findJobDefinition(job.queue)
  if (!def) {
    log.error(
      jobFields(job, { event: 'job.failed', outcome: 'failed' }),
      'job has no handler registered'
    )
    await failJob(job, `no handler registered for queue "${job.queue}"`)
    return 'failed'
  }

  const leaseMs = leaseMsFor(def)
  let leaseLost = false
  const heartbeat = setInterval(
    () => {
      void heartbeatJob(job, leaseMs)
        .then((held) => {
          if (held) return
          leaseLost = true
          log.error(
            jobFields(job, { event: 'job.lease_lost' }),
            'lease lost while the handler was still running — another worker may now own this job'
          )
        })
        .catch((err) =>
          log.warn(jobFields(job, { event: 'job.heartbeat_failed', err }), 'job heartbeat failed')
        )
    },
    Math.max(1_000, Math.floor(leaseMs / 3))
  )
  heartbeat.unref?.()

  const startedAt = Date.now()
  log.info(
    jobFields(job, {
      event: 'job.started',
      queued_ms: Math.max(0, startedAt - job.runAt.getTime()),
    }),
    'job started'
  )
  try {
    const handler = await resolveHandler(def)
    // A job is background work: whatever it changes is attributed to the
    // system, never to the request or tier that happened to arm the runner.
    // Links a job builds (emails, exports, notifications) name the default
    // hostname while the workspace's custom domain is paused after the plan
    // limits grace. A job with no workspace scope under pooled tenancy has no
    // workspace to ask about.
    await runWithAuditAttribution(SYSTEM_ATTRIBUTION, () =>
      hasWorkspaceToAsk() ? withPausedCustomDomainOrigin(() => handler(job)) : handler(job)
    )
  } catch (err) {
    clearInterval(heartbeat)
    if (err instanceof RescheduleJobError && job.maxAttempts > 1) {
      return (await rescheduleJob(job, err.runAt)) ? 'retrying' : 'failed'
    }
    const reason = errorMessageForLog(err)
    const message = err instanceof Error ? `${err.name}: ${reason}` : reason
    // A terminal error is the reference's `UnrecoverableError`: retrying an
    // unknown hook type or a deleted segment burns attempts to reach the same
    // answer. It only ever makes the outcome final sooner — see failJob.
    const terminal = isTerminalJobError(err)
    const outcome = await failJob(job, message, {
      backoffMs: Math.max(
        retryBackoffMs(def, job.attempts),
        err instanceof RetryAfterError && Number.isFinite(err.retryAfterMs)
          ? Math.max(0, err.retryAfterMs)
          : 0
      ),
      terminal,
    })
    const result = { duration_ms: Date.now() - startedAt, terminal, outcome: failOutcome(outcome) }
    // Retries are expected; a filter on `event:"job.failed"` should be the
    // terminal cases an operator wants to page on. A job that is only waiting
    // for something busy says so quietly, without a stack, and once if it
    // gives up.
    if (err instanceof WaitingRetryError && outcome !== 'lease-lost') {
      const waiting = { ...result, reason }
      if (outcome === 'retrying') {
        log.debug(jobFields(job, { event: 'job.waiting', ...waiting }), 'job waiting')
      } else {
        log.warn(jobFields(job, { event: 'job.gave_up', ...waiting }), 'job gave up waiting')
      }
    } else if (outcome === 'retrying') {
      log.warn(jobFields(job, { event: 'job.retrying', err, ...result }), 'job retrying')
    } else {
      log.error(jobFields(job, { event: 'job.failed', err, ...result }), 'job failed')
    }
    // The reference expressed this as `worker.on('failed')`, and the webhook
    // auto-disable counter depends on the `permanent` distinction: counting a
    // retry would disable a flaky endpoint after ~17 events instead of 50.
    // 'lease-lost' is NOT permanent — the job now belongs to another worker,
    // and attributing its failure here would double-count.
    if (def.onFailure) {
      await def
        .onFailure(job, err, outcome === 'failed')
        .catch((hookErr) =>
          log.error(
            jobFields(job, { event: 'job.on_failure_threw', err: hookErr }),
            'job onFailure hook threw'
          )
        )
    }
    return outcome === 'retrying' ? 'retrying' : 'failed'
  }
  clearInterval(heartbeat)

  const completed = await completeJob(job)
  const duration_ms = Date.now() - startedAt
  if (!completed) {
    log.error(
      jobFields(job, {
        event: 'job.failed',
        duration_ms,
        lease_lost: leaseLost,
        outcome: 'lease_lost',
      }),
      'job finished but its lease was gone — the result was NOT recorded'
    )
    return 'failed'
  }
  log.info(
    jobFields(job, { event: 'job.finished', duration_ms, outcome: 'succeeded' }),
    'job finished'
  )
  return 'succeeded'
}

export interface DrainResult {
  claimed: number
  succeeded: number
  failed: number
  retrying: number
}

/**
 * The tier's bounded worker pool — the answer to the hand-off `JOBS.md` §10
 * left for this piece.
 *
 * **The problem it solves.** The first cohort drained serially: claim a batch,
 * run it to completion, then go round again and tick the schedule. That was
 * fine while every sweep was sub-second, and `JOBS.md` §10 said so explicitly.
 * It stops being fine the moment `help-center-translate` arrives, because its
 * lease is 120 seconds — and the slots that elapse while the loop is inside a
 * long job are *dropped, not delayed*: `latestSlotAtOrBefore` only ever returns
 * the slot bracketing now, so a two-minute job costs the per-minute
 * `snooze-sweep` and `sla-breach-sweep` two runs each, silently.
 *
 * **Why a pool rather than per-queue loops.** Fifteen loops per workspace would
 * multiply the poll traffic by fifteen against a per-workspace database, and the
 * database is the scarce thing here — §6's corollary is that this loop already
 * holds a connection per workspace open by design. One loop keeps one poll, one
 * listener and one claim query per pass, whatever the queue count.
 *
 * **Why per-queue caps rather than one pool size.** The reference gave each
 * queue its own `Worker` with its own `concurrency`, and one of those numbers
 * is load-bearing: `workflow-dispatch` is `concurrency: 1` because it
 * dispatches in enqueue order, not because it is slow. A single
 * undifferentiated pool would run two dispatch jobs at once and reorder a reply
 * and a close on one conversation. So the cap is per queue, the claim asks for
 * exactly the free slots each queue has, and a concurrency-1 queue never has
 * two in flight in this pool. That order holds within one process while jobs
 * succeed first time; it is not global. A failed job is retried behind later
 * ones, two worker processes each run one job at once, and a crashed job runs
 * again only once its lease lapses.
 */
export interface JobPool {
  /** Jobs currently running, per queue. */
  readonly inFlight: Map<string, number>
  /** The extra workflow slot is already counted in inFlight['events']. */
  workflowSlotInUse?: boolean
  /** Last queue to take a slot in a full, capped poll. Local to this worker pool. */
  lastQueueServed?: string
  /** Every running job's promise, so a caller can wait the pool out. */
  readonly active: Set<Promise<void>>
  /**
   * Serialises `dispatchPass` and `startJobsById` so they cannot claim at once.
   * The poller does not reserve before `claimJobs`; without this lock a wake
   * can start a second job on a concurrency-1 queue while that claim is in flight.
   */
  claimChain: Promise<void>
  /** The lock permits one outstanding claim. Peeks spend no attempt. */
  claiming: Promise<unknown> | null
  /** This pool's turn for scheduled work, while it has one (`takeTurn`). */
  turn: Turn | null
  /** The loop has stopped. Only claims already sent to the database can start jobs. */
  closed: boolean
  /** Called when a turn this pool was refused may be free. */
  readonly onTurn?: () => void
}

export function createJobPool(opts: { onTurn?: () => void } = {}): JobPool {
  return {
    inFlight: new Map(),
    active: new Set(),
    claimChain: Promise.resolve(),
    claiming: null,
    turn: null,
    closed: false,
    onTurn: opts.onTurn,
  }
}

async function withClaimLock<T>(pool: JobPool, work: () => Promise<T>): Promise<T> {
  let release!: () => void
  const next = new Promise<void>((resolve) => {
    release = resolve
  })
  const prev = pool.claimChain
  pool.claimChain = next
  await prev
  try {
    return await work()
  } finally {
    release()
  }
}

function releaseReservation(pool: JobPool, queue: string): void {
  const held = pool.inFlight.get(queue) ?? 1
  if (held <= 1) pool.inFlight.delete(queue)
  else pool.inFlight.set(queue, held - 1)
}

/**
 * Slots held per queue across every pool in this process — what
 * `fleetConcurrency` caps.
 *
 * **Reserved before the claim, held while the job runs.** A claim takes the
 * slots it asks for before it goes to the database, gives back the ones it did
 * not fill when it returns, and each job it started gives its own back when it
 * settles. Counting only once a claim returned made this a cap and not a
 * semaphore: loops claiming together each saw the last slot free and each took
 * it. They claim together exactly when the cap matters, on a worker start or
 * after a database restart, when every loop finds the same backlog at once.
 *
 * The cost is that a claim in flight holds its slots until it returns, so a slow
 * database defers capped work. That is the backpressure a heavy queue wants,
 * and it is short: an idle loop claims about once a slot, so the polls of a
 * whole fleet only hold a small cap between them when each claim takes seconds.
 *
 * Counted for every queue, enforced only where a definition sets a cap, so a
 * definition swapped while a job runs cannot strand its slot.
 */
const fleetInFlight = new Map<string, number>()

function adjustFleet(queue: string, delta: number): void {
  const next = (fleetInFlight.get(queue) ?? 0) + delta
  if (next <= 0) fleetInFlight.delete(queue)
  else fleetInFlight.set(queue, next)
}

function fleetFree(def: JobDefinition): number {
  return fleetConcurrencyFor(def) - (fleetInFlight.get(def.name) ?? 0)
}

/**
 * Turns: how many workspaces may run scheduled work at once in this process.
 *
 * `fleetConcurrency` bounds one queue. Nothing in it bounds the sum, and a
 * process that serves many workspaces finds every schedule of every one of them
 * due after a pause in its database, each claim opening connections of its own.
 * So a pool takes a turn before it claims from a scheduled queue and keeps it
 * until the last job it started from one has settled. A workspace counts once
 * however many of its jobs run, because its connection pool bounds what they can
 * open.
 *
 * Only queues with a schedule need a turn. Every other queue is claimed whether
 * or not one is free, so a reply or a webhook never waits behind a sweep.
 *
 * **A turn ends after `TURN_MAX_MS` even if its jobs still run.** A walk over a
 * large table or a handler that hangs would otherwise hold back the per-minute
 * sweeps of every other workspace. The pool needs a new turn for anything more it
 * claims. So the limit is on starting work, not on work that runs long: a heavy
 * queue sets its own `fleetConcurrency` for that.
 *
 * A refused pool waits in line and is called as turns free up. A call is a hint:
 * a called pool may have stopped, fail its pass or find nothing to claim, so the
 * line is called again shortly while turns stay free.
 */
interface Turn {
  /** Claims and jobs that keep this turn. */
  holds: number
  expiry: ReturnType<typeof setTimeout>
}

const turns = new Set<Turn>()
const turnLine = new Set<JobPool>()
const DEFAULT_SCHEDULED_WORKSPACES = 16
export const TURN_MAX_MS = 2 * 60_000
const TURN_RECALL_MS = 250
const TURN_LOG_INTERVAL_MS = 60_000
let turnLoggedAt = Number.NEGATIVE_INFINITY
let recall: ReturnType<typeof setTimeout> | null = null

function scheduledWorkspaceLimit(): number {
  return envInt('JOB_MAX_SCHEDULED_WORKSPACES', DEFAULT_SCHEDULED_WORKSPACES, 1, 10_000)
}

/** Keep this pool's turn for one more claim or job, or take one. Null, and a place in line, when none is free. */
function takeTurn(pool: JobPool): Turn | null {
  if (pool.closed) return null
  if (pool.turn) {
    pool.turn.holds += 1
    return pool.turn
  }
  const limit = scheduledWorkspaceLimit()
  if (turns.size >= limit) {
    turnLine.add(pool)
    const now = Date.now()
    if (now - turnLoggedAt >= TURN_LOG_INTERVAL_MS) {
      turnLoggedAt = now
      log.info(
        { event: 'job.scheduled_work_waiting', waiting: turnLine.size, limit },
        'scheduled work is waiting for other workspaces to finish theirs'
      )
    }
    return null
  }
  return openTurn(pool)
}

function openTurn(pool: JobPool): Turn {
  turnLine.delete(pool)
  const turn: Turn = { holds: 1, expiry: setTimeout(() => endTurn(pool, turn), TURN_MAX_MS) }
  turn.expiry.unref?.()
  turns.add(turn)
  pool.turn = turn
  return turn
}

function releaseTurn(pool: JobPool, turn: Turn): void {
  turn.holds -= 1
  if (turn.holds <= 0) endTurn(pool, turn)
}

/** Idempotent: a turn that expired ends again when its last job settles. */
function endTurn(pool: JobPool, turn: Turn): void {
  if (!turns.delete(turn)) return
  clearTimeout(turn.expiry)
  if (pool.turn === turn) pool.turn = null
  callLine()
}

/** Call one waiting pool per free turn, and look again soon in case a call went unused. */
function callLine(): void {
  const limit = scheduledWorkspaceLimit()
  let free = limit - turns.size
  for (const next of turnLine) {
    if (free-- <= 0) break
    turnLine.delete(next)
    next.onTurn?.()
  }
  // With every turn taken, the next one to end calls the line.
  if (turnLine.size === 0 || turns.size >= limit || recall) return
  recall = setTimeout(() => {
    recall = null
    callLine()
  }, TURN_RECALL_MS)
  recall.unref?.()
}

/** Stop taking claims and leave the line for scheduled work. */
export function closeJobPool(pool: JobPool): void {
  pool.closed = true
  turnLine.delete(pool)
}

/** Was this pool refused a turn, and has it not been called since? */
export function isWaitingForTurn(pool: JobPool): boolean {
  return turnLine.has(pool)
}

function needsTurn(queue: string): boolean {
  const def = findJobDefinition(queue)
  return def !== undefined && isScheduled(def)
}

export function poolSize(pool: JobPool): number {
  let n = 0
  for (const count of pool.inFlight.values()) n += count
  return n
}

// A workflow hook hands the event off to its own queue. Keep one slot
// for this short job when slow deliveries fill the regular slots. By-id
// wakes can use any regular slot, but only the poller filters by hook type.
function queueSlots(pool: JobPool, def: JobDefinition) {
  const capacity = concurrencyFor(def)
  const free = capacity - (pool.inFlight.get(def.name) ?? 0)
  const reserved = def.name === 'events' && capacity > 1 && !pool.workflowSlotInUse
  return { general: reserved ? free - 1 : free, workflowOnly: reserved && free === 1 }
}

/**
 * Candidate limits, not reservations against the overall worker cap. Empty
 * queues cost no slots. The database caps the rows actually claimed. A
 * paused queue (`QUACKBACK_DISABLED_JOBS`) asks for none, so its rows stay
 * `pending` with no attempt spent. `scheduled: false` leaves out the queues
 * with a schedule, for a pool with no turn. `queues` leaves out every other queue.
 */
export function claimSpecsFor(
  pool: JobPool,
  config: RunnerConfig,
  opts: { scheduled?: boolean; queues?: readonly string[] } = {}
): QueueClaimSpec[] {
  const budget = config.maxConcurrency - poolSize(pool)
  if (pool.closed || budget <= 0) return []
  const specs: QueueClaimSpec[] = []
  // Rotate before excluding full queues. A job still running in the last
  // queue should not send the cursor back to the beginning of the list.
  const queues = runnableJobDefinitions()
  const start = queues.findIndex((def) => def.name === pool.lastQueueServed) + 1
  for (let i = 0; i < queues.length; i++) {
    const def = queues[(start + i) % queues.length]!
    if (opts.scheduled === false && isScheduled(def)) continue
    if (opts.queues && !opts.queues.includes(def.name)) continue
    const slots = queueSlots(pool, def)
    const limit = Math.min(config.batchSize, budget, fleetFree(def))
    if (slots.workflowOnly && limit >= 1) {
      specs.push({ queue: def.name, limit: 1, leaseMs: leaseMsFor(def), workflowOnly: true })
      continue
    }
    const free = Math.min(slots.general, limit)
    if (free < 1) continue
    specs.push({ queue: def.name, limit: free, leaseMs: leaseMsFor(def) })
  }
  return specs
}

export interface DispatchResult {
  claimed: number
  /** True when every queue was already at its cap, so nothing was even asked for. */
  saturated: boolean
}

/**
 * Claim what the pool has room for and start it — without waiting for it.
 *
 * Returning before the work finishes is the whole point: the caller's next act
 * is the schedule tick, and a 120-second job must not stand between a
 * per-minute sweep and its slot.
 */
export async function dispatchPass(opts: {
  pool: JobPool
  config: RunnerConfig
  /** Claim from these queues only. Absent: from every queue. */
  queues?: readonly string[]
  /** Runs one job, in whatever workspace scope the caller owns. */
  run: (job: ClaimedJob) => Promise<'succeeded' | 'failed' | 'retrying'>
  /** Called as each job settles, so the loop can claim the freed slot at once. */
  onSettled?: (queue: string, outcome: 'succeeded' | 'failed' | 'retrying') => void
}): Promise<DispatchResult> {
  const { pool } = opts
  return withClaimLock(pool, async () => {
    // Nothing scheduled to ask for needs no turn.
    const wanted = claimSpecsFor(pool, opts.config, { queues: opts.queues })
    const turn = wanted.some((spec) => needsTurn(spec.queue)) ? takeTurn(pool) : null
    try {
      return await claimAndStart(opts, turn)
    } finally {
      // After the jobs it started took their own hold, so the turn is not lost between.
      if (turn) releaseTurn(pool, turn)
    }
  })
}

// The server may have granted the lease as soon as the claim went out.
// A late result can already belong to another worker.
function claimInTime(job: ClaimedJob, sentAt: number, leaseMs: number): boolean {
  const elapsed = performance.now() - sentAt
  if (elapsed < leaseMs) return true
  log.warn(
    jobFields(job, { event: 'job.late_claim', elapsed_ms: elapsed, lease_ms: leaseMs }),
    'claim took at least a lease to return, leaving the job to the reaper'
  )
  return false
}

async function claimAndStart(
  opts: Parameters<typeof dispatchPass>[0],
  turn: Turn | null
): Promise<DispatchResult> {
  const { pool } = opts
  const specs = claimSpecsFor(pool, opts.config, {
    scheduled: turn !== null,
    queues: opts.queues,
  })
  if (specs.length === 0) return { claimed: 0, saturated: true }

  const free = opts.config.maxConcurrency - poolSize(pool)
  const capped = specs.reduce((sum, spec) => sum + spec.limit, 0) > free
  for (const spec of specs) adjustFleet(spec.queue, spec.limit)
  let jobs: ClaimedJob[] = []
  const sentAt = performance.now()
  try {
    const claim = claimJobs({ specs, totalLimit: capped ? free : undefined })
    pool.claiming = claim
    jobs = await claim
  } finally {
    pool.claiming = null
    // Return unfilled fleet reservations, all of them if the claim threw.
    // Returned rows are ordered by id. Reconstruct the last turn from
    // the largest count and the queue order, including a partial round.
    const counts = new Map<string, number>()
    for (const job of jobs) counts.set(job.queue, (counts.get(job.queue) ?? 0) + 1)
    let round = 0
    for (const spec of specs) {
      const filled = counts.get(spec.queue) ?? 0
      adjustFleet(spec.queue, filled - spec.limit)
      if (capped && jobs.length === free && filled > 0 && filled >= round) {
        pool.lastQueueServed = spec.queue
        round = filled
      }
    }
  }
  for (const job of jobs) {
    const spec = specs.find((s) => s.queue === job.queue)!
    if (!claimInTime(job, sentAt, spec.leaseMs)) {
      adjustFleet(job.queue, -1)
      continue
    }
    startClaimedJob({
      pool,
      job,
      run: opts.run,
      onSettled: opts.onSettled,
      fleetHeld: true,
      workflowSlot: spec.workflowOnly,
    })
  }
  return { claimed: jobs.length, saturated: false }
}

/**
 * Put an already-claimed row on the pool. `counted` means the caller already
 * reserved the inFlight slot (start-by-id does this before `claimById` so a
 * failed claim does not leave a running row with no runner). `fleetHeld` means
 * the caller reserved the job's process-wide slot (`fleetInFlight`) before its
 * claim, as `dispatchPass` and `startJobsById` do; otherwise it is taken here.
 * Either way the job gives it back when it settles.
 */
export function startClaimedJob(opts: {
  pool: JobPool
  job: ClaimedJob
  run: (job: ClaimedJob) => Promise<'succeeded' | 'failed' | 'retrying'>
  onSettled?: (queue: string, outcome: 'succeeded' | 'failed' | 'retrying') => void
  counted?: boolean
  fleetHeld?: boolean
  workflowSlot?: boolean
}): void {
  const { pool, job } = opts
  if (opts.workflowSlot) pool.workflowSlotInUse = true
  if (!opts.counted) pool.inFlight.set(job.queue, (pool.inFlight.get(job.queue) ?? 0) + 1)
  if (!opts.fleetHeld) adjustFleet(job.queue, 1)
  // The claim that brought a scheduled job here holds the turn; the job extends it.
  // A claim can outlive its turn when the database stalls. Its jobs start anyway,
  // so they are counted, over the limit if need be, and the rest wait for them.
  let turn: Turn | null = null
  if (needsTurn(job.queue)) {
    if (pool.turn) pool.turn.holds += 1
    turn = pool.turn ?? openTurn(pool)
  }
  const promise = opts
    .run(job)
    .catch((err): 'failed' => {
      log.error(
        jobFields(job, { event: 'job.runner_threw', err }),
        'job runner threw outside runJob'
      )
      return 'failed'
    })
    .then((outcome) => {
      if (opts.workflowSlot) pool.workflowSlotInUse = false
      releaseReservation(pool, job.queue)
      adjustFleet(job.queue, -1)
      pool.active.delete(promise)
      if (turn) releaseTurn(pool, turn)
      opts.onSettled?.(job.queue, outcome)
    })
  pool.active.add(promise)
}

/**
 * Try to claim `jobIds` now, honouring the same pool caps and the same paused
 * list as `dispatchPass`. Returns how many jobs were claimed. A miss is success
 * — the sweeper still runs.
 */
export async function startJobsById(opts: {
  pool: JobPool
  config: RunnerConfig
  jobIds: readonly string[]
  run: (job: ClaimedJob) => Promise<'succeeded' | 'failed' | 'retrying'>
  onSettled?: (queue: string, outcome: 'succeeded' | 'failed' | 'retrying') => void
}): Promise<number> {
  return withClaimLock(opts.pool, async () => {
    let claimed = 0
    const runnable = new Set(runnableQueues())
    for (const jobId of opts.jobIds) {
      if (opts.pool.closed) break
      const peek = await peekRunnableJob(jobId)
      if (opts.pool.closed) break
      if (!peek) continue
      const def = findJobDefinition(peek.queue)
      if (!def || !runnable.has(def.name)) continue
      const free = Math.min(
        queueSlots(opts.pool, def).general,
        opts.config.maxConcurrency - poolSize(opts.pool),
        fleetFree(def)
      )
      if (free < 1) continue
      const turn = isScheduled(def) ? takeTurn(opts.pool) : null
      if (isScheduled(def) && !turn) continue
      opts.pool.inFlight.set(peek.queue, (opts.pool.inFlight.get(peek.queue) ?? 0) + 1)
      adjustFleet(peek.queue, 1)
      let job: ClaimedJob | null = null
      const leaseMs = leaseMsFor(def)
      const sentAt = performance.now()
      try {
        const claim = claimById(jobId, leaseMs)
        opts.pool.claiming = claim
        const row = await claim
        if (row && claimInTime(row, sentAt, leaseMs)) job = row
      } finally {
        opts.pool.claiming = null
        if (!job) {
          releaseReservation(opts.pool, peek.queue)
          adjustFleet(peek.queue, -1)
          if (turn) releaseTurn(opts.pool, turn)
        }
      }
      if (!job) continue
      startClaimedJob({
        pool: opts.pool,
        job,
        run: opts.run,
        onSettled: opts.onSettled,
        counted: true,
        fleetHeld: true,
      })
      if (turn) releaseTurn(opts.pool, turn)
      claimed += 1
    }
    return claimed
  })
}

/** A claim spends an attempt. Let it put its jobs on the pool before draining them. */
export async function awaitPool(pool: JobPool): Promise<void> {
  if (pool.claiming) await Promise.allSettled([pool.claiming])
  while (pool.active.size > 0) await Promise.all([...pool.active])
}

/**
 * Claim one pass and run it to completion.
 *
 * The same claim and the same execution path the job worker uses — this is
 * `dispatchPass` plus a wait, not a second implementation — so a harness or a
 * test that drives this is exercising the shipped mechanism. Per-queue
 * concurrency still applies, so a queue declared `concurrency: 1` yields one
 * job per call, exactly as its BullMQ `Worker` did.
 */
export async function drainOnce(config: RunnerConfig): Promise<DrainResult> {
  const out: DrainResult = { claimed: 0, succeeded: 0, failed: 0, retrying: 0 }
  const pool = createJobPool()
  const result = await dispatchPass({
    pool,
    config,
    run: runJob,
    onSettled: (_queue, outcome) => {
      if (outcome === 'succeeded') out.succeeded += 1
      else if (outcome === 'retrying') out.retrying += 1
      else out.failed += 1
    },
  })
  out.claimed = result.claimed
  await awaitPool(pool)
  return out
}

export interface ScheduleTickResult {
  /**
   * Slots this scheduler decided were due and wrote for.
   *
   * Distinct from `enqueued` on purpose. `enqueued` is what the database
   * accepted, so it is 0 when another replica won the same slot — a normal,
   * healthy race — or when an earlier slot is still waiting to run. `attempted` is this scheduler's own decision, and it is the
   * only way to tell "another replica got there first" apart from "this
   * scheduler never considered the slot due at all", which is what shared
   * scheduler state produced across workspaces.
   */
  attempted: number
  enqueued: number
  /**
   * Earliest instant a slot falls due across all schedules, including gated-off
   * ones: the slot plus this scheduler's offset for it.
   */
  nextSlotAt: Date | null
  /**
   * Earliest instant a slot falls due among schedules that actually ran this
   * tick. Gated-off `* * * * *` must not appear here — the process scheduler
   * heaps this, and a snooze/SLA gate that is off must not wake every minute.
   */
  nextEnabledSlotAt: Date | null
}

interface CachedCron {
  cron: ParsedCron
  /** How widely a fleet spreads its starts for one slot (`slotSpreadMs`). */
  spreadMs: number
}

const cronCache = new Map<string, CachedCron>()

function cachedCron(pattern: string): CachedCron {
  let cached = cronCache.get(pattern)
  if (!cached) {
    const cron = parseCron(pattern)
    cached = { cron, spreadMs: slotSpreadMs(cron) }
    cronCache.set(pattern, cached)
  }
  return cached
}

/**
 * How long after each slot this scheduler starts it.
 *
 * Every pooled workspace loop evaluates the same crons, so without this an
 * hourly sweep starts in every workspace in the same second and the shared
 * database takes the whole fleet's work at once. Measured on a fleet of about
 * two hundred workspaces: every hourly analytics refresh started inside one
 * minute, and the database ran out of memory.
 *
 * The offset is a stable hash of the scheduler's spread key, scaled into the
 * schedule's spread window, so:
 *
 * - a workspace starts a schedule at the same point in every slot, and every
 *   replica agrees on that point without coordinating;
 * - a workspace's schedules on one cadence share a point, so its loop still
 *   wakes once a minute for its per-minute sweeps. Each tick asks every gate,
 *   and some gates query the database, so a point per schedule would multiply
 *   those queries across the fleet;
 * - the slot itself does not move. The dedupe key and `scheduledFor` are still
 *   the slot's instant, so a replica that computes no offset dedupes against
 *   one that does.
 *
 * A scheduler with no spread key (a single-workspace install) gets zero and
 * runs on the cron's own minute, as it always has.
 */
export function scheduleOffsetMs(spreadKey: string | null, pattern: string): number {
  if (spreadKey === null) return 0
  const { spreadMs } = cachedCron(pattern)
  return Math.floor(stableFraction(spreadKey) * spreadMs)
}

/**
 * One scheduler's memory of the last slot it has accounted for, per schedule.
 *
 * **This is per workspace, and it is passed in rather than held here, because the
 * module-scope version of it was a real cross-workspace defect.** One process runs
 * one loop per workspace; a `Map` keyed on the schedule name alone is shared by all
 * of them, so whichever workspace's loop reached a slot first advanced a counter
 * every other workspace then read as "already done" — and the rest silently never
 * enqueued that slot. Measured live on two workspaces: each minute's sweep
 * landed on one workspace, never both. It affected all seven sweeps.
 *
 * That is the §4.1 process-global-state hazard, introduced by the piece meant to
 * remove it. Keying the map by workspace would fix the instance; making the state a
 * parameter fixes the class, because there is no longer a shared object for the
 * next scheduler to key wrongly.
 *
 * ## What the state is for
 *
 * The first pass **adopts** the current slot without enqueueing it. That is not
 * an optimisation — it is the behaviour the repeatable jobs had, and its absence
 * was a divergence caught by running the old and new builds side by side.
 * Registering a repeatable job schedules its NEXT occurrence; it does not run
 * the occurrence that has already passed. Without the seed, a process booting at
 * 14:00 immediately runs the 03:00 daily sweep — once, because the dedupe key
 * makes a slot spendable once, but at entirely the wrong time of day.
 *
 * The residual difference is narrow and worth stating: the repeatable job's next
 * occurrence lives in Redis and therefore survives a restart, while this seed is
 * per process. A restart in the same minute as a slot skips that slot. A restart
 * at any other time does not.
 */
export interface ScheduleState {
  readonly seen: Map<string, number>
  /** What this scheduler's slot offsets are derived from (`scheduleOffsetMs`). Null runs on the minute. */
  readonly spreadKey: string | null
}

/**
 * A scheduler's own state. One per workspace loop — never shared between them.
 *
 * A pooled loop passes its workspace key as `spreadKey`, so its slots start at
 * that workspace's own offset rather than on the same second as the rest of the
 * fleet.
 */
export function createScheduleState(opts: { spreadKey?: string | null } = {}): ScheduleState {
  return { seen: new Map<string, number>(), spreadKey: opts.spreadKey ?? null }
}

/**
 * One schedule as this scheduler sees it at `now`: the cron is evaluated the
 * scheduler's offset behind real time, so a slot is due once its instant plus
 * the offset has passed.
 */
function scheduleView(
  state: ScheduleState,
  pattern: string,
  now: Date
): { slot: Date | null; nextDueAt: Date | null } {
  const { cron } = cachedCron(pattern)
  const offset = scheduleOffsetMs(state.spreadKey, pattern)
  const shifted = new Date(now.getTime() - offset)
  const next = nextSlotAfter(cron, shifted)
  return {
    slot: latestSlotAtOrBefore(cron, shifted),
    nextDueAt: next ? new Date(next.getTime() + offset) : null,
  }
}

/**
 * Enqueue the current slot of every cron-scheduled job.
 *
 * Only the slot bracketing `now` is emitted — never a backlog. A tier that was
 * down for three hours runs an hourly sweep once on restart rather than three
 * times, which is what the BullMQ repeatable jobs did. The same holds for a
 * worker that is up but behind: a slot is not written while an earlier slot of
 * its schedule still waits (`skipWhileSlotWaits`).
 *
 * "Now" is this scheduler's own: `now` less its offset for the schedule
 * (`scheduleOffsetMs`), so each pooled workspace starts a slot at its own point
 * inside the slot's spread window.
 *
 * Two replicas racing the same tick both attempt the insert and the unique index
 * on `(queue, dedupe_key)` settles it, so the cross-instance exclusion is a
 * database property rather than a lock this code has to hold.
 */
export async function runScheduleTick(
  state: ScheduleState,
  now = new Date()
): Promise<ScheduleTickResult> {
  let attempted = 0
  let enqueued = 0
  let nextSlotAt: Date | null = null
  let nextEnabledSlotAt: Date | null = null

  // Every schedule name this tick considered. Anything in the state that is no
  // longer here belonged to a schedule that has gone away — a deleted segment,
  // an IMAP mailbox unconfigured — and holding its slot forever would leak.
  const live = new Set<string>()

  /** One schedule: a queue, a cron, and the payload its jobs carry. */
  const tick = async (
    def: JobDefinition,
    stateKey: string,
    dedupeName: string,
    pattern: string,
    payload: Record<string, unknown>
  ): Promise<void> => {
    live.add(stateKey)
    const { slot, nextDueAt: next } = scheduleView(state, pattern, now)
    const seen = state.seen.get(stateKey)
    if (seen === undefined && !def.runOnFirstPass) {
      // First pass for THIS scheduler: adopt the current slot, do not run it.
      if (slot) state.seen.set(stateKey, slot.getTime())
    } else if (slot && (seen === undefined || slot.getTime() > seen)) {
      attempted += 1
      const result = await enqueueJob({
        queue: def.name,
        dedupeKey: slotKey(dedupeName, slot),
        payload: { ...payload, scheduledFor: slot.toISOString() },
        maxAttempts: maxAttemptsFor(def),
        skipWhileSlotWaits: true,
      })
      state.seen.set(stateKey, slot.getTime())
      if (result.inserted) {
        enqueued += 1
        log.debug({ queue: def.name, slot: slot.toISOString() }, 'scheduled job enqueued')
      }
    }

    if (next && (!nextSlotAt || next < nextSlotAt)) nextSlotAt = next
    if (next && (!nextEnabledSlotAt || next < nextEnabledSlotAt)) nextEnabledSlotAt = next
  }

  /**
   * Spend this slot without running anything.
   *
   * What a shut `cronEnabled` gate means: this slot had nothing to do, which is
   * the same as having done it. Recording it is what makes the *next* slot new
   * when the gate opens.
   *
   * Without this the gate was silently self-defeating. A schedule that never
   * ticks never records a slot, so it has no memory; a pass with no memory is a
   * first pass, and a first pass deliberately adopts the current slot rather
   * than running it (or every process restart would replay one of everything).
   * A gate that opens is therefore always a first pass, and the work never runs
   * — measured against a real workspace, a snooze due in ninety seconds was never
   * swept at all. Harmless while gates flipped for a minute at a time; fatal
   * once a gate can stay shut for hours.
   *
   * `live` and `nextSlotAt` are maintained for the same reason: a gated-off
   * schedule is not one that has gone away, and the attached listener loop
   * still asks the gate on that slot. `nextEnabledSlotAt` deliberately omits
   * this — the process scheduler must not heap a gated-off per-minute cron.
   */
  const adopt = (stateKey: string, pattern: string): void => {
    live.add(stateKey)
    const { slot, nextDueAt: next } = scheduleView(state, pattern, now)
    if (slot) state.seen.set(stateKey, slot.getTime())
    if (next && (!nextSlotAt || next < nextSlotAt)) nextSlotAt = next
  }

  const readSchedules = async (def: JobDefinition): Promise<readonly DynamicSchedule[]> => {
    if (!def.dynamicSchedules) return []
    try {
      return await def.dynamicSchedules()
    } catch (err) {
      log.error({ err, queue: def.name }, 'could not read dynamic schedules for this queue')
      return []
    }
  }

  const runnable = new Set(runnableQueues())
  for (const def of jobDefinitions()) {
    if (!runnable.has(def.name)) {
      // Paused by the operator: a shut gate that nothing in the database opens.
      // Every slot is spent and nothing is written.
      if (def.cron) adopt(def.name, def.cron)
      for (const schedule of await readSchedules(def)) {
        adopt(`${def.name}:${schedule.key}`, schedule.cron)
      }
      continue
    }

    if (def.cron) {
      // A disabled schedule writes nothing, rather than enqueueing a job whose
      // handler returns immediately. The reference achieved the same by never
      // constructing the worker; a table full of no-op rows would not.
      let enabled = true
      if (def.cronEnabled) {
        try {
          enabled = await def.cronEnabled()
        } catch (err) {
          enabled = false
          log.error({ err, queue: def.name }, 'cron gate threw; treating the schedule as disabled')
        }
      }
      if (enabled) await tick(def, def.name, def.name, def.cron, {})
      else adopt(def.name, def.cron)
    }

    for (const schedule of await readSchedules(def)) {
      // The dedupe key must separate the schedules sharing this queue, or the
      // first segment's slot would spend every other segment's.
      const dedupeName = `${def.name}:${schedule.key}`
      try {
        await tick(def, dedupeName, dedupeName, schedule.cron, schedule.payload)
      } catch (err) {
        log.error(
          { err, queue: def.name, schedule: schedule.key },
          'a dynamic schedule could not be ticked'
        )
      }
    }
  }

  for (const key of [...state.seen.keys()]) {
    if (!live.has(key)) state.seen.delete(key)
  }

  return { attempted, enqueued, nextSlotAt, nextEnabledSlotAt }
}

export interface MaintenanceResult extends ReapResult {
  pruned: number
}

/**
 * Reclaim expired leases and, when the caller says the prune is due, drop
 * terminal rows past retention.
 *
 * The two run on different clocks (`reapIntervalMs` vs `pruneIntervalMs`); the
 * loop owns both and tells this function which fired. `prune` defaults to on so
 * a caller with a single clock keeps the historical "both, every tick" shape.
 */
export async function runMaintenanceTick(
  config: RunnerConfig,
  opts: { prune?: boolean } = {}
): Promise<MaintenanceResult> {
  const reaped = await reapExpiredLeases()
  const pruned =
    opts.prune === false ? 0 : await pruneTerminalJobs(config.retentionMs, retentionOverrides())
  return { ...reaped, pruned }
}
