/** Exercise the status workflow path through the real outbox and job worker. */
import { fromUuid, toUuid } from '@quackback/ids'
import {
  createMonitor,
  deleteMadeMonitors,
  downtimesOf,
  waitForState,
} from '../../product/monitors'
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
import { withWorkflows } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import { expect, test } from '../../support/fixtures'
import { patchSettings } from '../../support/isolated-settings'
import { monitorTarget } from '../../support/monitor-target-client'
import { RecoveryApp } from '../../support/recovery-app'
import { incidentRule, reasons, replay } from '../../support/status-workflows'
import { loseTimelineWrite } from '../../support/timeline-write'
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

test('Post survives losing its checkpoint and then its recovery history', async ({
  request,
  playwright,
  marker,
  newTeammate,
}) => {
  test.setTimeout(150_000)
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const monitor = await createMonitor(admin, marker, {
    downAlertRecipients: [],
    upAlertRecipients: [],
  })
  const rule = incidentRule(
    monitor.id,
    [{ type: 'post_status_incident' }, { type: 'send_webhook', url: sink.url(marker) }],
    'status.monitor_down'
  )
  const sql = supportDb()
  try {
    await waitForState(admin, monitor.id, 'up', 65_000)
    await withWorkflows([rule], async ([id]) => {
      const job = await sql.begin(async (tx) => {
        await tx`SET LOCAL idle_in_transaction_session_timeout='60s'`
        // Let the post commit, but hold the run before the worker can save it.
        const run = await sql.begin(async (gate) => {
          await gate`SET LOCAL idle_in_transaction_session_timeout='45s'`
          await gate`LOCK TABLE status_incidents IN SHARE MODE`
          await monitorTarget.script(monitor.key, { status: 503 })
          await pollFor(
            'the incident insert',
            async () => {
              await gate`SELECT pg_stat_clear_snapshot()`
              const [insert] = await gate`SELECT pid FROM pg_stat_activity
              WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))
              AND query ILIKE '%insert%status_incidents%'`
              return insert
            },
            { timeoutMs: 30000 }
          )
          const [row] = await tx`SELECT cursor#>>'{checkpoint,jobId}' AS job FROM workflow_runs
            WHERE workflow_id=${toUuid(id)} AND cursor#>>'{checkpoint,inFlight}'='post_status_incident'
            FOR NO KEY UPDATE`
          expect(row).toBeTruthy()
          return row
        })
        const [lock] = await tx`SELECT pg_backend_pid() AS pid`
        const blocked = () => sql`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%workflow_runs%'`
        const writer = await pollFor('the Post checkpoint', async () => (await blocked())[0])
        expect(await downtimesOf(monitor.id)).toMatchObject([{ state: 'posted' }])
        await app.crash()
        await sql`SELECT pg_cancel_backend(pid) FROM pg_stat_activity WHERE pid=${writer.pid}
          AND ${lock.pid}=ANY(pg_blocking_pids(pid)) AND query ILIKE '%update%workflow_runs%'`
        await pollFor('the checkpoint to leave the queue', async () =>
          (await blocked()).length ? null : true
        )
        return run.job as string
      })
      const [down] = await downtimesOf(monitor.id)
      const incident = fromUuid('status_incident', down.incident_id!)
      const retry = async () => {
        const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
          WHERE id=${job} AND queue='workflow-dispatch' AND status='running' RETURNING id`
        expect(expired).toHaveLength(1)
        await app.start(request)
      }
      await loseTimelineWrite(app, retry, async () => {
        expect(await reasons(id)).toEqual(['started'])
      })
      await retry()
      await expect
        .poll(() => reasons(id), { timeout: 25000 })
        .toEqual(['started', 'status_skipped:already_posted', 'completed'])
      expect(await sink.deliveries(marker)).toHaveLength(1)
      expect(await downtimesOf(monitor.id)).toEqual([down])
      expect(await incidentUpdates(incident)).toHaveLength(1)
      const events = await sql`SELECT id FROM events WHERE type='status.incident_created'
        AND payload#>>'{incident,id}'=${incident}`
      expect(events).toHaveLength(1)
    })
  } finally {
    await app.start(request)
    await monitorTarget.script(monitor.key, {})
    await deleteMadeMonitors(admin)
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

for (const [scenario, first, second] of [
  ['advance', 'identified', 'monitoring'],
  ['teammate update', 'identified', 'monitoring'],
  ['already resolved', 'resolved', 'monitoring'],
  ['further ahead', 'monitoring', 'identified'],
] as const) {
  test(`a second incident workflow checks the last publication (${scenario})`, async ({
    playwright,
    marker,
    newTeammate,
  }) => {
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const service = await createService(admin, 'Payments ' + marker)
    const label = {
      investigating: 'Card payments are delayed.',
      identified: 'We traced the delay to our payment provider.',
      monitoring: 'Processing has resumed. We are monitoring payment times.',
      resolved: 'Card payments are back to normal.',
    }
    const operator = 'The provider needs more time. We are still investigating.'
    const update = (status: keyof typeof label) => ({
      type: 'add_status_incident_update',
      status,
      body: label[status],
      notifySubscribers: false,
    })
    const diagnosis = incidentRule(service.id, [update(first)])
    const followUp = {
      ...incidentRule(service.id, [
        { type: 'send_webhook', url: sink.url(marker) },
        update(second),
      ]),
      name: 'Follow up ' + marker,
    }
    await sink.respondWith(marker, 'hold')
    try {
      await withWorkflows([diagnosis, followUp], async ([a, b]) => {
        const incident = await createIncident(admin, {
          title: 'Delayed card payments ' + marker,
          services: [[service.id, 'partial_outage']],
          body: label.investigating,
          notifySubscribers: false,
        })
        await sink.waitForDeliveries(marker)
        await expect.poll(() => reasons(a)).toEqual(['started', 'completed'])
        const expected = [label.investigating, label[first]]
        expect((await incidentUpdates(incident.id)).map((u) => u.body)).toEqual(expected)
        if (scenario === 'teammate update') {
          // Preserve even a message that leaves the status unchanged.
          await postUpdate(admin, incident.id, first, operator, { notifySubscribers: false })
          expected.push(operator)
        }
        await sink.respondWith(marker, 200)
        const job = await postedJob(incident.id)
        const advance = scenario === 'advance'
        if (advance) expected.push(label[second])
        const updates = await incidentUpdates(incident.id)
        expect.soft(updates.map((u) => u.body)).toEqual(expected)
        expect.soft(updates.every((u) => u.notified_at === null)).toBe(true)
        expect.soft((await incidentRow(incident.id)).status).toBe(advance ? second : first)
        expect(await reasons(b)).toEqual(
          advance
            ? ['started', 'completed']
            : ['started', 'status_skipped:incident_changed', 'completed']
        )
        if (advance) {
          // A new dispatch of the same event cannot borrow the first job's publications.
          await replay(job)
          expect((await incidentUpdates(incident.id)).map((u) => u.body)).toEqual(expected)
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

for (const outcome of ['rejected', 'unknown'] as const) {
  test(`the Continue failure policy after an incident webhook returns ${outcome}`, async ({
    marker,
    playwright,
    newTeammate,
  }) => {
    const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const service = await createService(admin, 'Uploads ' + marker)
    const rule = incidentRule(service.id, [
      { type: 'send_webhook', url: sink.url(marker) },
      {
        type: 'add_status_incident_update',
        status: 'identified',
        body: announcement,
        notifySubscribers: false,
      },
    ])
    rule.triggerSettings = { ...rule.triggerSettings, onActionFailure: 'continue' }
    const known = outcome === 'rejected'
    await sink.respondWith(marker, known ? 503 : 'hold')
    try {
      await withWorkflows([rule], async ([id]) => {
        const initial = 'We are checking upload delays.'
        const incident = await createIncident(admin, {
          title: 'Upload delays ' + marker,
          services: [[service.id, 'partial_outage']],
          body: initial,
          notifySubscribers: false,
        })
        await postedJob(incident.id)
        expect(await sink.deliveries(marker)).toMatchObject([{ status: known ? 503 : null }])
        expect
          .soft((await incidentUpdates(incident.id)).map((u) => u.body))
          .toEqual(known ? [initial, announcement] : [initial])
        expect(await reasons(id)).toEqual(
          known
            ? ['started', 'action_failed:send_webhook', 'completed']
            : ['started', 'action_outcome_unknown:send_webhook']
        )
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

test('an incident completion survives a lost timeline write without repeating its webhook or update', async ({
  request,
  marker,
  playwright,
  newTeammate,
}) => {
  const admin = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const service = await createService(admin, 'Uploads ' + marker)
  const rule = incidentRule(service.id, [
    { type: 'send_webhook', url: sink.url(marker) },
    {
      type: 'add_status_incident_update',
      status: 'identified',
      body: announcement,
      notifySubscribers: false,
    },
  ])
  const sql = supportDb()
  await sink.respondWith(marker, 'hold')
  try {
    await withWorkflows([rule], async ([id]) => {
      const incident = await createIncident(admin, {
        title: 'Uploads delayed ' + marker,
        services: [[service.id, 'partial_outage']],
        body: 'We are checking upload delays.',
        notifySubscribers: false,
      })
      await sink.waitForDeliveries(marker)
      await loseTimelineWrite(
        app,
        async () => {
          await sink.respondWith(marker, 200)
        },
        async () => {
          const rows = await sql`SELECT state FROM workflow_runs WHERE workflow_id=${toUuid(id)}`
          expect.soft(rows).toMatchObject([{ state: 'running' }])
        }
      )
      const expired = await sql`UPDATE job_queue SET locked_until=now()-interval '1 minute'
        WHERE queue='workflow-dispatch' AND status='running' AND attempts=1
        AND payload->'event'->'data'->'incident'->>'id'=${incident.id} RETURNING id`
      expect(expired).toHaveLength(1)
      await app.start(request)
      await postedJob(incident.id)
      expect(await sink.deliveries(marker)).toHaveLength(1)
      expect((await incidentUpdates(incident.id)).map((u) => u.body)).toEqual([
        'We are checking upload delays.',
        announcement,
      ])
      expect(await reasons(id)).toEqual(['started', 'status_skipped:already_posted', 'completed'])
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
