/**
 * The job definition registry — one place that knows every queue, its handler,
 * and its retry policy.
 *
 * One list drives boot, drain and the readiness payload, so a queue cannot exist
 * that the job worker does not know how to run or stop. Definitions are declared as
 * data rather than discovered, and `noRetry` is expressed here rather than at
 * each enqueue site so the property that matters most — `import` and `export`
 * run at most once — is visible in one screen instead of inferred from call
 * sites.
 *
 * Handlers are dynamic imports so the underlying domain modules stay lazy until
 * the job worker actually runs.
 */
import { HOOK_RETRY_ATTEMPTS, hookRetryDelayMs } from '@/lib/server/events/retry-schedule'
import {
  MONITOR_REGISTRY_SYNC_ATTEMPTS,
  monitorRegistrySyncRetryDelayMs,
} from '@/lib/server/domains/status/status-monitor-registry-sync-retry'
import { logger } from '@/lib/server/logger'
import type { ClaimedJob } from './job-queue'

export type JobHandler = (job: ClaimedJob) => Promise<void>

/**
 * A schedule this queue derives from the workspace's own database at tick time.
 *
 * `segment-evaluation` is the case that needs it: a workspace's dynamic
 * segments each carry their own cron pattern in a `segments` row, so the set of
 * schedules is per workspace and changes while the process runs. Under BullMQ that
 * was a repeatable job registered into Redis, which then had to be *restored*
 * at boot because Redis could have been cleared. Deriving it per tick removes
 * the restore step and the class of bug it existed for: there is no scheduler
 * state to lose, so it cannot drift from the rows that define it.
 */
export interface DynamicSchedule {
  /** Distinguishes this schedule from the others on the same queue. */
  key: string
  /** Standard five-field cron. */
  cron: string
  payload: Record<string, unknown>
}

export interface JobDefinition {
  /** Queue name. Also the `queue` column value and the NOTIFY payload. */
  name: string
  /** Loaded on first execution, not at import time. */
  handler: () => Promise<JobHandler>
  /**
   * Total attempts. **1 means at-most-once**: a lease that expires because the
   * process died goes terminal rather than back to pending.
   */
  maxAttempts?: number
  /**
   * Initial lease. The handler heartbeats while it works, so this is "how long
   * after a process death before the job is reclaimable", not "how long the job
   * may take".
   */
  leaseMs?: number
  /**
   * Delay before the first retry; doubled per attempt, plus up to half again at
   * random so jobs that failed together do not retry together. Ignored when
   * maxAttempts is 1.
   */
  retryBackoffMs?: number
  /**
   * Per-attempt backoff, when a doubling curve is not what the queue had.
   *
   * `events` is the reason this exists: its BullMQ `backoffStrategy` runs two
   * fast retries in seconds and then three jittered hourly ones, so an endpoint
   * in a real outage still receives the delivery ~7 hours later. A geometric
   * curve from 5s reaches 40s and calls it dead. `random` is the jitter draw,
   * passed through so tests can pin it.
   */
  backoffMs?: (attemptsMade: number, random: () => number) => number
  /**
   * How many jobs from this queue may run at once, in this process.
   *
   * This is the reference's per-`Worker` `concurrency`, and it is the reason
   * the job worker runs a bounded pool rather than a serial drain — see runner.ts.
   * `workflow-dispatch` and `event-reactions` pin 1 deliberately: one job at a
   * time, claimed in enqueue order, within this process. That is not a global
   * order (see runner.ts), so a handler must not depend on it for correctness.
   */
  concurrency?: number
  /**
   * How many jobs from this queue may run at once across every workspace loop
   * in this process. Unset means no cap beyond `concurrency` per loop.
   *
   * `concurrency` binds per workspace, so a pooled process can run
   * `concurrency` times the fleet. A queue whose work is heavy on the shared
   * database sets this so the fleet's runs cannot all land at once. Jobs over
   * the cap stay `pending`, unclaimed, until a slot frees.
   */
  fleetConcurrency?: number
  /** How long succeeded rows are kept. Defaults to the process-wide setting. */
  retentionMs?: number
  /**
   * How long failed rows are kept. Defaults to `retentionMs`.
   *
   * Separate because the reference's split was deliberate: a queue kept its
   * successful traffic for a day and its failures for a month, so
   * *"did this webhook actually fire?"* stays answerable.
   */
  failedRetentionMs?: number
  /** Cron schedule that enqueues this job. Absent for jobs enqueued on demand. */
  cron?: string
  /**
   * Run the slot in progress when a scheduler first sees this cron, instead of
   * adopting it and waiting for the next one. For a job whose missed run costs
   * more than a repeat, because the next is a day away or its work expires
   * first: a loop started for a workspace that woke from dormancy (or after a
   * restart) would otherwise wait for the next slot. The slot's dedupe key
   * still makes it a no-op when the slot already ran.
   */
  runOnFirstPass?: boolean
  /**
   * Gate on `cron`, evaluated per tick. A false answer means the schedule is
   * inert — no row is written — rather than the job being enqueued and the
   * handler returning early, which would fill the table with no-ops.
   *
   * Resolve it through the same module the handler comes from: priming has
   * already imported that module outside any workspace scope, so the `import()`
   * here is a registry hit rather than a module executing under one workspace.
   */
  cronEnabled?: () => Promise<boolean>
  /** Schedules read from the workspace's database at tick time. */
  dynamicSchedules?: () => Promise<readonly DynamicSchedule[]>
  /**
   * Called after a failed attempt, with whether that failure was final.
   *
   * The reference expressed these as `worker.on('failed')` listeners, and one
   * of them is load-bearing: the webhook auto-disable counter must increment
   * **only** on permanent failure, or a flaky endpoint disables itself after
   * ~17 events instead of 50. Errors thrown here are logged, never rethrown —
   * the job's own outcome is already decided.
   */
  onFailure?: (job: ClaimedJob, error: unknown, permanent: boolean) => Promise<void>
}

// Waiting for a prerequisite is not a delivery attempt.
export class RescheduleJobError extends Error {
  constructor(readonly runAt: Date) {
    super('Job deferred')
    this.name = 'RescheduleJobError'
  }
}

/** A confirmed provider rejection can impose a minimum delay before the next attempt. */
export class RetryAfterError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs: number
  ) {
    super(message)
    this.name = 'RetryAfterError'
  }
}

/**
 * A retry that is the job working as designed: what it needs is busy and will
 * be free shortly. The runner logs such an attempt at debug with no stack, and
 * running out of attempts as one warn line, so `job.retrying` and `job.failed`
 * stay the failures someone should look at.
 */
