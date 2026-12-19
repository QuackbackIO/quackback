/** Let the prober keep checking while the workflow worker is blocked on the
 * rules. The real triggers, updates and announcements all use the local app. */
import { fromUuid, toUuid } from '@quackback/ids'
import {
  createMonitor,
  deleteMadeMonitors,
  downtimesOf,
  waitForOpenDowntime,
  waitForState,
} from '../../product/monitors'
import { incidentUpdates, must, publicSnapshot } from '../../product/status'
import { withWorkflows } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { monitorTarget } from '../../support/monitor-target-client'
import { RecoveryApp } from '../../support/recovery-app'
import { incidentRule, reasons } from '../../support/status-workflows'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(async () => {
  await app.setup()
  await patchSettings({
    feature_flags: { statusPage: true },
    metadata: { 'statusSettings.enabled': true, 'statusSettings.emailsDisabled': true },
  })
})
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

async function dispatch(downtimeId: string, finished = false) {
  await pollFor(
    'monitor dispatch ' + (finished ? 'completed' : 'created'),
    async () => {
      const [job] = await supportDb()`SELECT status FROM job_queue
      WHERE queue='workflow-dispatch' AND payload->'event'->>'type'='status.monitor_down'
       AND payload->'event'->'data'->>'downtimeId'=${downtimeId}`
      return job && (!finished || job.status === 'succeeded') ? true : null
    },
    { timeoutMs: 40000 }
  )
}

test('monitor publication respects a teammate’s post, latest draft, recovery and snooze', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  test.setTimeout(150_000)
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    const monitors = await Promise.all(
      ['payments', 'uploads', 'search', 'downloads'].map((name) =>
        createMonitor(admin, marker + name, {
          name,
          downAlertRecipients: [],
          upAlertRecipients: [],
        })
      )
    )
    // RecoveryApp deliberately kills the previous prober. Its 30-second
    // lease can outlive the process, then the next probe still needs to run.
    await Promise.all(monitors.map((m) => waitForState(admin, m.id, 'up', 65_000)))
    const manual = 'Our team is investigating. The cause is still unknown.'
    const edited = 'We are checking a storage issue.'
    const diagnosis = 'We found the cause and are working on a fix.'
    const update = {
      type: 'add_status_incident_update',
      status: 'identified',
      body: diagnosis,
      notifySubscribers: false,
    }
    const post = { type: 'post_status_incident' }
    const actions = [[update], [post, update], [post], [post]]
    const rules = monitors.map((m, i) => incidentRule(m.id, actions[i], 'status.monitor_down'))
    await withWorkflows(rules, async (ids) => {
      const gate = await supportDb().reserve()
      let down: Awaited<ReturnType<typeof waitForOpenDowntime>>[]
      try {
        await gate`BEGIN`
        await gate`SET LOCAL idle_in_transaction_session_timeout='75s'`
        for (const id of ids) await gate`SELECT id FROM workflows WHERE id=${toUuid(id)} FOR UPDATE`
        await Promise.all(monitors.map((m) => monitorTarget.script(m.key, { status: 503 })))
        down = await Promise.all(monitors.map((m) => waitForOpenDowntime(m.id)))
        await Promise.all(down.map((d) => dispatch(d.id)))
        await monitorTarget.script(monitors[2].key, {})
        await must(admin, 'updateStatusDowntimeDraftFn', {
          id: down[0].id,
          title: 'Card payments delayed',
          body: manual,
        })
        await must(admin, 'postStatusDowntimeFn', { id: down[0].id, notifySubscribers: false })
        await must(admin, 'updateStatusDowntimeDraftFn', {
          id: down[1].id,
          title: 'Uploads delayed',
          body: edited,
        })
        await must(admin, 'snoozeStatusDowntimeFn', {
          id: down[3].id,
          until: new Date(Date.now() + 30 * 60000).toISOString(),
        })
        await waitForState(admin, monitors[2].id, 'up')
      } finally {
        await gate`ROLLBACK`
        gate.release()
      }
      await Promise.all(down.map((d) => dispatch(d.id, true)))
      const [teammate, workflow, recovered, held] = await Promise.all(
        monitors.map(async (m) => (await downtimesOf(m.id))[0])
      )
      expect(recovered.ended_at).toBeTruthy()
      expect(recovered.incident_id).toBeNull()
      expect(held.incident_id).toBeNull()
      const manualId = fromUuid('status_incident', teammate.incident_id!)
      const autoId = fromUuid('status_incident', workflow.incident_id!)
      const visible = (await publicSnapshot(request)).activeIncidents
      expect(visible).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: manualId, title: 'Card payments delayed' }),
          expect.objectContaining({ id: autoId, title: 'Uploads delayed' }),
        ])
      )
      expect((await incidentUpdates(autoId)).map((u) => u.body)).toEqual([edited, diagnosis])
      expect(await reasons(ids[1])).toEqual(['started', 'completed'])
      expect.soft((await incidentUpdates(manualId)).map((u) => u.body)).toEqual([manual])
      expect.soft(await reasons(ids[0])).toContain('status_skipped:incident_changed')
    })
  } finally {
    await deleteMadeMonitors(admin)
    await admin.dispose()
  }
})
