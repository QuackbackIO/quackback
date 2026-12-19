/**
 * The production worker dispatches these independently of conversations.
 * Verify recovery against the page a subscriber would actually read.
 */
import { fromUuid, toUuid, type StatusIncidentId } from '@quackback/ids'
import {
  createIncident,
  createService,
  deleteMadeIncidents,
  incidentUpdates,
  must,
} from '../../product/status'
import { runEventKinds, setWorkflowStatus, withWorkflows } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { RecoveryApp } from '../../support/recovery-app'
import { incidentRule } from '../../support/status-workflows'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(async () => {
  await app.setup()
  await patchSettings({
    feature_flags: { statusPage: true },
    metadata: { 'statusSettings.enabled': true },
  })
})
test.afterAll(() => app.teardown())

function update(service: string, body: string, status: 'identified' | 'monitoring') {
  return {
    ...incidentRule(service, [
      { type: 'add_status_incident_update', status, body, notifySubscribers: false },
    ]),
    name: body,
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

for (const saved of ['current', 'previous', 'both', 'changed', 'conflict', 'missing'] as const) {
  test(`resume the exact published incident update after a restart (${saved})`, async ({
    request,
    marker,
    page,
    playwright,
    newTeammate,
  }) => {
    await app.start(request)
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const service = await createService(admin, marker)
    try {
      const initial = 'Investigating delays ' + marker
      const first = 'Queue backlog identified ' + marker
      const second = 'Monitoring recovery ' + marker
      const sql = supportDb()
      const original = [update(service.id, first, 'identified')]
      original.push(update(service.id, second, 'monitoring'))
      const late = {
        ...update(service.id, 'Unrelated ' + marker, 'monitoring'),
        live: false,
      }
      await withWorkflows([...original, late], async (ids) => {
        const lateId = ids[original.length]
        const { incident, job } = await sql.begin(async (tx) => {
          // Block only the second run's foreign key check. Its sibling can
          // still commit both its public update and its completion event.
          await tx`SELECT id FROM workflows WHERE id = ${toUuid(ids[1] as `workflow_${string}`)} FOR UPDATE`
          const incident = await createIncident(admin, {
            title: marker,
            body: initial,
            services: [[service.id, 'partial_outage']],
            notifySubscribers: false,
          })
          const job = await dispatch(incident.id, 'running')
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
        expect(await runs(ids[1])).toHaveLength(0)
        // Advance only the in-flight job lease. Keep the committed update.
        const expired = await sql`UPDATE job_queue SET locked_until = now() - interval '1 minute'
              WHERE job_id = ${job.job_id} AND status = 'running' RETURNING id`
        expect(expired).toHaveLength(1)
        const [row] =
          await sql`SELECT payload#>>'{progress,incidentUpdateId}' AS current FROM job_queue WHERE job_id=${job.job_id}`
        const timeline =
          await sql`SELECT id FROM status_incident_updates WHERE incident_id=${toUuid(incident.id as StatusIncidentId)}
          ORDER BY created_at,id`
        expect(timeline).toHaveLength(2)
        const previous = fromUuid('status_update', timeline[0].id)
        const latest = fromUuid('status_update', timeline[1].id)
        expect(row.current).toBe(latest)
        // Older dispatchers stored the same committed update under statusUpdateId.
        if (saved !== 'current') {
          const keys: Record<string, string> = {}
          if (saved !== 'missing')
            keys.statusUpdateId = ['changed', 'conflict'].includes(saved) ? previous : latest
          if (saved === 'conflict' || saved === 'both') keys.incidentUpdateId = latest
          await sql`UPDATE job_queue SET payload=jsonb_set(payload,'{progress}',
             ((payload->'progress') - 'incidentUpdateId') || ${sql.json(keys)}::jsonb)
           WHERE job_id=${job.job_id}`
        }
        setWorkflowStatus(lateId, 'live')
        await app.start(request)
        expect(await dispatch(incident.id, 'succeeded')).toEqual({
          job_id: job.job_id,
          attempts: 2,
        })
        expect(await runs(lateId)).toHaveLength(0)
        const advances = ['previous', 'current', 'both'].includes(saved)
        const expected = [initial, first, ...(advances ? [second] : [])]
        const updates = await incidentUpdates(incident.id)
        expect.soft(updates.map((u) => u.body)).toEqual(expected)
        expect(updates.every((u) => u.notified_at === null)).toBe(true)
        if (advances) {
          // A third rule or a retry must see the latest publication under
          // every key this job already carried, even after acknowledgement.
          const [receipt] = await sql`SELECT
            payload#>>'{progress,incidentUpdateId}' AS current,
            payload#>>'{progress,statusUpdateId}' AS previous
            FROM job_queue WHERE job_id=${job.job_id}`
          const [last] = await sql`SELECT id FROM status_incident_updates
            WHERE incident_id=${toUuid(incident.id as StatusIncidentId)}
            ORDER BY created_at DESC,id DESC LIMIT 1`
          const reference = fromUuid('status_update', last.id)
          expect.soft(receipt.current).toBe(reference)
          if (saved !== 'current') expect.soft(receipt.previous).toBe(reference)
        }
        const runsAfter = await runs(ids[1])
        expect(runsAfter).toMatchObject([{ state: 'done', conversation_id: null }])
        const reason =
          saved === 'conflict'
            ? 'status_skipped:conflicting_publication'
            : 'status_skipped:incident_changed'
        expect
          .soft(await runEventKinds(runsAfter[0].id))
          .toEqual(['started', ...(advances ? [] : [reason]), 'completed'])
        await page.goto(`/status/${incident.id}`)
        await expect(page.getByText(first, { exact: true })).toBeVisible()
        await expect(page.getByText(second, { exact: true })).toHaveCount(advances ? 1 : 0)
      })
    } finally {
      await app.start(request)
      await deleteMadeIncidents(admin)
      await must(admin, 'deleteStatusComponentFn', { id: service.id })
      await admin.dispose()
    }
  })
}