export class WaitingRetryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WaitingRetryError'
  }
}

/**
 * A failure the handler knows a retry cannot fix — the reference's
 * `UnrecoverableError`. Fails the job terminally on the spot, whatever attempts
 * remain.
 */
export class TerminalJobError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'TerminalJobError'
  }
}

/**
 * True for the errors that must not be retried.
 *
 * Also matches BullMQ's own `UnrecoverableError` by name, because handlers
 * moved off BullMQ call into services that still throw it (help-center
 * translate's unknown-type branch, the segment evaluator's deleted-segment
 * branch). Matching by name rather than by `instanceof` avoids importing
 * `bullmq` into the Postgres tier purely to identify an error class.
 */
export function isTerminalJobError(err: unknown): boolean {
  if (err instanceof TerminalJobError) return true
  return (err as { name?: unknown } | null)?.name === 'UnrecoverableError'
}

/** Defaults chosen to match what the BullMQ workers used. */
export const DEFAULT_LEASE_MS = 60_000
export const DEFAULT_RETRY_BACKOFF_MS = 5_000
/** The events queue lease. A webhook send claim older than this belongs to a
 * worker that lost the job, so the next attempt may resend it. */
export const EVENTS_LEASE_MS = DEFAULT_LEASE_MS
/** BullMQ's own default `concurrency`. */
export const DEFAULT_CONCURRENCY = 1

const DAY_MS = 86_400_000

/**
 * Every queue in the process (SAAS-HOSTING-STACK.md §7.1).
 *
 * The first seven were BullMQ repeatable jobs with `concurrency: 1`,
 * `attempts: 3`, exponential backoff from 5s, and a payload carrying nothing
 * but a discriminant. The remaining eight are the on-demand queues; each one's
 * `concurrency`, `maxAttempts`, backoff, lease and retention below are the
 * values its BullMQ `Worker` and `defaultJobOptions` carried, so the observable
 * cadence and failure behaviour do not move.
 */
