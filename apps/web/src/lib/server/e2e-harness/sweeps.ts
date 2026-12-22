/**
 * The e2e sweep runner: run one background sweep now, optionally "as of" a
 * later instant, so a test of an SLA breach, a snooze wake or a workflow timer
 * does not wait for the wall clock.
 *
 * Reached only through `/api/e2e/sweep`, behind the harness gate
 * (`./gate.ts`). The allow-list below is the whole surface: a name that is not
 * in it is refused, and so is an `asOf` for a sweep that cannot honour one
 * (rather than silently running it at the wall clock).
 *
 * The sweeps are called directly, not through the queue: the cron gate
 * (`cronEnabled`) and the lease machinery are the queue's business, and a test
 * that asks for a pass wants the pass. `workflow-wait` is the exception: its
 * timers are delayed queue rows, so "as of" means promoting every row due by
 * then to run now and waking the worker, which then runs them for real.
 */
import { sql } from 'drizzle-orm'
import type { StatusMonitorDowntimeId } from '@quackback/ids'
import { db } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'e2e-sweep-runner' })

interface SweepEntry {
  /** Whether the sweep can run against a clock other than the wall clock. */
  asOf: boolean
  /**
   * The sweep acts on one entity only, named by `scope` (an id), so parallel
   * tests never fire each other's timers. Required when set.
   */
  scoped?: boolean
  run: (at: Date, scope?: string) => Promise<Record<string, unknown>>
}

