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
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { monitorTarget } from '../../support/monitor-target-client'
import { RecoveryApp } from '../../support/recovery-app'
import { incidentRule, reasons, replay } from '../../support/status-workflows'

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
    const recovery = 'The fix is in place. We are monitoring uploads.'
    const monitoring = { ...update, status: 'monitoring', body: recovery }
    const actions = [[update], [post, update, monitoring], [post], [post]]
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
          expect.objectContaining({ id: autoId, title: 'Uploads delayed', status: 'monitoring' }),
        ])
      )
      const timeline = await incidentUpdates(autoId)
      expect(timeline.map((u) => u.body)).toEqual([edited, diagnosis, recovery])
      expect(timeline.map((u) => u.status)).toEqual(['investigating', 'identified', 'monitoring'])
      expect(await reasons(ids[1])).toEqual(['started', 'completed'])
      expect.soft((await incidentUpdates(manualId)).map((u) => u.body)).toEqual([manual])
      expect.soft(await reasons(ids[0])).toContain('status_skipped:incident_changed')
    })
  } finally {
    await deleteMadeMonitors(admin)
    await admin.dispose()
  }
})

async function monitorJob(component: string, when: Date, direction: 'down' | 'up') {
  const stamp = direction === 'down' ? 'confirmedAt' : 'endedAt'
  return pollFor(
    'worker to process monitor ' + direction,
    async () => {
      const [job] = await supportDb()`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch'
      AND payload->'event'->>'type'=${'status.monitor_' + direction}
      AND payload->'event'->'data'->>'componentId'=${component}
      AND payload->'event'->'data'->>${stamp}=${when.toISOString()}
      AND status='succeeded' ORDER BY id LIMIT 1`
      return job?.job_id as string | undefined
    },
    { timeoutMs: 20000 }
  )
}

test('monitor alerts distinguish a replay from another failure of the same service', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  test.setTimeout(150_000)
  const lead = await newTeammate({ roleKey: 'admin' })
  const admin = await lead.api(playwright)
  const sql = supportDb()
  try {
    const { integrationId } = await connectIntegration(request, { type: 'slack' })
    const channelId =
      'C' +
      marker
        .replace(/[^a-z0-9]/gi, '')
        .toUpperCase()
        .slice(-18)
    const m = await createMonitor(admin, marker, { downAlertRecipients: [], upAlertRecipients: [] })
    const alerts = async () =>
      await sql`SELECT title FROM in_app_notifications
      WHERE principal_id=${toUuid(lead.principalId)} AND type='status_monitor_alert'
       AND metadata->'monitorAlert'->>'componentId'=${m.id} ORDER BY created_at, id`
    const deliveries = async () =>
      (await fakeProvider.requests({ contains: channelId, host: 'slack.com' })).filter(
        (req) => req.path === '/api/chat.postMessage'
      )
    const steps = [
      { type: 'notify_team', principalIds: [lead.principalId] },
      { type: 'post_to_chat', integrationId, channelId },
    ]
    const onDown = incidentRule(m.id, steps, 'status.monitor_down')
    const onRecovery = {
      ...incidentRule(m.id, steps, 'status.monitor_up'),
      name: 'Recovery ' + marker,
    }
    await waitForState(admin, m.id, 'up', 65_000)
    await withWorkflows([onDown, onRecovery], async (ids) => {
      await monitorTarget.script(m.key, { status: 503 })
      const first = await waitForOpenDowntime(m.id)
      const initial = await monitorJob(m.id, first.confirmedAt!, 'down')
      await expect.poll(deliveries, { timeout: 20000 }).toHaveLength(1)
      expect(await alerts()).toHaveLength(1)
      await replay(initial)
      expect.soft(await alerts()).toHaveLength(1)

      await monitorTarget.script(m.key, {})
      await waitForState(admin, m.id, 'up')
      const [closed] = await downtimesOf(m.id)
      const recovered = await monitorJob(m.id, closed.ended_at!, 'up')
      await replay(recovered)
      expect.soft(await alerts()).toHaveLength(2)

      // A short recovery resumes this downtime. Its new confirmation
      // matters even though the monitor, downtime and wording are unchanged.
      await monitorTarget.script(m.key, { status: 503 })
      const second = await waitForOpenDowntime(m.id)
      expect(second.id).toBe(first.id)
      expect(second.confirmedAt!.getTime()).toBeGreaterThan(first.confirmedAt!.getTime())
      await monitorJob(m.id, second.confirmedAt!, 'down')
      const sent = await pollFor(
        'monitor chat deliveries to settle',
        async () => {
          const rows = await sql`SELECT state FROM integration_sync_operations
          WHERE source_id=${first.id} AND provider='slack' AND kind='notify'`
          return rows.length >= 3 && rows.every((r) => r.state === 'succeeded') ? rows : null
        },
        { timeoutMs: 20000 }
      )
      expect.soft(sent).toHaveLength(3)
      expect.soft(await deliveries()).toHaveLength(3)
      expect
        .soft((await alerts()).map((a) => a.title))
        .toEqual([
          'Down: ' + m.friendlyName,
          'Up again: ' + m.friendlyName,
          'Down: ' + m.friendlyName,
        ])
      for (const id of ids)
        expect
          .soft((await reasons(id)).filter((r) => r === 'status_skipped:already_notified'))
          .toHaveLength(2)
    })
  } finally {
    await deleteMadeMonitors(admin)
    await admin.dispose()
  }
})