export const JOB_DEFINITIONS: readonly JobDefinition[] = [
  {
    name: 'slack-hook',
    maxAttempts: 3,
    concurrency: 1,
    retentionMs: 0,
    failedRetentionMs: 60 * 60_000,
    handler: async () =>
      (await import('@/lib/server/integrations/slack-hook-queue')).handleSlackHookJob,
    onFailure: (job, error, permanent) =>
      import('@/lib/server/integrations/sync/worker').then((m) =>
        m.onIntegrationSyncFailure(job, error, permanent)
      ),
  },
  {
    name: 'integration-deliveries-sweep',
    cron: '0 3 * * *',
    handler: async () =>
      (await import('@/lib/server/integrations/deliveries-sweep-queue')).runDeliveriesSweep,
  },
  {
    name: 'integration-install-cleanup',
    concurrency: 1,
    handler: async () =>
      (await import('@/lib/server/integrations/install-cleanup-queue')).runInstallCleanup,
  },
  {
    name: 'integration-installs-backfill',
    handler: async () =>
      (await import('@/lib/server/integrations/installs-backfill-queue')).runInstallsBackfill,
  },
  {
    name: 'anon-sweep',
    cron: '0 3 * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/principals/anon-sweep-queue').then((m) => m.runAnonSweep),
  },
  {
    // Unconsented CIMD client rows (auth/cimd-sweep.ts). Off the 03:00 sweeps.
    name: 'cimd-client-sweep',
    cron: '45 3 * * *',
    maxAttempts: 3,
    handler: () => import('@/lib/server/auth/cimd-sweep').then((m) => m.runCimdSweep),
  },
  {
    name: 'page-view-partitions',
    cron: '30 2 * * *',
    // A parked workspace has no loop, so its partition window can run out
    // while it sleeps. The loop that wakes it must not wait for tomorrow's slot.
    runOnFirstPass: true,
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/analytics/partition-maintenance-queue').then(
        (m) => m.runPageViewPartitionMaintenance
      ),
  },
  {
    // The cron stays per-minute and the gate is what changed, which is the whole
    // point: an SLA breach is still noticed within a minute of falling due, and
    // a workspace with no running clock no longer wakes its compute 1,440 times a
    // day to be told so. `deadlines.ts` explains why an interval was the wrong
    // knob and why this one cannot make anything later than it is today.
    name: 'sla-breach-sweep',
    cron: '* * * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/sla/sla-breach-sweep-queue').then((m) => m.runSlaBreachSweep),
    // Same module as the handler, deliberately: one module owns both what this
    // queue does and when it has anything to do, so the gate cannot be primed
    // separately from the work it gates.
    cronEnabled: () =>
      import('@/lib/server/domains/sla/sla-breach-sweep-queue').then((m) =>
        m.isSlaBreachSweepDue()
      ),
  },
  {
    name: 'snooze-sweep',
    cron: '* * * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/conversation/snooze-sweep-queue').then((m) => m.runSnoozeSweep),
    cronEnabled: () =>
      import('@/lib/server/domains/conversation/snooze-sweep-queue').then((m) =>
        m.isSnoozeSweepDue()
      ),
  },
  {
    // Posts monitor incidents nobody acted on, through the unattended post
    // guard. Per-minute, gated on the earliest due `post_at`, the same shape
    // as snooze-sweep. At most once per tick: each row posts under its own
    // compare-and-set, and a row a tick missed is still due on the next.
    name: 'status-escalation-sweep',
    cron: '* * * * *',
    maxAttempts: 1,
    handler: () =>
      import('@/lib/server/domains/status/status-escalation-sweep-queue').then(
        (m) => m.runEscalationSweepJob
      ),
    cronEnabled: () =>
      import('@/lib/server/domains/status/status-escalation-sweep-queue').then((m) =>
        m.isEscalationSweepDue()
      ),
  },
  {
    // Moves maintenance windows on to their next occurrence and opens the
    // Downs maintenance held back once the hold lifts. Per-minute, gated on
    // the earliest occurrence end (or now while a held Down waits).
    name: 'status-maintenance-window-sweep',
    cron: '* * * * *',
    maxAttempts: 1,
    handler: () =>
      import('@/lib/server/domains/status/status-maintenance-window-sweep-queue').then(
        (m) => m.runMaintenanceWindowSweepJob
      ),
    cronEnabled: () =>
      import('@/lib/server/domains/status/status-maintenance-window-sweep-queue').then((m) =>
        m.isMaintenanceWindowSweepDue()
      ),
  },
  {
    // Hourly, but gated on the workspace's oldest rollup ageing out, so it
    // runs about once a day and never for a workspace without monitors.
    name: 'status-monitor-retention',
    cron: '25 * * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/status/status-monitor-retention-queue').then(
        (m) => m.runMonitorRetentionJob
      ),
    cronEnabled: () =>
      import('@/lib/server/domains/status/status-monitor-retention-queue').then((m) =>
        m.isMonitorRetentionDue()
      ),
  },
  {
    // Every minute, but gated on the earliest moment a heartbeat could be
    // missed, so it ticks only for a workspace with heartbeats due.
    name: 'status-heartbeat-sweep',
    cron: '* * * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/status/status-heartbeat-sweep-queue').then(
        (m) => m.runHeartbeatSweepJob
      ),
    cronEnabled: () =>
      import('@/lib/server/domains/status/status-heartbeat-sweep-queue').then((m) =>
        m.isHeartbeatSweepDue()
      ),
  },
  {
    // Enqueued on the transaction of every monitor change in a pooled
    // deployment; writes the workspace's line in the registry database's
    // monitoring index. The handler counts after each write and writes again
    // until the two agree, so runs on several replicas settle on the latest
    // counts. Retries ramp from seconds to minutes, then back off hourly, so
    // a blip costs minutes and a long registry outage cannot lose the update.
    name: 'monitor-registry-sync',
    maxAttempts: MONITOR_REGISTRY_SYNC_ATTEMPTS,
    backoffMs: (attemptsMade, random) => monitorRegistrySyncRetryDelayMs(attemptsMade, random),
    concurrency: 1,
    handler: () =>
      import('@/lib/server/domains/status/status-monitor-registry-sync-queue').then(
        (m) => m.runMonitorRegistrySync
      ),
  },
  {
    // Enqueued on the transaction that resolves an incident with linked
    // support conversations. Each link is claimed and stamped on its own, so a
    // retry sends only the replies the failed attempt did not. The lease is
    // long because one run sends to every linked conversation.
    name: 'status-linked-replies',
    maxAttempts: 3,
    concurrency: 1,
    leaseMs: 5 * 60_000,
    handler: () =>
      import('@/lib/server/domains/status/status-linked-replies-queue').then(
        (m) => m.runLinkedRepliesJob
      ),
  },
  {
    name: 'workflow-date',
    cron: '* * * * *',
    concurrency: 1,
    fleetConcurrency: 4,
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-date-sweep').then((m) => m.runDateSweep),
    cronEnabled: () =>
      import('@/lib/server/domains/workflows/workflow-date-sweep').then((m) => m.hasDateWorkflow()),
  },
  {
    name: 'workflow-sweep',
    cron: '*/5 * * * *',
    // A parked workspace is woken a few minutes before a deadline. Its loop must
    // not wait for the next slot, which can come after the deadline: the warning
    // that a deadline is near is sent only before it.
    runOnFirstPass: true,
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-sweep-queue').then((m) => m.runWorkflowSweep),
  },
  {
    name: 'workflow-retention',
    cron: '0 4 * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-retention-queue').then(
        (m) => m.runWorkflowRetention
      ),
  },
  {
    // Bounds what quarantined inbound mail can cost. Deliberately offset from
    // the other daily sweeps rather than sharing 03:00 or 04:00: this one
    // cascades across a conversation's whole child graph, so it is the last
    // thing that should run concurrently with anon-sweep, which contends for
    // the same rows from the other direction.
    name: 'email-log-retention',
    cron: '0 6 * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/email/email-log.retention').then((m) => m.runEmailLogRetention),
  },
  {
    // The welcome and day-two setup emails, queued when a new workspace's
    // owner first lands. Each decides at run time whether it is still due.
    name: 'onboarding-email',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/onboarding/onboarding-emails').then(
        (m) => m.runOnboardingEmailJob
      ),
  },
  {
    name: 'spam-retention',
    cron: '0 5 * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/conversation/spam-retention-queue').then(
        (m) => m.runSpamRetention
      ),
  },
  {
    // Verification is a claim about the present that only a schedule can keep
    // making. A customer's ownership record, DKIM CNAMEs or MAIL FROM MX can
    // disappear at any time, and every one of those failures is silent at the
    // provider: mail keeps leaving, less and less able to prove who sent it.
    // This demotes the row, which drops the workspace back to the platform
    // sender rather than letting it keep signing on one leg.
    //
    // Daily, and offset from the other daily sweeps: it is bounded by outbound
    // DNS and provider calls rather than by rows, so it should not share a
    // minute with the passes that are bounded by the database.
    name: 'sending-domain-recheck',
    cron: '20 6 * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/channel-accounts/sending-domain-recheck-queue').then(
        (m) => m.runSendingDomainRecheck
      ),
  },
  {
    // The automatic check on sending domains being set up, for 72 hours after
    // each is added or restarted, so a domain goes live within minutes of its
    // records being published. Returns after one query in a workspace with
    // nothing pending, which is nearly all of them. Offset off the hour's
    // first minute, where the hourly and daily passes start, and capped across
    // the fleet because each pending domain costs DNS lookups and sometimes a
    // provider call. One attempt: the next tick is the retry.
    name: 'sending-domain-watch',
    cron: '7/10 * * * *',
    fleetConcurrency: 4,
    maxAttempts: 1,
    handler: () =>
      import('@/lib/server/domains/channel-accounts/sending-domain-watch-queue').then(
        (m) => m.runSendingDomainWatch
      ),
  },
  {
    // The daily check that each verified domain added by name still holds its
    // ownership record: a miss starts a grace period with a warning, and a
    // record still missing after it demotes the domain and the sign-in domains
    // that rested on it. Returns after two reads (the verified domains and the
    // marker of lapsed ones still to judge) in a workspace with neither, which
    // is nearly all of them. Its own minute, away from
    // the sending-domain re-check, and capped across the fleet because each
    // domain costs DNS lookups.
    name: 'domain-ownership-watch',
    cron: '50 6 * * *',
    fleetConcurrency: 4,
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/domain-proof/domain-ownership-watch-queue').then(
        (m) => m.runDomainOwnershipWatch
      ),
  },
  {
    // The daily re-check that each verified section hostname on a self-hosted
    // server still reaches it: misses on two runs in a row mark it unconfirmed,
    // so sign-in stops there while routing keeps its grace, and one still failing
    // after the grace stops being verified. The gate is shut on Cloud, where
    // the control plane decides when a domain is ready, before the server is
    // set up, and without a verified section hostname, so none of those
    // writes a daily job row. Its own minute, and capped across the fleet
    // because each hostname costs DNS lookups and a request.
    name: 'section-domains-watch',
    cron: '55 6 * * *',
    cronEnabled: () =>
      import('@/lib/server/domains/settings/section-domains-watch-queue').then((m) =>
        m.isSectionDomainsWatchDue()
      ),
    fleetConcurrency: 4,
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/settings/section-domains-watch-queue').then(
        (m) => m.runSectionDomainsWatch
      ),
  },
  {
    // The workspace's mail provider tenant, when the operator isolates sending
    // reputation per workspace. Hourly, but each tick returns after one row
    // read unless the workspace has never been reconciled, is not ready, or
    // was last reconciled a day ago; adding, verifying or removing a sending
    // domain enqueues one on demand. Capped across the fleet because each run
    // makes several provider management calls.
    name: 'ses-tenant-reconcile',
    cron: '41 * * * *',
    cronEnabled: () =>
      import('@/lib/server/domains/channel-accounts/ses-tenant-queue').then((m) =>
        m.sesTenantReconcileEnabled()
      ),
    fleetConcurrency: 2,
    maxAttempts: 3,
    retryBackoffMs: 60_000,
    handler: () =>
      import('@/lib/server/domains/channel-accounts/ses-tenant-queue').then(
        (m) => m.runSesTenantReconcile
      ),
  },
  {
    // Whole-table aggregates in every workspace's database, all against the
    // one shared server, so the fleet runs a few at a time rather than all of
    // them inside the hour's first minute.
    name: 'analytics',
    cron: '0 * * * *',
    fleetConcurrency: 4,
    maxAttempts: 3,
    // Past a database restart's recovery, not inside it. The next slot is an
    // hour away, so a late retry costs nothing.
    retryBackoffMs: 60_000,
    handler: () =>
      import('@/lib/server/domains/analytics/analytics-queue').then((m) => m.runAnalyticsRefresh),
  },

  // ── Upgrade work (backfills/) ──────────────────────────────────────────────
  //
  // Heavy and fleet-wide: each walks a large table or builds an index in every
  // workspace after an upgrade, so each is capped across the fleet and retried
  // with backoff, like `analytics`. Every new heavy or fleet-wide job does the
  // same (JOBS.md §10).
  {
    // Startup backfills over hot tables, walked in short batches after the
    // server listens. A scheduled row runs the enqueue pass, so a workspace
    // that slept through startup still gets its rows; the gate is shut once
    // every backfill is done. Retries by failing, from the kv cursor.
    name: 'startup-backfill',
    cron: '15 * * * *',
    cronEnabled: () =>
      import('@/lib/server/backfills/startup-backfill-queue').then((m) => m.startupBackfillDue()),
    fleetConcurrency: 2,
    maxAttempts: 20,
    retryBackoffMs: 5_000,
    handler: () =>
      import('@/lib/server/backfills/startup-backfill-queue').then((m) => m.runStartupBackfillJob),
  },
  {
    // The follow-up step a startup backfill registers, enqueued when its walk
    // finishes and due about an hour later. With no step registered for the
    // backfill it names, a row fails and is retried.
    name: 'ticket-frt-reconcile',
    fleetConcurrency: 2,
    maxAttempts: 20,
    retryBackoffMs: 5_000,
    handler: () =>
      import('@/lib/server/backfills/follow-up-queue').then((m) => m.runBackfillFollowUpJob),
  },
  {
    // Background indexes (DEFERRED_INDEX_SPECS), one row per missing index.
    // A scheduled row runs the pass; a build row creates one index
    // concurrently. See backfills/deferred-indexes.ts for the rounds.
    name: 'deferred-index-build',
    cron: '35 * * * *',
    cronEnabled: () =>
      import('@/lib/server/backfills/deferred-index-build-queue').then((m) =>
        m.deferredIndexBuildDue()
      ),
    fleetConcurrency: 2,
    maxAttempts: 5,
    retryBackoffMs: 60_000,
    handler: () =>
      import('@/lib/server/backfills/deferred-index-build-queue').then(
        (m) => m.runDeferredIndexJob
      ),
  },

  // ── The eight moved off BullMQ (SAAS-HOSTING-STACK.md §7.1) ────────────────

  {
    // Was `{event-hooks}`. The highest-volume queue and the widest surface:
    // a custom retry curve, bulk enqueue with deterministic dedupe keys,
    // cancelable delayed jobs, and a permanent-failure side effect.
    name: 'events',
    // Five general slots plus one reserved for forwarding work to workflow-dispatch.
    concurrency: 6,
    leaseMs: EVENTS_LEASE_MS,
    maxAttempts: HOOK_RETRY_ATTEMPTS,
    backoffMs: (attemptsMade, random) => hookRetryDelayMs(attemptsMade, random),
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () => import('@/lib/server/events/hook-job').then((m) => m.runHookJob),
    onFailure: (job, error, permanent) =>
      import('@/lib/server/events/hook-job').then((m) => m.onHookJobFailure(job, error, permanent)),
  },
  {
    name: 'integration-sync',
    concurrency: 5,
    leaseMs: 90_000,
    maxAttempts: 6,
    backoffMs: (attemptsMade, random) => hookRetryDelayMs(attemptsMade, random),
    handler: () => import('@/lib/server/integrations/sync/queue').then((m) => m.runIntegrationSync),
    onFailure: (job, error, permanent) =>
      import('@/lib/server/integrations/sync/worker').then((m) =>
        m.onIntegrationSyncFailure(job, error, permanent)
      ),
  },
  {
    name: 'integration-sync-sweep',
    cron: '* * * * *',
    concurrency: 1,
    handler: () =>
      import('@/lib/server/integrations/sync/sweep-queue').then((m) => m.sweepIntegrationSync),
    // Only a running sync can need recovering. Most workspaces have none, and
    // without the gate each of them ran this job every minute to find so.
    cronEnabled: () =>
      import('@/lib/server/integrations/sync/sweep-queue').then((m) =>
        m.isIntegrationSyncSweepDue()
      ),
  },
  {
    name: 'integration-sync-retention',
    cron: '45 2 * * *',
    concurrency: 1,
    // Retried like the other retention schedules: its statements are safe to
    // repeat, and one attempt would leave a transient failure for a day.
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/integrations/sync/retention-queue').then(
        (m) => m.pruneIntegrationSyncHistory
      ),
  },
  {
    name: 'customer-field-sync',
    cron: '* * * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/integrations/customer-field-queue').then((m) => m.queueDueCustomers),
    cronEnabled: () =>
      import('@/lib/server/integrations/customer-field-queue').then((m) => m.isCustomerSyncDue()),
  },
  {
    // Jira expires a status-sync webhook 30 days after it was last extended.
    // A per-minute cron gated on a refresh being due, the same shape as
    // snooze-sweep: the gate is shut for every workspace whose webhook is not
    // inside its refresh window, so nothing is enqueued and an idle workspace is
    // woken only at the instant its refresh falls due (see deadlines.ts).
    name: 'jira-webhook-refresh',
    cron: '* * * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/integrations/jira-webhook-refresh-queue').then(
        (m) => m.runJiraWebhookRefresh
      ),
    cronEnabled: () =>
      import('@/lib/server/integrations/jira-webhook-refresh-queue').then((m) =>
        m.isJiraWebhookRefreshDue()
      ),
  },
  {
    // Drains one job-owned outbox row. The row is written in emit()'s
    // transaction so rollback leaves nothing.
    name: 'event-dispatch',
    concurrency: 5,
    maxAttempts: 10,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/events/event-dispatch-queue').then((m) => m.runEventDispatch),
  },
  {
    // One event's reactions that read state an earlier event left (SLA
    // clocks, pair-ticket reopen, CSAT confirm), queued in emit()'s
    // transaction. `concurrency: 1` runs them one at a time in enqueue order
    // within a process, which keeps the common case in event order. It is not
    // a global order (retries, a second worker process, a lapsed lease), so the
    // order-sensitive reactions read the database instead of relying on it:
    // see events/event-reactions.ts.
    name: 'event-reactions',
    concurrency: 1,
    maxAttempts: 3,
    retryBackoffMs: 1_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/events/event-reactions-queue').then((m) => m.runEventReactions),
  },
  {
    // The close summaries, queued next to event-reactions. Slow AI calls that
    // do not depend on order, so they run concurrently off the serial queue.
    name: 'event-summaries',
    concurrency: 2,
    maxAttempts: 3,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/events/event-summaries-queue').then((m) => m.runEventSummaries),
  },
  {
    // Was `{segment-evaluation}`. Its schedules are rows in the workspace's own
    // `segments` table, so they are derived per tick rather than registered.
    name: 'segment-evaluation',
    concurrency: 2,
    maxAttempts: 3,
    retryBackoffMs: 2_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    dynamicSchedules: () =>
      import('@/lib/server/events/segment-scheduler').then((m) => m.segmentEvaluationSchedules()),
    handler: () =>
      import('@/lib/server/events/segment-scheduler').then((m) => m.runSegmentEvaluation),
  },
  {
    // One person's dynamic segments that were busy when their details changed
    // (a full evaluation held the segment). A run that finds a segment still
    // busy throws, so the retry delay is how soon after the full evaluation the
    // person is settled: short, and flat once it reaches 5 s. 60 attempts
    // outlast a full evaluation of about 4 minutes.
    name: 'segment-person-evaluation',
    concurrency: 2,
    maxAttempts: 60,
    backoffMs: (attemptsMade, random) =>
      Math.floor(Math.min(5_000, 500 * 2 ** Math.max(0, attemptsMade - 1)) * (1 + random() / 2)),
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/segments/segment-person-evaluation-queue').then(
        (m) => m.runSegmentPersonEvaluation
      ),
  },
  {
    // Thumbnails, counts and text excerpts for uploaded files. Bounded so a burst
    // of uploads cannot starve the other queues of CPU.
    name: 'file-preview',
    concurrency: 2,
    maxAttempts: 2,
    leaseMs: 120_000,
    retryBackoffMs: 5_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () => import('@/lib/server/messages/file-preview-job').then((m) => m.runFilePreview),
  },
  {
    // Removes uploads never sent and files whose message was deleted for good.
    // Offset from the other daily sweeps: it is bounded by object-store deletes
    // rather than by rows.
    name: 'file-retention',
    cron: '40 4 * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/files/files.retention').then((m) => m.runFileRetention),
  },
  {
    // Removes editor uploads (wide logos, fonts) never published. Gated, so a
    // workspace with nothing staged a day ago writes no row; offset from the
    // other daily sweeps.
    name: 'staged-upload-sweep',
    cron: '50 4 * * *',
    maxAttempts: 3,
    handler: () =>
      import('@/lib/server/domains/settings/staged-upload-sweep-queue').then(
        (m) => m.runStagedUploadSweep
      ),
    cronEnabled: () =>
      import('@/lib/server/domains/settings/staged-upload-sweep-queue').then((m) =>
        m.isStagedUploadSweepScheduled()
      ),
  },
  {
    // Was `{help-center-translate}`. The 120s lease is the case §7.2 was built
    // for, and the reason this tier runs a bounded pool instead of one serial
    // drain — see runner.ts.
    name: 'help-center-translate',
    concurrency: 1,
    maxAttempts: 3,
    retryBackoffMs: 5_000,
    leaseMs: 120_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 14 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/help-center/help-center-translate-queue').then(
        (m) => m.runHelpCenterTranslate
      ),
  },
  {
    // Releases auto-translations parked at the AI allowance once allowance is
    // available again (an upgrade mid-window). Parked rows run on their own at
    // the window's end; this only brings them forward. Inert while nothing is
    // parked.
    name: 'help-center-translate-resume',
    cron: '25 * * * *',
    maxAttempts: 1,
    cronEnabled: () =>
      import('@/lib/server/domains/help-center/help-center-translate-resume').then((m) =>
        m.hasPausedTranslations()
      ),
    handler: () =>
      import('@/lib/server/domains/help-center/help-center-translate-resume').then(
        (m) => m.runHelpCenterTranslateResume
      ),
  },
  {
    // Daily, for articles and changelog entries: queues again the help center
    // translations still behind their article (a failed AI call, a paused
    // allowance), spacing out the retries of failed ones, and the changelog
    // drafts that failed lately. Inert unless automatic translation is on and
    // an AI model is set up.
    name: 'help-center-translate-catch-up',
    cron: '40 3 * * *',
    maxAttempts: 1,
    cronEnabled: () =>
      import('@/lib/server/domains/help-center/help-center-translation-upkeep').then((m) =>
        m.isCatchUpOn()
      ),
    handler: () =>
      import('@/lib/server/domains/help-center/help-center-translation-upkeep').then(
        (m) => m.runDailyCatchUp
      ),
  },
  {
    // Embeds one help center article again, queued on request over the REST API
    // (help-center/help-center-reembed.ts). A large help center queues many at
    // once, so it is capped across the fleet like the other embed work.
    name: 'help-center-reembed',
    concurrency: 1,
    fleetConcurrency: 2,
    maxAttempts: 3,
    retryBackoffMs: 30_000,
    leaseMs: 120_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/help-center/help-center-reembed').then(
        (m) => m.runHelpCenterReembed
      ),
  },
  {
    // Names the language of every feedback post that has none, on this
    // server and without a model call, when post translation is turned on
    // and after an import (domains/posts/post-language.jobs.ts).
    // One walk at a time per process: it reads every unnamed post.
    name: 'post-language-backfill',
    concurrency: 1,
    fleetConcurrency: 1,
    maxAttempts: 3,
    retryBackoffMs: 30_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 14 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/posts/post-language.jobs').then(
        (m) => m.runPostLanguageBackfill
      ),
  },
  {
    // Names one feedback post's language after it is created or its words
    // are edited, while post translation is on. No model call.
    name: 'post-language-name',
    concurrency: 1,
    maxAttempts: 3,
    retryBackoffMs: 30_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 14 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/posts/post-language-name-queue').then(
        (m) => m.runPostLanguageName
      ),
  },
  {
    // Reads one uploaded knowledge document into text and passages
    // (assistant/document-ingest.ts). Enqueued by the upload or Replace file
    // that wrote the row as `processing`. One at a time per process, across
    // every workspace it serves: reading a 50 MB PDF peaks at about 250 MB.
    // A file that cannot be read is a `failed` row, not a thrown error, so
    // retries only cover storage or database faults.
    name: 'assistant-document-ingest',
    concurrency: 1,
    fleetConcurrency: 1,
    maxAttempts: 3,
    retryBackoffMs: 30_000,
    leaseMs: 300_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/assistant/document-ingest').then((m) => m.runDocumentIngestJob),
  },
  {
    // Hourly: removes the stored object of a signed knowledge-document upload
    // never confirmed, and upload parts no document waits for
    // (assistant/document-upload-sweep.ts). Inert while there is none.
    name: 'assistant-document-upload-sweep',
    cron: '35 * * * *',
    maxAttempts: 1,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    cronEnabled: () =>
      import('@/lib/server/domains/assistant/document-upload-sweep').then((m) =>
        m.hasStaleUploads()
      ),
    handler: () =>
      import('@/lib/server/domains/assistant/document-upload-sweep').then(
        (m) => m.runDocumentUploadSweep
      ),
  },
  {
    name: 'assistant-native-split',
    cron: '* * * * *',
    concurrency: 1,
    maxAttempts: 3,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    cronEnabled: () =>
      import('@/lib/server/domains/assistant/native-passages').then((m) => m.hasPendingPassages()),
    handler: () =>
      import('@/lib/server/domains/assistant/native-passages').then((m) => m.splitPendingPassages),
  },
  {
    name: 'assistant-native-embed',
    concurrency: 1,
    fleetConcurrency: 2,
    maxAttempts: 3,
    retryBackoffMs: 30_000,
    leaseMs: 120_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/assistant/native-passage-embed').then(
        (m) => m.embedNativePassages
      ),
  },
  {
    // Embeds the passages of one uploaded document or crawled web page
    // (assistant/knowledge-chunks.service.ts). Enqueued by the transaction that
    // writes the passages, at ingest and by the startup backfill that chunks
    // rows from before passages existed, so every workspace runs a few after
    // an upgrade. Best-effort: a passage left unembedded is still found by
    // keyword.
    name: 'assistant-knowledge-embed',
    concurrency: 1,
    fleetConcurrency: 2,
    maxAttempts: 3,
    retryBackoffMs: 30_000,
    leaseMs: 120_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/assistant/knowledge-chunks.service').then(
        (m) => m.runKnowledgeEmbedJob
      ),
  },
  {
    // Reads one Quackback AI website again (assistant/website-sync.ts):
    // queued by Sync now and by the weekly sweep below, under a key unique to
    // each run. Up to a few hundred page reads, so one at a time per
    // workspace loop and at most two at once across all the workspace loops
    // this process runs (fleetConcurrency is per process, not global). A final
    // failure leaves the website idle.
    name: 'assistant-website-sync',
    concurrency: 1,
    fleetConcurrency: 2,
    maxAttempts: 2,
    retryBackoffMs: 60_000,
    leaseMs: 120_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/assistant/website-sync-jobs').then((m) => m.runWebsiteSyncJob),
    onFailure: (job, error, permanent) =>
      import('@/lib/server/domains/assistant/website-sync-jobs').then((m) =>
        m.onWebsiteSyncFailure(job, error, permanent)
      ),
  },
  {
    // Hourly: queues the sync of the websites last read a week ago or more, a
    // few per pass (assistant/website-sync-sweep.ts). Inert while none is due.
    name: 'assistant-website-sync-sweep',
    cron: '5 * * * *',
    maxAttempts: 1,
    retentionMs: DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    cronEnabled: () =>
      import('@/lib/server/domains/assistant/website-sync-sweep').then((m) => m.hasWebsitesDue()),
    handler: () =>
      import('@/lib/server/domains/assistant/website-sync-sweep').then(
        (m) => m.runWebsiteSyncSweep
      ),
  },
  {
    // Was `{email-imap}`, a 60s repeatable poll. `cronEnabled` keeps the
    // schedule inert unless an IMAP mailbox is actually configured, which is
    // what the reference achieved by never constructing the worker.
    name: 'email-imap',
    cron: '* * * * *',
    concurrency: 1,
    maxAttempts: 1,
    retentionMs: DAY_MS,
    failedRetentionMs: DAY_MS,
    cronEnabled: () =>
      import('@/lib/server/domains/conversation/conversation.email-imap-queue').then((m) =>
        m.isEmailImapPollable()
      ),
    handler: () =>
      import('@/lib/server/domains/conversation/conversation.email-imap-queue').then(
        (m) => m.runEmailImapPoll
      ),
  },
  {
    // Was `{workflow-dispatch}`. `concurrency: 1` is deliberate, not a
    // throughput default: two events on one conversation (a reply then a
    // close) are two jobs, and only a serial queue keeps their dispatch in
    // enqueue order. That order holds per worker process (see
    // workflow-dispatch-queue.ts for its limits).
    name: 'workflow-dispatch',
    concurrency: 1,
    maxAttempts: 3,
    retryBackoffMs: 1_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-dispatch-queue').then(
        (m) => m.runWorkflowDispatch
      ),
  },
  {
    // A decision already visible to the customer must survive a worker
    // restart. This queue never invokes the assistant for another answer.
    name: 'assistant-handoff',
    concurrency: 8,
    maxAttempts: 5,
    retryBackoffMs: 1_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/conversation/assistant-handoff-queue').then(
        (m) => m.runAssistantHandoff
      ),
  },
  {
    name: 'workflow-notification',
    concurrency: 4,
    maxAttempts: 4,
    retryBackoffMs: 1000,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-notification').then(
        (m) => m.runWorkflowNotification
      ),
  },
  {
    name: 'workflow-email',
    concurrency: 4,
    maxAttempts: 10,
    retryBackoffMs: 1_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-email-queue').then((m) => m.runWorkflowEmail),
  },
  {
    // Provider latency must not block the serial workflow dispatcher. Do
    // not repeat an unconfirmed model request after losing a worker.
    name: 'workflow-assistant-turn',
    concurrency: 4,
    maxAttempts: 3,
    retryBackoffMs: 1_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-assistant-worker').then(
        (m) => m.runAssistantTurn
      ),
  },
  {
    // Only workers that understand separate warning windows should claim
    // these timers. Older dispatch workers would start every subscriber.
    name: 'workflow-sla-warning',
    concurrency: 1,
    maxAttempts: 3,
    retryBackoffMs: 1_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-sla-warning-queue').then(
        (m) => m.runWorkflowSlaWarning
      ),
  },
  {
    // Was `{workflow-wait}`. Delayed by construction: the row's `run_at` is the
    // wait's fire time, so a parked run costs one row rather than a live timer.
    name: 'workflow-wait',
    concurrency: 4,
    maxAttempts: 3,
    retryBackoffMs: 5_000,
    retentionMs: 7 * DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-wait-queue').then((m) => m.runWorkflowWait),
  },
  {
    // Runs on tickets with no conversation. Only workers that know a run can be
    // on a ticket may claim these three; an older one would drop or end them.
    // Serial for the same reason as workflow-dispatch.
    name: 'workflow-ticket',
    concurrency: 1,
    maxAttempts: 3,
    retryBackoffMs: 1_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-dispatch-queue').then(
        (m) => m.runWorkflowDispatch
      ),
  },
  {
    name: 'workflow-ticket-wait',
    concurrency: 4,
    maxAttempts: 3,
    retryBackoffMs: 5_000,
    retentionMs: 7 * DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-wait-queue').then((m) => m.runWorkflowWait),
  },
  {
    name: 'workflow-ticket-notification',
    concurrency: 4,
    maxAttempts: 4,
    retryBackoffMs: 1_000,
    retentionMs: DAY_MS,
    failedRetentionMs: 30 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-notification').then(
        (m) => m.runWorkflowNotification
      ),
  },
  {
    // Only workers that understand a score saved with a wait claim this queue.
    name: 'workflow-rating',
    maxAttempts: 3,
    retryBackoffMs: 5_000,
    retentionMs: 7 * DAY_MS,
    failedRetentionMs: 7 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/workflows/workflow-rating-queue').then(
        (m) => m.runWorkflowRating
      ),
  },
  {
    // Was `{import}`. One attempt, deliberately: a retry re-runs the whole
    // batch and double-imports rows that already landed. This is the case the
    // reaper's terminal branch exists for.
    name: 'import',
    concurrency: 2,
    maxAttempts: 1,
    retentionMs: 7 * DAY_MS,
    failedRetentionMs: 14 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/import/import-queue').then((m) => m.runImportCommit),
  },
  {
    // Was `{export}`. One attempt for the same reason as import, and
    // concurrency 1 because an export is heavy and the single-active-run unique
    // index already allows only one.
    name: 'export',
    concurrency: 1,
    maxAttempts: 1,
    retentionMs: 7 * DAY_MS,
    failedRetentionMs: 14 * DAY_MS,
    handler: () =>
      import('@/lib/server/domains/export/export-queue').then((m) => m.runWorkspaceExport),
  },
  {
    // Pushes this workspace's team seats to the control plane. Cloud-only
    // work: the handler is a successful no-op without QUACKBACK_CONTROL_PLANE_URL.
    // Roster writes enqueue under a stable key (in-flight coalesces; a spent
    // row is cancelled first). The 15-minute cron is the missed-enqueue
    // backstop and stays inert without a control-plane URL.
    name: 'membership-sync',
    cron: '*/15 * * * *',
    concurrency: 1,
    maxAttempts: 10,
    retryBackoffMs: 15 * 60_000,
    cronEnabled: () =>
      import('@/lib/server/domains/principals/membership-sync-queue').then((m) =>
        m.isControlPlaneConfigured()
      ),
    handler: () =>
      import('@/lib/server/domains/principals/membership-sync-queue').then(
        (m) => m.runMembershipSync
      ),
  },
  {
    // Sends the portal invitations held over the daily invitation limit, as
    // the limit allows (principals/portal-invite-release.ts). Inert unless the
    // workspace has a held invitation, which takes a limit to be set. It can
    // run in every workspace and each run sends mail, so the fleet runs a few
    // at a time and a retry waits out a mail provider's bad minute.
    name: 'portal-invite-release',
    cron: '*/15 * * * *',
    concurrency: 1,
    fleetConcurrency: 2,
    maxAttempts: 3,
    retryBackoffMs: 60_000,
    cronEnabled: () =>
      import('@/lib/server/domains/principals/portal-invite-release').then((m) =>
        m.portalInviteReleaseDue()
      ),
    handler: () =>
      import('@/lib/server/domains/principals/portal-invite-release').then(
        (m) => m.runPortalInviteRelease
      ),
  },
  {
    // Monthly usage snapshot for hosted billing. Self-host without a hosted
    // URL is a successful no-op. Hourly cron is the catch-up writer: the
    // handler reports previousUtcMonth() of now (UTC), and a per-month dedupe
    // key means the snapshot POSTs at most once. The first tick after a UTC
    // month boundary, or after downtime, lands the missed close.
    name: 'usage-report',
    cron: '10 * * * *',
    concurrency: 1,
    maxAttempts: 10,
    retryBackoffMs: 15 * 60_000,
    // Hourly catch-up reuses `usage-report:<month>` for the whole previous
    // month. Keep the succeeded row past that window so prune cannot reopen
    // the month and POST the snapshot again.
    retentionMs: 45 * DAY_MS,
    failedRetentionMs: 45 * DAY_MS,
    cronEnabled: () =>
      import('@/lib/server/domains/billing/usage-report-queue').then((m) =>
        m.isHostedBillingConfigured()
      ),
    handler: () =>
      import('@/lib/server/domains/billing/usage-report-queue').then((m) => m.runUsageReport),
  },
]