const SWEEPS: Record<string, SweepEntry> = {
  'sla-breach-sweep': {
    asOf: true,
    run: async (at) => {
      const { runSlaBreachSweepAt } =
        await import('@/lib/server/domains/sla/sla-breach-sweep-queue')
      return runSlaBreachSweepAt(at)
    },
  },
  'snooze-sweep': {
    asOf: true,
    run: async (at) => {
      const { runSnoozeSweepAt } =
        await import('@/lib/server/domains/conversation/snooze-sweep-queue')
      return runSnoozeSweepAt(at)
    },
  },
  'workflow-sweep': {
    asOf: true,
    run: async (at) => {
      const { runWorkflowSweepAt } =
        await import('@/lib/server/domains/workflows/workflow-sweep-queue')
      const silence = await runWorkflowSweepAt(at)
      // One public warning can leave private timers for shorter leads.
      // Advance their queue clock as we do for workflow waits.
      await promoteDueJobs('workflow-sla-warning', at)
      return { silence }
    },
  },
  'workflow-wait': {
    asOf: true,
    run: (at) => promoteDueJobs('workflow-wait', at),
  },
  // The welcome and day-two setup emails are queued rows (the nudge 48 hours
  // out), promoted like workflow-wait so the worker sends them now.
  'onboarding-email': {
    asOf: true,
    run: (at) => promoteDueJobs('onboarding-email', at),
  },
  'changelog-notify': {
    asOf: false,
    run: async () => {
      const { reconcileChangelogNotifications } =
        await import('@/lib/server/domains/changelog/changelog.service')
      return { announced: await reconcileChangelogNotifications() }
    },
  },
  // A scheduled changelog entry's announcement is a delayed `events` job
  // named changelog-publish--<entry id>; promote only those, never the rest
  // of the events queue.
  'changelog-publish': {
    asOf: true,
    run: (at) => promoteDueJobs('events', at, 'changelog-publish--'),
  },
  // A held status notice (a roadmap drag, a portal team action) is a delayed
  // `events` job named post-status-notice--<post id>--<token>; promote only
  // the named post's, so another test's held notice keeps its own clock.
  'post-status-notice': {
    asOf: true,
    scoped: true,
    run: (at, scope) => promoteDueJobs('events', at, `post-status-notice--${scope}--`),
  },
  'email-log-retention': {
    asOf: false,
    run: async () => {
      const { runEmailLogRetention } = await import('@/lib/server/email/email-log.retention')
      await runEmailLogRetention()
      return {}
    },
  },
  'workflow-retention': {
    asOf: false,
    run: async () => {
      const { runWorkflowRetention } =
        await import('@/lib/server/domains/workflows/workflow-retention-queue')
      await runWorkflowRetention()
      return {}
    },
  },
  'spam-retention': {
    asOf: false,
    run: async () => {
      const { runSpamRetention } =
        await import('@/lib/server/domains/conversation/spam-retention-queue')
      await runSpamRetention()
      return {}
    },
  },
  // The hourly analytics refresh: the materialized daily stats and the
  // visitor rollup the Analytics page reads.
  'analytics-refresh': {
    asOf: false,
    run: async () => {
      const { runAnalyticsRefresh } = await import('@/lib/server/domains/analytics/analytics-queue')
      await runAnalyticsRefresh()
      return {}
    },
  },
  'anon-sweep': {
    asOf: false,
    run: async () => {
      const { runAnonSweep } = await import('@/lib/server/domains/principals/anon-sweep-queue')
      await runAnonSweep()
      return {}
    },
  },
  // Maintenance windows whose start or end has passed (the scheduler's
  // safety net). Its handlers read the wall clock, so a test backdates its
  // own window's scheduled_*_at instead of passing asOf.
  'status-maintenance': {
    asOf: false,
    run: async () => {
      const { reconcileMaintenanceWindows } =
        await import('@/lib/server/domains/status/status.maintenance')
      return reconcileMaintenanceWindows()
    },
  },
  // One monitor's Not posted incident at its posting time: the escalation
  // sweep's work for that one downtime (scope: its id), as of `asOf`, so a
  // test sees the post at `post_at` or a Snooze's end without the wait and
  // never posts another test's incident. The guard's fresh check still probes
  // the target now.
  'status-escalation': {
    asOf: true,
    scoped: true,
    run: async (at, scope) => {
      const { autoPostDowntime } =
        await import('@/lib/server/domains/status/status.monitor-escalation')
      return { outcome: await autoPostDowntime(scope as StatusMonitorDowntimeId, at) }
    },
  },
  // Heartbeats whose ping is overdue, at the wall clock: a test backdates its
  // own monitor's last ping rather than passing asOf, since ingest liveness is
  // judged at the same clock.
  'status-heartbeat': {
    asOf: false,
    run: async () => {
      const { runHeartbeatSweep } = await import('@/lib/server/domains/status/status.heartbeat')
      return { ...(await runHeartbeatSweep()) }
    },
  },
  // Maintenance windows whose occurrence ended move on, and Downs a window
  // held back open once nothing holds them.
  'status-maintenance-windows': {
    asOf: true,
    run: async (at) => {
      const { runMaintenanceWindowSweep } =
        await import('@/lib/server/domains/status/status.maintenance-occurrences')
      return runMaintenanceWindowSweep(at)
    },
  },
  // Live incidents and windows whose publish email was never claimed.
  'status-notify': {
    asOf: false,
    run: async () => {
      const { reconcileStatusNotifications } =
        await import('@/lib/server/domains/status/status.service')
      return { notified: await reconcileStatusNotifications() }
    },
  },
  // One pass of the segment-evaluation queue: every dynamic segment the
  // scheduler would schedule now (enabled, parseable pattern), each run
  // through the queue's own handler. Segments it leaves out are not run.
  'segment-evaluation': {
    asOf: false,
    run: async () => {
      const { segmentEvaluationSchedules, runSegmentEvaluation } =
        await import('@/lib/server/events/segment-scheduler')
      const evaluated: string[] = []
      const failed: Array<{ segmentId: string; error: string }> = []
      for (const schedule of await segmentEvaluationSchedules()) {
        const segmentId = String((schedule.payload as { segmentId: string }).segmentId)
        try {
          // The handler reads only the payload of the job it is given.
          const job = { payload: { segmentId } } as unknown as Parameters<
            typeof runSegmentEvaluation
          >[0]
          await runSegmentEvaluation(job)
          evaluated.push(segmentId)
        } catch (err) {
          failed.push({ segmentId, error: err instanceof Error ? err.message : String(err) })
        }
      }
      return { evaluated, failed }
    },
  },
  // Feedback: refresh missing and stale post summaries (the hourly cron's pass).
  'summary-sweep': {
    asOf: false,
    run: async () => {
      const { refreshStaleSummaries } = await import('@/lib/server/domains/summary/summary.service')
      await refreshStaleSummaries()
      return {}
    },
  },
  // Feedback: check posts with an embedding and no recent duplicate check.
  'merge-sweep': {
    asOf: false,
    run: async () => {
      const { sweepMergeSuggestions } =
        await import('@/lib/server/domains/merge-suggestions/merge-check.service')
      await sweepMergeSuggestions()
      return {}
    },
  },
}