test('a delayed monitor alert checks for recovery before announcing a failure', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  test.setTimeout(150_000)
  const lead = await newTeammate({ roleKey: 'admin' })
  const admin = await lead.api(playwright)
  const sql = supportDb()
  try {
    const { integrationId } = await connectIntegration(request, { type: 'slack' })
    const channelId =
      'C' +
      marker
        .replace(/[^a-z0-9]/gi, '')
        .toUpperCase()
        .slice(-18)
    const m = await createMonitor(admin, marker, { downAlertRecipients: [], upAlertRecipients: [] })
    const alerts = async () =>
      await sql`SELECT title FROM in_app_notifications
      WHERE principal_id=${toUuid(lead.principalId)} AND type='status_monitor_alert'
       AND metadata->'monitorAlert'->>'componentId'=${m.id}`
    const deliveries = async () =>
      (await fakeProvider.requests({ contains: channelId, host: 'slack.com' })).filter(
        (req) => req.path === '/api/chat.postMessage'
      )
    const rule = incidentRule(
      m.id,
      [
        { type: 'notify_team', principalIds: [lead.principalId] },
        { type: 'post_to_chat', integrationId, channelId },
      ],
      'status.monitor_down'
    )
    await waitForState(admin, m.id, 'up', 65_000)
    await withWorkflows([rule], async ([id]) => {
      const gate = await sql.reserve()
      let down: Awaited<ReturnType<typeof waitForOpenDowntime>>
      try {
        await gate`BEGIN`
        await gate`SET LOCAL idle_in_transaction_session_timeout='60s'`
        const [lock] =
          await gate`SELECT pg_backend_pid() as pid FROM workflows WHERE id=${toUuid(id)} FOR UPDATE`
        await monitorTarget.script(m.key, { status: 503 })
        down = await waitForOpenDowntime(m.id)
        await pollFor(
          'worker waiting to announce the failure',
          async () => {
            const [picked] =
              await sql`select pid from pg_stat_activity where datname=current_database() and ${lock.pid}=any(pg_blocking_pids(pid))`
            return picked
          },
          { timeoutMs: 16000 }
        )
        await monitorTarget.script(m.key, {})
        await waitForState(admin, m.id, 'up')
      } finally {
        await gate`ROLLBACK`
        gate.release()
      }
      await monitorJob(m.id, down.confirmedAt!, 'down')
      expect((await downtimesOf(m.id))[0].ended_at).toBeTruthy()
      const rows =
        await sql`SELECT state FROM integration_sync_operations WHERE source_id=${down.id} AND provider='slack' AND kind='notify'`
      if (rows.length)
        await fakeProvider.waitForRequests({ contains: channelId, host: 'slack.com' })
      expect.soft(await alerts()).toHaveLength(0)
      expect.soft(rows).toHaveLength(0)
      expect.soft((await deliveries()).map((r) => (r.json as { text: string }).text)).toEqual([])
      expect
        .soft(await reasons(id))
        .toEqual([
          'started',
          'status_skipped:monitor_recovered:notify_team',
          'status_skipped:monitor_recovered:post_to_chat',
          'completed',
        ])
    })
  } finally {
    await deleteMadeMonitors(admin)
    await admin.dispose()
  }
})

// The workflow can finish before the integration worker gets a turn.
test('a queued chat delivery skips a Down notice when the monitor has recovered', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  test.setTimeout(150_000)
  await app.crash()
  await app.start(request, { pauseSync: true })
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const sql = supportDb()
  try {
    const { integrationId } = await connectIntegration(request, { type: 'slack' })
    const channelId =
      'C' +
      marker
        .replace(/[^a-z0-9]/gi, '')
        .toUpperCase()
        .slice(-18)
    const m = await createMonitor(admin, marker, { downAlertRecipients: [], upAlertRecipients: [] })
    const steps = [{ type: 'post_to_chat', integrationId, channelId }]
    const rule = incidentRule(m.id, steps, 'status.monitor_down')
    await waitForState(admin, m.id, 'up', 65_000)
    await withWorkflows([rule], async ([id]) => {
      await monitorTarget.script(m.key, { status: 503 })
      const down = await waitForOpenDowntime(m.id)
      await monitorJob(m.id, down.confirmedAt!, 'down')
      const delivery = async () => {
        const [row] = await sql`SELECT state FROM integration_sync_operations
          WHERE source_id=${down.id} AND provider='slack' AND kind='notify'`
        return row?.state
      }
      expect(await delivery()).toBe('queued')
      await monitorTarget.script(m.key, {})
      await waitForState(admin, m.id, 'up')
      expect((await downtimesOf(m.id))[0].ended_at).toBeTruthy()
      await app.crash()
      await app.start(request)
      const state = await pollFor(
        'delayed chat delivery to settle',
        async () => {
          const current = await delivery()
          return current && !['queued', 'running'].includes(current) ? current : null
        },
        { timeoutMs: 20000 }
      )
      const posts = (
        await fakeProvider.requests({ contains: channelId, host: 'slack.com' })
      ).filter((r) => r.path === '/api/chat.postMessage')
      expect.soft(posts.map((r) => (r.json as { text: string }).text)).toEqual([])
      expect.soft(state).toBe('superseded')
      expect
        .soft(await reasons(id))
        .toEqual(['started', 'completed', 'status_skipped:monitor_recovered:post_to_chat'])
    })
  } finally {
    await deleteMadeMonitors(admin)
    await admin.dispose()
  }
})