let overrides: readonly JobDefinition[] | null = null

/** The definitions the job worker will run. */
export function jobDefinitions(): readonly JobDefinition[] {
  return overrides ?? JOB_DEFINITIONS
}

/**
 * Test seam: replace the definition list for one test.
 *
 * Deliberately a whole-list swap rather than a merge — a test that adds a
 * definition to the real list would run the real sweeps against whatever
 * database it happened to be pointed at.
 */
export function __setJobDefinitionsForTests(defs: readonly JobDefinition[] | null): void {
  overrides = defs
}

/**
 * Jobs an operator pauses with `QUACKBACK_DISABLED_JOBS=name,name`.
 *
 * A paused job is not cancelled. Its schedule writes no row (the same as a shut
 * `cronEnabled` gate), its queued rows stay `pending` with no attempt spent, and
 * neither its rows nor its schedule's deadline wake a parked workspace. Taking
 * the name off the list resumes all of it, and the rows that waited run as if
 * they had just been enqueued. A screen that reads a job row therefore shows
 * `pending` as "Queued", never as running.
 *
 * Read from `process.env` directly, like the other job-loop settings in
 * `runner.ts`, so it works in a worker that has not loaded the full config.
 * This is the only place that reads it.
 */
const DISABLED_JOBS_ENV = 'QUACKBACK_DISABLED_JOBS'