/** The sweeps the runner accepts, for the refusal message and the tests. */
export const E2E_SWEEP_NAMES: readonly string[] = Object.keys(SWEEPS)

/**
 * Make every pending row of `queue` that is due by `at` due now, then wake the
 * worker so it claims them at once instead of at its next poll. With
 * `jobIdPrefix`, only rows whose job id (the dedupe key a delayed job is
 * scheduled under) starts with it.
 */
async function promoteDueJobs(
  queue: string,
  at: Date,
  jobIdPrefix = ''
): Promise<Record<string, unknown>> {
  const result = await db.execute(sql`
    UPDATE job_queue SET run_at = now(), updated_at = now()
    WHERE queue = ${queue} AND status = 'pending' AND run_at <= ${at.toISOString()}::timestamptz
      AND starts_with(coalesce(dedupe_key, ''), ${jobIdPrefix})
    RETURNING job_id, workspace_key
  `)
  const rows = getExecuteRows<{ job_id: string; workspace_key: string | null }>(result)
  if (rows.length > 0) {
    const { wakeWorkspace } = await import('@/lib/server/jobs')
    const byWorkspace = new Map<string, string[]>()
    for (const row of rows) {
      const key = row.workspace_key ?? ''
      byWorkspace.set(key, [...(byWorkspace.get(key) ?? []), row.job_id])
    }
    for (const [key, ids] of byWorkspace) await wakeWorkspace(key, ids)
  }
  return { promoted: rows.length }
}

export type E2eSweepRequest = { job: string; asOf?: string; scope?: string }

export type E2eSweepResult =
  | { ok: true; job: string; asOf: string; result: Record<string, unknown> }
  | { ok: false; status: 400; error: string }

/** Validate a request body and run the sweep it names. */
export async function runE2eSweep(body: unknown): Promise<E2eSweepResult> {
  const input = (body ?? {}) as { job?: unknown; asOf?: unknown; scope?: unknown }
  const job = typeof input.job === 'string' ? input.job : ''
  const entry = Object.hasOwn(SWEEPS, job) ? SWEEPS[job] : undefined
  if (!entry) {
    return {
      ok: false,
      status: 400,
      error: `Unknown sweep "${job}". Known: ${E2E_SWEEP_NAMES.join(', ')}`,
    }
  }

  let at = new Date()
  if (input.asOf !== undefined && input.asOf !== null) {
    if (!entry.asOf) {
      return { ok: false, status: 400, error: `Sweep "${job}" cannot run as of another time` }
    }
    const parsed = typeof input.asOf === 'string' ? new Date(input.asOf) : new Date(NaN)
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, status: 400, error: 'asOf must be an ISO-8601 timestamp' }
    }
    at = parsed
  }

  let scope: string | undefined
  if (entry.scoped) {
    if (typeof input.scope !== 'string' || !/^[a-z_]+_[0-9a-z]+$/.test(input.scope)) {
      return { ok: false, status: 400, error: `Sweep "${job}" needs a scope: the id it acts on` }
    }
    scope = input.scope
  } else if (input.scope !== undefined && input.scope !== null) {
    return { ok: false, status: 400, error: `Sweep "${job}" takes no scope` }
  }

  log.info({ job, as_of: at.toISOString(), scope }, 'e2e sweep run')
  const result = await entry.run(at, scope)
  return { ok: true, job, asOf: at.toISOString(), result }
}
