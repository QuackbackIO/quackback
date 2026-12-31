/**
 * The production worker dispatches these independently of conversations.
 * Verify recovery against the page a subscriber would actually read.
 */
import { toUuid } from '@quackback/ids'
import type { APIRequestContext } from '@playwright/test'
import {
  createIncident,
  createService,
  deleteMadeIncidents,
  incidentUpdates,
  must,
} from '../../product/status'
import {
  runEventKinds,
  setWorkflowStatus,
  withWorkflows,
  type WorkflowSpec,
} from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { SUPPORT_RUN_DIR } from '../../support/env'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { RecoveryApp } from '../../support/recovery-app'
import { personApi } from '../../support/server-fns'
import { mintSupportSessions, seedSupportPeople } from '../../utils/db-helpers'

const app = new RecoveryApp()
let admin: APIRequestContext

test.beforeAll(async ({ playwright }) => {
  await app.setup()
  await patchSettings({
    feature_flags: { statusPage: true },
    metadata: { 'statusSettings.enabled': true },
  })
  mintSupportSessions(SUPPORT_RUN_DIR, seedSupportPeople())
  admin = await personApi(playwright, 'admin')
})

test.afterAll(async () => {
  try {
    await admin?.dispose()
  } finally {
    await app.teardown()
  }
})

function update(service: string, body: string, status: 'identified' | 'monitoring'): WorkflowSpec {
  return {
    name: body,
    live: true,
    class: 'background',
    triggerType: 'status.incident_posted',
    triggerSettings: { status: { monitorIds: [service] } },
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        {
          id: 'post',
          type: 'action',
          action: { type: 'add_status_incident_update', status, body, notifySubscribers: false },
        },
      ],
      edges: [{ from: 'trigger', to: 'post' }],
    },
  }
}

async function dispatch(incident: string, status: 'running' | 'succeeded') {
  return pollFor(
    'incident dispatch to be ' + status,
    async () => {
      const [job] = await supportDb()<{ job_id: string; attempts: number }[]>`
      SELECT job_id, attempts FROM job_queue WHERE queue = 'workflow-dispatch' AND status = ${status}
      AND payload->'event'->>'type' = 'status.incident_created'
      AND payload->'event'->'data'->'incident'->>'id' = ${incident}`
      return job
    },
    { timeoutMs: 15_000 }
  )
}

function runs(workflow: string) {
  return supportDb()<{ id: string; state: string; conversation_id: string | null }[]>`
    SELECT id, state, conversation_id FROM workflow_runs
    WHERE workflow_id = ${toUuid(workflow as `workflow_${string}`)}`
}

for (const fault of ['lost acknowledgement', 'crash before a second workflow starts'] as const) {
  test(`public incident updates survive a ${fault} without duplicates`, async ({
    request,
    marker,
    page,
  }) => {
    await app.start(request)
    const service = await createService(admin, marker)
    try {
      const initial = 'Investigating delays ' + marker
      const first = 'Queue backlog identified ' + marker
      const second = 'Monitoring recovery ' + marker
      const interrupted = fault === 'crash before a second workflow starts'
      const sql = supportDb()
      const original = [update(service.id, first, 'identified')]
      if (interrupted) original.push(update(service.id, second, 'monitoring'))
      const late = { ...update(service.id, 'Unrelated ' + marker, 'monitoring'), live: false }
      await withWorkflows([...original, late], async (ids) => {
        const lateId = ids[original.length]
        const { incident, job } = await sql.begin(async (tx) => {
          if (interrupted) {
            // Block only the second run's foreign key check. Its sibling can
            // still commit both its public update and its completion event.
            await tx`SELECT id FROM workflows WHERE id = ${toUuid(ids[1] as `workflow_${string}`)} FOR UPDATE`
          }
          const incident = await createIncident(admin, {
            title: marker,
            body: initial,
            services: [[service.id, 'partial_outage']],
            notifySubscribers: false,
          })
          const job = await dispatch(incident.id, interrupted ? 'running' : 'succeeded')
          expect(job.attempts).toBe(1)
          await expect
            .poll(async () => {
              const [run] = await runs(ids[0])
              return run && runEventKinds(run.id)
            })
            .toEqual(['started', 'completed'])
          await app.crash()
          return { incident, job }
        })

        expect((await incidentUpdates(incident.id)).map((u) => u.body)).toEqual([initial, first])
        if (interrupted) expect(await runs(ids[1])).toHaveLength(0)
        // Recreate a lost acknowledgement only for the completed dispatch.
        // For the real crash, just advance the in-flight lease deadline.
        const expired = interrupted
          ? await sql`UPDATE job_queue SET locked_until = now() - interval '1 minute'
              WHERE job_id = ${job.job_id} AND status = 'running' RETURNING id`
          : await sql`UPDATE job_queue SET status = 'running', lease_token = gen_random_uuid(),
              locked_until = now() - interval '1 minute', finished_at = NULL
              WHERE job_id = ${job.job_id} AND status = 'succeeded' AND attempts = 1 RETURNING id`
        expect(expired).toHaveLength(1)
        setWorkflowStatus(lateId, 'live')
        await app.start(request)
        expect(await dispatch(incident.id, 'succeeded')).toEqual({
          job_id: job.job_id,
          attempts: 2,
        })
        expect(await runs(lateId)).toHaveLength(0)
        for (const id of ids.slice(0, original.length)) {
          const completed = await runs(id)
          expect(completed).toMatchObject([{ state: 'done', conversation_id: null }])
          expect(await runEventKinds(completed[0].id)).toEqual(['started', 'completed'])
        }
        const timeline = interrupted ? [initial, first, second] : [initial, first]
        const updates = await incidentUpdates(incident.id)
        expect(updates.map((u) => u.body)).toEqual(timeline)
        expect(updates.map((u) => u.status)).toEqual(
          interrupted
            ? ['investigating', 'identified', 'monitoring']
            : ['investigating', 'identified']
        )
        expect(updates.every((u) => u.notified_at === null)).toBe(true)
        await page.goto(`/status/${incident.id}`)
        await expect(page.getByText(late.name, { exact: true })).toHaveCount(0)
        for (const body of timeline) {
          const entry = page.getByText(body, { exact: true })
          await expect(entry).toHaveCount(1)
          await expect(entry).toBeVisible()
        }
      })
    } finally {
      await app.start(request)
      await deleteMadeIncidents(admin)
      await must(admin, 'deleteStatusComponentFn', { id: service.id })
    }
  })
}