/** Split the comma list into known and unknown names. Blank entries are skipped. */
export function parseDisabledJobs(
  raw: string | undefined,
  knownNames: readonly string[]
): { paused: ReadonlySet<string>; unknown: string[] } {
  const known = new Set(knownNames)
  const paused = new Set<string>()
  const unknown: string[] = []
  for (const part of (raw ?? '').split(',')) {
    const name = part.trim()
    if (!name) continue
    if (known.has(name)) paused.add(name)
    else if (!unknown.includes(name)) unknown.push(name)
  }
  return { paused, unknown }
}

function disabledJobs(): { paused: ReadonlySet<string>; unknown: string[] } {
  const known = jobDefinitions().map((d) => d.name)
  const result = parseDisabledJobs(process.env[DISABLED_JOBS_ENV], known)
  // Respect existing operator pauses when work moves to a dedicated queue.
  const extra = []
  if (result.paused.has('workflow-dispatch'))
    extra.push(
      'workflow-date',
      'workflow-sla-warning',
      'workflow-assistant-turn',
      'workflow-email',
      'workflow-notification',
      'workflow-ticket',
      'workflow-ticket-notification'
    )
  if (result.paused.has('workflow-wait')) extra.push('workflow-rating', 'workflow-ticket-wait')
  if (!extra.length) return result
  const paused = new Set(result.paused)
  for (const name of extra) if (known.includes(name)) paused.add(name)
  return { ...result, paused }
}

