/** Exercise the status workflow path through the real outbox and job worker. */
import { createId, toUuid, type WorkflowId } from '@quackback/ids'
import {
  createIncident,
  createService,
  deleteMadeIncidents,
  incidentRow,
  incidentUpdates,
  must,
  postUpdate,
  publicSnapshot,
  scheduleWindow,
} from '../../product/status'
import { withWorkflows, type WorkflowSpec } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { RecoveryApp } from '../../support/recovery-app'
import { sink } from '../../support/webhook-sink-client'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeAll(async () => {
  await app.setup()
  await patchSettings({
    feature_flags: { statusPage: true },
    metadata: { 'statusSettings.enabled': true },
  })
})
test.beforeEach(async ({ request }) => app.start(request))
test.afterAll(() => app.teardown())

const announcement = 'We found the cause and are working on a fix.'

function incidentRule(componentId: string, actions: Record<string, unknown>[]): WorkflowSpec {
  return {
    name: 'Incident response ' + componentId,
    live: true,
    class: 'background',
    triggerType: 'status.incident_posted',
    triggerSettings: { status: { monitorIds: [componentId] } },
    graph: {
      nodes: [
        { id: 'trigger', type: 'trigger' },
        ...actions.map((action, i) => ({ id: 'step' + i, type: 'action', action })),
      ],
      edges: actions.map((_, i) => ({ from: i ? 'step' + (i - 1) : 'trigger', to: 'step' + i })),
    },
  }
}

async function postedJob(id: string) {
  return pollFor(
    'worker to finish the incident publication event',
    async () => {
      const [job] = await supportDb()`SELECT job_id FROM job_queue
      WHERE queue='workflow-dispatch' AND status='succeeded'
      AND payload->'event'->>'type'='status.incident_created'
      AND payload->'event'->'data'->'incident'->>'id'=${id}`
      return job ? (job.job_id as string) : null
    },
    { timeoutMs: 20000, intervalMs: 100 }
  )
}

async function reasons(id: string) {
  return (
    await supportDb()`SELECT kind FROM workflow_run_events
    WHERE workflow_id=${toUuid(id as WorkflowId)} ORDER BY at,id`
  ).map((row) => row.kind)
}

for (const changed of ['resolved', 'edited', 'same status', 'unchanged'] as const) {
  test(`incident announcement checks current state after the first action (${changed})`, async ({
    page,
    request,
    playwright,
    marker,
    newTeammate,
  }) => {
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const service = await createService(admin, 'Checkout ' + marker)
    const wf = incidentRule(service.id, [
      { type: 'send_webhook', url: sink.url(marker) },
      {
        type: 'add_status_incident_update',
        status: 'identified',
        body: announcement,
        notifySubscribers: false,
      },
    ])
    const title = 'Card payments delayed ' + marker
    const services: [string, 'partial_outage'][] = [[service.id, 'partial_outage']]
    const initial = 'We are investigating delayed card payments.'
    const operator = 'Card payments are caught up. Our checks are passing.'
    const manual = 'We are still checking the gateway. No cause has been confirmed.'
    await sink.respondWith(marker, 'hold')
    try {
      await withWorkflows([wf], async ([id]) => {
        const incident = await createIncident(admin, { title, services, body: initial })
        // The workflow has matched. A fresh start-time read would still be too early.
        await sink.waitForDeliveries(marker)
        if (changed === 'resolved') {
          await postUpdate(admin, incident.id, 'resolved', operator, { notifySubscribers: false })
        } else if (changed === 'edited') {
          await must(admin, 'updateStatusIncidentFn', {
            id: incident.id,
            title: 'Bank transfers delayed ' + marker,
          })
        } else if (changed === 'same status') {
          await postUpdate(admin, incident.id, 'investigating', manual, {
            notifySubscribers: false,
          })
        }
        await sink.respondWith(marker, 200)
        await postedJob(incident.id)
        const row = await incidentRow(incident.id)
        const updates = await incidentUpdates(incident.id)
        const fresh = changed === 'unchanged'
        expect
          .soft(row.status)
          .toBe(fresh ? 'identified' : changed === 'resolved' ? 'resolved' : 'investigating')
        expect
          .soft(updates.map((update) => update.body))
          .toEqual([
            initial,
            ...(fresh
              ? [announcement]
              : changed === 'resolved'
                ? [operator]
                : changed === 'edited'
                  ? []
                  : [manual]),
          ])
        const events = await reasons(id)
        if (fresh) {
          expect(events).toEqual(['started', 'completed'])
          const maintenance = await scheduleWindow(admin, {
            title: 'Planned work ' + marker,
            services: [[service.id, 'under_maintenance']],
          })
          expect((await publicSnapshot(request)).upcomingMaintenance.map((m) => m.id)).toContain(
            maintenance.id
          )
          expect((await incidentUpdates(maintenance.id)).map((u) => u.status)).toEqual([
            'scheduled',
          ])
          expect(await reasons(id)).toEqual(events)
        } else {
          expect.soft(events).toContain('status_skipped:incident_changed')
        }
        if (changed === 'resolved') {
          const visible = await publicSnapshot(request)
          expect.soft(visible.activeIncidents.map((i) => i.id)).not.toContain(incident.id)
          await page.goto('/status/' + incident.id)
          await expect(page.getByText(operator).first()).toBeVisible()
          await expect.soft(page.getByText(announcement)).toHaveCount(0, { timeout: 2000 })
        }
      })
    } finally {
      await sink.respondWith(marker, 200)
      await sink.respondWith(marker, null)
      await deleteMadeIncidents(admin)
      await must(admin, 'deleteStatusComponentFn', { id: service.id })
      await admin.dispose()
    }
  })
}

