/** Real monitor transitions and the workflow dispatch they start. */
import { expect, vi } from 'vitest'
import {
  createId,
  type PrincipalId,
  type StatusComponentId,
  type StatusGroupDraftId,
  type UserId,
} from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  inAppNotifications,
  principal,
  sql,
  statusComponentGroups,
  statusComponents,
  statusGroupDrafts,
  user,
  workflowRunEvents,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import type { EventData } from '@/lib/server/events/types'
import { claimById } from '@/lib/server/jobs/job-queue'
import { toLegacyEvent } from '@/lib/server/events/to-legacy-event'
import {
  addMonitor,
  beginPostTest,
  eventsOfType,
  goDown,
  URL_B,
} from '../../status/__tests__/status-monitor-post-harness'
import { startCheckpoint } from '../workflow-checkpoint'
import { recoverJobRun } from '../workflow-recovery'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
export const EMAIL_CAP = 10
vi.mock('@/lib/server/domains/settings/settings.status', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.status')>()),
  getStatusSettings: async () => ({ emailsDisabled: false, autoPostEmailsPerDay: EMAIL_CAP }),
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))
// The unattended post's fresh check and source reads come from the harness's
// doubles, the way the escalation sweep's tests run it.
vi.mock('@/lib/server/domains/status/status.monitor-requested-post', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('@/lib/server/domains/status/status.monitor-requested-post')
    >()
  return {
    ...actual,
    // Read at call time: the harness imports this module too.
    postDowntimeUnattended: async (
      ...[id, options]: Parameters<typeof actual.postDowntimeUnattended>
    ) => {
      const { deps } = await import('../../status/__tests__/status-monitor-post-harness')
      return actual.postDowntimeUnattended(id, { ...deps, ...options })
    },
  }
})

export const diagnosis = {
  type: 'add_status_incident_update',
  status: 'identified',
  body: 'We found the cause.',
  notifySubscribers: true,
}

export let teammate: PrincipalId
export let monitor: StatusComponentId

export async function beginWorkflowTest() {
  await beginPostTest()
  monitor = await addMonitor()
  const userId = createId('user') as UserId
  teammate = createId('principal') as PrincipalId
  await testDb
    .insert(user)
    .values({ id: userId, name: 'Robin', email: `robin-${teammate}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: teammate, userId, role: 'admin', type: 'user', createdAt: new Date() })
}

/** An event row as the workflow dispatch job receives it (the relay's toLegacyEvent). */
export function delivered(row: Awaited<ReturnType<typeof eventsOfType>>[number]): EventData {
  return toLegacyEvent({
    eventId: row.eventId,
    type: row.type,
    occurredAt: row.occurredAt,
    actorType: row.actorType,
    actorId: row.actorId ?? undefined,
    payload: row.payload,
    context: row.context,
  } as unknown as Parameters<typeof toLegacyEvent>[0])
}

/** The newest event of a type, as delivered. */
export async function lastEvent(type: string): Promise<EventData> {
  const row = (await eventsOfType(type)).at(-1)
  expect(row).toBeDefined()
  return delivered(row!)
}

export async function addStatusWorkflow(
  triggerType: string,
  actions: Record<string, unknown>[],
  status: Record<string, unknown> = {}
) {
  const nodes = [
    { id: 'trigger', type: 'trigger' },
    ...actions.map((action, i) => ({ id: `step${i}`, type: 'action', action })),
  ]
  const edges = nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id }))
  const [row] = await testDb
    .insert(workflows)
    .values({
      name: `Status ${triggerType}`,
      class: 'background',
      status: 'live',
      triggerType,
      triggerSettings: Object.keys(status).length ? { status } : {},
      graph: { nodes, edges },
    })
    .returning({ id: workflows.id })
  return row.id
}

export async function runsOf(workflowId: string) {
  return testDb
    .select()
    .from(workflowRuns)
    .where(eq(workflowRuns.workflowId, workflowId as never))
}

export async function runEventKinds(runId: string) {
  const rows = await testDb
    .select({ kind: workflowRunEvents.kind })
    .from(workflowRunEvents)
    .where(eq(workflowRunEvents.runId, runId as never))
  return rows.map((r) => r.kind)
}

export async function bellsFor(principalId: PrincipalId) {
  return testDb
    .select()
    .from(inAppNotifications)
    .where(eq(inAppNotifications.principalId, principalId))
}

export async function groupMonitors() {
  const [row] = await testDb.insert(statusComponentGroups).values({ name: 'Payments' }).returning()
  await testDb
    .update(statusComponents)
    .set({ groupId: row.id })
    .where(eq(statusComponents.id, monitor))
  return addMonitor({ groupId: row.id, name: 'Cards', checkConfig: { url: URL_B } })
}

// The checkpoint written by a worker that started Post but never saved its result.
export async function interruptedPost(group = false, continueWith?: Record<string, unknown>[]) {
  const other = group ? await groupMonitors() : undefined
  if (other) await goDown(other)
  const dt = await goDown(monitor)
  const event = await lastEvent('status.monitor_down')
  const id = await addStatusWorkflow('status.monitor_down', [
    { type: 'post_status_incident' },
    ...(continueWith ?? [{ type: 'notify_team', principalIds: [teammate] }]),
  ])
  const [workflow] = await testDb.select().from(workflows).where(eq(workflows.id, id))
  const jobId = crypto.randomUUID()
  await testDb.execute(sql`INSERT INTO job_queue (job_id, queue, status, attempts, max_attempts)
    VALUES (${jobId}, 'workflow-dispatch', 'pending', 1, 3)`)
  const job = (await claimById(jobId, 30_000))!
  const [run] = await testDb
    .insert(workflowRuns)
    .values({
      workflowId: id,
      state: 'running',
      graph: workflow.graph,
      cursor: {
        ...(continueWith ? { onActionFailure: 'continue' } : {}),
        checkpoint: { ...startCheckpoint(job.id).checkpoint, inFlight: 'post_status_incident' },
      },
    })
    .returning()
  return { dt, run, event, other, recover: () => recoverJobRun(job, run.id, event) }
}

export async function draftOf(id: StatusGroupDraftId) {
  const [draft] = await testDb.select().from(statusGroupDrafts).where(eq(statusGroupDrafts.id, id))
  return draft
}