/** The definitions the job worker may claim and schedule: every one not paused. */
export function runnableJobDefinitions(): readonly JobDefinition[] {
  const { paused } = disabledJobs()
  if (paused.size === 0) return jobDefinitions()
  return jobDefinitions().filter((d) => !paused.has(d.name))
}

/** Names of the runnable definitions. */
export function runnableQueues(): string[] {
  return runnableJobDefinitions().map((d) => d.name)
}

/** Names of the definitions an operator paused. */
export function pausedQueues(): string[] {
  return [...disabledJobs().paused]
}

/**
 * One `job paused` line per paused job, and one warning for names that match no
 * job. The worker calls this at start, so a forgotten pause shows up in the boot
 * log rather than only as work that never happens.
 */
export function logPausedJobs(): void {
  const log = logger.child({ component: 'job-runner' })
  const { paused, unknown } = disabledJobs()
  for (const queue of paused) log.info({ event: 'job.paused', queue }, 'job paused')
  if (unknown.length > 0) {
    log.warn(
      { event: 'job.paused_unknown', unknown, setting: DISABLED_JOBS_ENV },
      'ignoring paused job names that match no job'
    )
  }
}

export function findJobDefinition(name: string): JobDefinition | undefined {
  return jobDefinitions().find((d) => d.name === name)
}