test('incident announcement survives a worker loss at the incident lock', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const service = await createService(admin, 'Billing ' + marker)
  const sql = supportDb()
  const initial = 'We are investigating a billing delay.'
  const wf = incidentRule(service.id, [
    { type: 'send_webhook', url: sink.url(marker) },
    {
      type: 'add_status_incident_update',
      status: 'identified',
      body: announcement,
      notifySubscribers: false,
    },
  ])
  await sink.respondWith(marker, 'hold')
  try {
    await withWorkflows([wf], async ([id]) => {
      const incident = await createIncident(admin, {
        title: 'Billing delayed ' + marker,
        services: [[service.id, 'partial_outage']],
        body: initial,
      })
      await sink.waitForDeliveries(marker)
      const row = await incidentRow(incident.id)
      const gate = await sql.reserve()
      try {
        await gate`BEGIN`
        await gate`SET LOCAL idle_in_transaction_session_timeout = '45s'`
        const [lock] = await gate`SELECT pg_backend_pid() AS pid FROM status_incidents
          WHERE id=${row.id} FOR NO KEY UPDATE`
        await sink.respondWith(marker, 200)
        await pollFor(
          'worker to reach the incident lock',
          async () => {
            const [blocked] =
              await sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
            AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%status_incidents%for no key update%'`
            return blocked
          },
          { timeoutMs: 15000 }
        )
        await app.crash()
      } finally {
        await gate`ROLLBACK`
        gate.release()
      }

      expect(await incidentUpdates(incident.id)).toHaveLength(1)
      const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
        WHERE queue='workflow-dispatch' AND status='running' AND attempts=1
        AND payload->'event'->'data'->'incident'->>'id'=${incident.id} RETURNING id`
      expect(expired).toHaveLength(1)
      await app.start(request)
      await postedJob(incident.id)
      expect((await incidentUpdates(incident.id)).map((u) => u.body)).toEqual([
        initial,
        announcement,
      ])
      expect(await reasons(id)).toEqual(['started', 'completed'])
      expect(await sink.deliveries(marker)).toHaveLength(1)
    })
  } finally {
    await sink.respondWith(marker, 200)
    await sink.respondWith(marker, null)
    await app.start(request)
    await deleteMadeIncidents(admin)
    await must(admin, 'deleteStatusComponentFn', { id: service.id })
    await admin.dispose()
  }
})

async function teamBells(principal: string, incident: string) {
  const rows = await supportDb()`SELECT title FROM in_app_notifications
      WHERE principal_id=${toUuid(principal)} AND type='status_incident'
        AND metadata->>'incidentId'=${incident} AND metadata->>'audience'='admin'
      ORDER BY created_at, id`
  return rows.map((row) => row.title)
}

async function replay(original: string) {
  // Redeliver the same business change under a fresh event ID. Its first
  // job's progress is unavailable when dispatch is reconstructed this way.
  const job = createId('job')
  const event = createId('event')
  const sql = supportDb()
  const queued =
    await sql`INSERT INTO job_queue(job_id,queue,workspace_key,dedupe_key,payload,max_attempts)
    SELECT ${job},queue,workspace_key,${'workflow-dispatch:' + event},
      jsonb_set(payload-'progress','{event,id}',to_jsonb(${event}::text)),max_attempts
      FROM job_queue WHERE job_id=${original} AND status='succeeded' RETURNING id`
  expect(queued).toHaveLength(1)
  await pollFor(
    'worker to process the replay',
    async () => {
      const [row] = await sql`SELECT id FROM job_queue WHERE job_id=${job} AND status='succeeded'`
      return row
    },
    { timeoutMs: 20000 }
  )
}

for (const source of ['overlapping rules', 'replayed event'] as const) {
  test(`incident alert reaches each teammate once per change (${source})`, async ({
    playwright,
    marker,
    newTeammate,
  }) => {
    const one = await newTeammate({ roleKey: 'admin' })
    const two = await newTeammate({ roleKey: 'admin' })
    const admin = await one.api(playwright)
    const service = await createService(admin, 'Photos ' + marker)
    const notify = (principalIds: string[]) =>
      incidentRule(service.id, [{ type: 'notify_team', principalIds }])
    const both = [one.principalId, two.principalId]
    const posting = notify(both)
    const resolution = {
      ...notify(both),
      name: 'All clear ' + marker,
      triggerType: 'status.incident_resolved' as const,
    }
    const rules =
      source === 'overlapping rules'
        ? [{ ...notify([one.principalId]), name: 'Lead ' + marker }, posting, resolution]
        : [posting, resolution]
    const title = 'Uploads delayed ' + marker
    const opened = 'New incident: ' + title
    const resolved = 'Resolved: ' + title
    const sql = supportDb()
    try {
      await withWorkflows(rules, async (ids) => {
        const incident = await createIncident(admin, {
          title,
          services: [[service.id, 'partial_outage']],
          body: 'Checking the upload queue.',
        })
        const original = await postedJob(incident.id)
        if (source === 'replayed event') await replay(original)
        for (const user of both) expect.soft(await teamBells(user, incident.id)).toEqual([opened])
        const starts = (await Promise.all(ids.map(reasons))).flat()
        expect.soft(starts.filter((event) => event === 'started')).toHaveLength(2)
        expect.soft(starts).toContain('status_skipped:already_notified')
        // A second real resolution has its own timeline entry even when
        // the incident, status and wording are the same.
        for (const count of [1, 2]) {
          if (count === 2)
            await postUpdate(admin, incident.id, 'investigating', 'Checking again.', {
              notifySubscribers: false,
            })
          await postUpdate(admin, incident.id, 'resolved', 'Uploads work again.', {
            notifySubscribers: false,
          })
          const job = await pollFor(
            'worker to process resolution ' + count,
            async () => {
              const jobs =
                await sql`SELECT job_id FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
              AND payload->'event'->>'type'='status.incident_updated'
              AND payload->'event'->'data'->>'status'='resolved'
              AND payload->'event'->'data'->>'incidentId'=${incident.id}
              AND payload->'progress' IS NOT NULL ORDER BY id`
              return jobs.length === count ? (jobs[count - 1].job_id as string) : null
            },
            { timeoutMs: 20000 }
          )
          if (count === 2 && source === 'replayed event') await replay(job)
          for (const user of both)
            expect
              .soft(await teamBells(user, incident.id))
              .toEqual([opened, ...Array(count).fill(resolved)])
        }
      })
    } finally {
      await deleteMadeIncidents(admin)
      await must(admin, 'deleteStatusComponentFn', { id: service.id })
      await admin.dispose()
    }
  })
}

test('incident alert in chat respects each destination across a replay', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const { integrationId } = await connectIntegration(request, { type: 'slack' })
  const service = await createService(admin, 'Search ' + marker)
  const channel =
    'C' +
    marker
      .replace(/[^a-z0-9]/gi, '')
      .toUpperCase()
      .slice(-16)
  const post = (id: string) => ({ type: 'post_to_chat', integrationId, channelId: channel + id })
  const rule = incidentRule(service.id, [post('A'), post('B')])
  const second = { ...incidentRule(service.id, [post('A')]), name: 'Search team ' + marker }
  try {
    await withWorkflows([rule, second], async (ids) => {
      const incident = await createIncident(admin, {
        title: 'Search indexing ' + marker,
        services: [[service.id, 'partial_outage']],
        body: 'New items may not appear in search.',
      })
      const job = await postedJob(incident.id)
      const messages = async () =>
        (await fakeProvider.requests({ contains: channel, host: 'slack.com' }))
          .filter((req) => req.path === '/api/chat.postMessage')
          .map((req) => (req.json as { channel: string }).channel)
          .sort()
      const expected = [channel + 'A', channel + 'B']
      await expect.poll(messages, { timeout: 20000 }).toEqual(expected)
      await replay(job)
      const operations = await pollFor(
        'all chat deliveries to settle',
        async () => {
          const rows = await supportDb()`SELECT state FROM integration_sync_operations
          WHERE source_id=${incident.id} AND provider='slack' AND kind='notify'`
          return rows.length && rows.every((row) => row.state === 'succeeded') ? rows : null
        },
        { timeoutMs: 20000 }
      )
      expect.soft(operations).toHaveLength(2)
      expect.soft(await messages()).toEqual(expected)
      const events = (await Promise.all(ids.map(reasons))).flat()
      expect(events).toContain('status_skipped:already_notified')
    })
  } finally {
    await deleteMadeIncidents(admin)
    await must(admin, 'deleteStatusComponentFn', { id: service.id })
    await admin.dispose()
  }
})
