/**
 * Run one background sweep now through the test-only endpoint
 * (/api/e2e/sweep, src/lib/server/e2e-harness/sweeps.ts), optionally as of a
 * later time, so SLA, snooze and workflow timers need no real wait.
 *
 *   await runSweep(request, 'snooze-sweep', { asOf: minutesFromNow(61) })
 *
 * Sweeps with an "as of" clock: sla-breach-sweep, snooze-sweep, workflow-sweep,
 * workflow-wait (promotes delayed workflow jobs due by then). Wall clock only:
 * email-log-retention, workflow-retention, spam-retention, anon-sweep,
 * status-maintenance, status-notify.
 * email-log-retention, workflow-retention, spam-retention, anon-sweep,
 * segment-evaluation (every scheduled dynamic segment, once).
 * summary-sweep (feedback post summaries), merge-sweep (duplicate checks).
 * email-log-retention, workflow-retention, spam-retention, anon-sweep,
 * summary-sweep (feedback post summaries), merge-sweep (duplicate checks).
 * workflow-wait (promotes delayed workflow jobs due by then), changelog-publish
 * (promotes delayed changelog-publish--<id> announcement jobs due by then). Wall clock only:
 * email-log-retention, workflow-retention, spam-retention, anon-sweep,
 * changelog-notify (the reconciler that announces live, unannounced entries).
 * post-status-notice (scoped to one post id: promotes that post's held status
 * notice, a roadmap drag's or portal team action's, due by then).
 * status-escalation (scoped to one monitor downtime id: posts it as the
 * escalation sweep would at that time), status-heartbeat (wall clock only:
 * confirms Down for every overdue heartbeat).
 */
import { expect, type APIRequestContext } from '@playwright/test'
import { recoveryHeaders } from './env'

export type SweepName =
  | 'sla-breach-sweep'
  | 'snooze-sweep'
  | 'workflow-sweep'
  | 'workflow-wait'
  | 'email-log-retention'
  | 'workflow-retention'
  | 'spam-retention'
  | 'anon-sweep'
  | 'status-maintenance'
  | 'status-maintenance-windows'
  | 'status-notify'
  | 'segment-evaluation'
  | 'summary-sweep'
  | 'merge-sweep'
  | 'changelog-notify'
  | 'changelog-publish'
  | 'post-status-notice'
  | 'status-escalation'
  | 'status-heartbeat'

export interface SweepRun {
  ok: true
  job: SweepName
  asOf: string
  result: Record<string, unknown>
}

export async function runSweep(
  request: APIRequestContext,
  job: SweepName,
  opts: { asOf?: Date; scope?: string } = {}
): Promise<SweepRun> {
  const res = await request.post('/api/e2e/sweep', {
    headers: recoveryHeaders(),
    data: {
      job,
      ...(opts.asOf ? { asOf: opts.asOf.toISOString() } : {}),
      ...(opts.scope ? { scope: opts.scope } : {}),
    },
  })
  expect(res.status(), `sweep ${job}: ${await res.text()}`).toBe(200)
  return (await res.json()) as SweepRun
}

export function minutesFromNow(minutes: number): Date {
  return new Date(Date.now() + minutes * 60_000)
}