export function leaseMsFor(def: JobDefinition): number {
  return def.leaseMs ?? DEFAULT_LEASE_MS
}

export function maxAttemptsFor(def: JobDefinition): number {
  return def.maxAttempts ?? 1
}

export function concurrencyFor(def: JobDefinition): number {
  return def.concurrency ?? DEFAULT_CONCURRENCY
}

/** Does this queue have a schedule? Some such queues also take rows a request writes. */
export function isScheduled(def: JobDefinition): boolean {
  return def.cron !== undefined || def.dynamicSchedules !== undefined
}

/** The process-wide cap for a queue; unlimited when the definition sets none. */
export function fleetConcurrencyFor(def: JobDefinition): number {
  return def.fleetConcurrency ?? Number.POSITIVE_INFINITY
}

/**
 * Backoff for the next attempt.
 *
 * The default doubles per attempt made, matching the BullMQ workers'
 * `{ type: 'exponential', delay: 5000 }`, which produced 5s, 10s, 20s. A
 * definition may supply its own curve instead — `events` does, because its
 * BullMQ `backoffStrategy` was not geometric.
 */
export function retryBackoffMs(
  def: JobDefinition,
  attemptsMade: number,
  random: () => number = Math.random
): number {
  if (def.backoffMs) return def.backoffMs(attemptsMade, random)
  const base = def.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS
  const delay = base * Math.pow(2, Math.max(0, attemptsMade - 1))
  // Jobs that fail together (a database restart fails every running job at
  // once) would otherwise retry together and meet the same overload. Each
  // retry lands somewhere in [delay, 1.5 x delay): never sooner than the curve.
  return Math.floor(delay * (1 + random() / 2))
}

/**
 * Per-queue, per-status retention windows for the pruner.
 *
 * Built from the definitions rather than kept as a second list, so a queue
 * cannot exist whose rows nothing prunes.
 */
export function retentionOverrides(): Record<string, { succeeded?: number; failed?: number }> {
  const out: Record<string, { succeeded?: number; failed?: number }> = {}
  for (const def of jobDefinitions()) {
    if (def.retentionMs === undefined && def.failedRetentionMs === undefined) continue
    out[def.name] = {
      succeeded: def.retentionMs,
      failed: def.failedRetentionMs ?? def.retentionMs,
    }
  }
  return out
}
