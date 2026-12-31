/**
 * Status workflows against real Postgres, inside the fixture's rolled-back
 * transaction: each status trigger, as the real status writes emit it,
 * matched against live workflows and their monitor, group and impact
 * filters, and run with no conversation.
 *
 * Real here: the status writes and their events, the dispatcher, the status
 * steps and the rows. Stood in for: what lives outside this database (the
 * fresh check before an unattended post, through the post harness's doubles).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, toUuid, type PrincipalId, type UserId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  eq,
  principal,
  sql,
  statusComponentGroups,
  statusComponents,
  statusMonitorDowntimes,
  user,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
const EMAIL_CAP = 10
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

import {
  addMonitor,
  deps,
  doubles,
  downtime,
  eventsOfType,
  fixture,
  goDown,
  goUp,
  incidents,
  sweepAt,
  updatesOf,
  URL_A,
  URL_B,
} from '../../status/__tests__/status-monitor-post-harness'
import * as groupEscalation from '../../status/status.monitor-group-escalation'
import {
  dismissDowntime,
  postDowntime,
  snoozeDowntime,
  undoDismissDowntime,
} from '../../status/status.monitor-post'
import { postDowntimeUnattended } from '../../status/status.monitor-requested-post'
import { postIncidentUpdate } from '../../status/status.service'
import { claimedDispatch } from './dispatch-fixture'
import { dispatchWorkflowsForEvent } from '../event-trigger'
import { applyStatusAction } from '../status-action.executor'
import { commitStatusEffect } from '../status-publication'
import { checkpoint, startCheckpoint } from '../workflow-checkpoint'
import * as checkpoints from '../workflow-checkpoint'
import { continueStatusRun, resolveStatusFacts, runStatusWorkflow } from '../status-dispatcher'
import { statusEventToWorkflowTrigger } from '../status-trigger'

import {
  addStatusWorkflow,
  beginWorkflowTest,
  bellsFor,
  delivered,
  draftOf,
  groupMonitors,
  interruptedPost,
  lastEvent,
  monitor,
  runEventKinds,
  runsOf,
  teammate,
} from './status-workflow-harness'

describe.skipIf(!fixture.available)('status workflows (real Postgres)', () => {
  beforeEach(beginWorkflowTest)
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('does not ring the bell twice for a redelivered monitor event', async () => {
    const read = await claimedDispatch()
    const wf = await addStatusWorkflow('status.monitor_down', [
      { type: 'notify_team', principalIds: [teammate] },
    ])
    await goDown(monitor)
    const event = await lastEvent('status.monitor_down')
    await dispatchWorkflowsForEvent(event, await read())
    await dispatchWorkflowsForEvent(event, await read())
    expect(await runsOf(wf)).toMatchObject([{ state: 'done' }])
    expect(await bellsFor(teammate)).toHaveLength(1)
  })

  it.each([false, true])(
    'checks the confirmation when a new failure reuses the recovered downtime (missing: %s)',
    async (missing) => {
      const wf = await addStatusWorkflow('status.monitor_down', [
        { type: 'notify_team', principalIds: [teammate] },
      ])
      const first = await goDown(monitor)
      const oldEvent = await lastEvent('status.monitor_down')
      await goUp(monitor)
      const second = await goDown(monitor)
      expect(second.id).toBe(first.id)
      expect(second.confirmedAt!.getTime()).toBeGreaterThan(first.confirmedAt!.getTime())

      if (missing) Reflect.deleteProperty(oldEvent.data, 'confirmedAt')
      await dispatchWorkflowsForEvent(oldEvent)
      const [stale] = await runsOf(wf)
      expect(await runEventKinds(stale.id)).toContain(
        'status_skipped:monitor_recovered:notify_team'
      )
      expect(await bellsFor(teammate)).toHaveLength(0)

      await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
      expect(await bellsFor(teammate)).toHaveLength(1)
    }
  )

  it('"Monitor went down" runs with no conversation: it rings the bell and snoozes the incident', async () => {
    const wf = await addStatusWorkflow(
      'status.monitor_down',
      [
        { type: 'notify_team', principalIds: [teammate] },
        { type: 'snooze_status_incident', minutes: 30 },
      ],
      { monitorIds: [monitor] }
    )
    const dt = await goDown(monitor)
    const before = Date.now()
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))

    const [run] = await runsOf(wf)
    expect(run).toMatchObject({ conversationId: null, state: 'done', customerFacing: false })
    expect(await runEventKinds(run.id)).toEqual(['started', 'completed'])

    const [bell] = await bellsFor(teammate)
    expect(bell).toMatchObject({ type: 'status_monitor_alert', title: 'Down: Acme API health' })

    const snoozed = await downtime(dt.id)
    expect(snoozed.snoozedBy).toBeNull()
    expect(snoozed.snoozedUntil!.getTime()).toBeGreaterThanOrEqual(before + 29 * 60_000)
    expect(snoozed.postAt!.getTime()).toBe(snoozed.snoozedUntil!.getTime())
    expect(snoozed.state).toBe('not_posted')
  })

  it('runs only the workflows whose monitor, group and impact filters match', async () => {
    const [group] = await testDb
      .insert(statusComponentGroups)
      .values({ name: 'Acme core' })
      .returning({ id: statusComponentGroups.id })
    await testDb
      .update(statusComponents)
      .set({ groupId: group.id })
      .where(eq(statusComponents.id, monitor))
    const other = await addMonitor({
      name: 'Acme other',
      checkConfig: { url: 'https://c.example.com' },
    })
    const notify = [{ type: 'notify_team', principalIds: [teammate] }]
    const any = await addStatusWorkflow('status.monitor_down', notify)
    const byMonitor = await addStatusWorkflow('status.monitor_down', notify, {
      monitorIds: [monitor],
    })
    const byGroup = await addStatusWorkflow('status.monitor_down', notify, { groupIds: [group.id] })
    // The monitor's incident is critical when posted (down shows as a major outage).
    const byImpact = await addStatusWorkflow('status.monitor_down', notify, {
      impacts: ['critical'],
    })
    const otherMonitor = await addStatusWorkflow('status.monitor_down', notify, {
      monitorIds: [other],
    })
    const minorOnly = await addStatusWorkflow('status.monitor_down', notify, { impacts: ['minor'] })
    const onUp = await addStatusWorkflow('status.monitor_up', notify)

    await goDown(monitor)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))

    for (const ran of [any, byMonitor, byGroup, byImpact]) expect(await runsOf(ran)).toHaveLength(1)
    for (const skipped of [otherMonitor, minorOnly, onUp]) expect(await runsOf(skipped)).toEqual([])
  })

  it('"Post the incident" posts through the unattended guard, and "Incident posted" then runs', async () => {
    const postWf = await addStatusWorkflow('status.monitor_down', [
      { type: 'post_status_incident' },
    ])
    const onPosted = await addStatusWorkflow('status.incident_posted', [
      {
        type: 'add_status_incident_update',
        status: 'identified',
        body: 'We found the cause.',
        notifySubscribers: false,
      },
    ])
    const dt = await goDown(monitor)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))

    expect(await runEventKinds((await runsOf(postWf))[0].id)).toEqual(['started', 'completed'])
    const [incident] = await incidents()
    expect(incident).toMatchObject({ kind: 'incident', createdBy: null })
    expect(await downtime(dt.id)).toMatchObject({ state: 'posted', postedBy: null })
    expect(await eventsOfType('status.monitor_auto_posted')).toHaveLength(1)

    await dispatchWorkflowsForEvent(await lastEvent('status.incident_created'))
    expect(await runsOf(onPosted)).toHaveLength(1)
    const updates = await updatesOf(incident.id)
    expect(updates.at(-1)).toMatchObject({ status: 'identified', body: 'We found the cause.' })
  })

  const diagnosis = {
    type: 'add_status_incident_update',
    status: 'identified',
    body: 'We found the cause.',
    notifySubscribers: true,
  }

  it.each(['new Down', 'missing confirmation', 'same Down'])(
    'keeps a diagnosis after Continue on the original outage (%s)',
    async (change) => {
      const { dt, run, event, recover } = await interruptedPost(false, [diagnosis])
      if (change === 'missing confirmation') Reflect.deleteProperty(event.data, 'confirmedAt')
      if (change === 'new Down') {
        await goUp(monitor)
        expect((await goDown(monitor)).id).toBe(dt.id)
      }
      expect(await postDowntimeUnattended(dt.id)).toBe('posted')
      await recover()
      const [incident] = await incidents()
      const current = change === 'same Down'
      expect(await updatesOf(incident.id)).toHaveLength(current ? 2 : 1)
      expect(await eventsOfType('status.incident_updated')).toHaveLength(current ? 1 : 0)
      expect(await runEventKinds(run.id)).toEqual(
        current
          ? ['status_skipped:already_posted', 'completed']
          : [
              'action_failed:post_status_incident',
              'action_failed:add_status_incident_update',
              'completed',
            ]
      )
    }
  )

  it.each(['update', 'post', 'snooze', 'group snooze'])(
    'a delayed Down cannot act on a reused downtime without a restart (%s)',
    async (step) => {
      if (step === 'group snooze') await groupMonitors()
      const action =
        step === 'update'
          ? diagnosis
          : step === 'post'
            ? { type: 'post_status_incident' }
            : { type: 'snooze_status_incident', minutes: 30 }
      const wf = await addStatusWorkflow('status.monitor_down', [action])
      const dt = await goDown(monitor)
      const event = await lastEvent('status.monitor_down')
      await goUp(monitor)
      expect((await goDown(monitor)).id).toBe(dt.id)
      if (step === 'update') expect(await postDowntimeUnattended(dt.id)).toBe('posted')
      await dispatchWorkflowsForEvent(event)
      if (step === 'update') {
        expect(await updatesOf((await incidents())[0].id)).toHaveLength(1)
      } else {
        expect(await incidents()).toEqual([])
        expect((await downtime(dt.id)).snoozedUntil).toBeNull()
        if (dt.groupDraftId) expect((await draftOf(dt.groupDraftId)).snoozedUntil).toBeNull()
      }
      expect(await runsOf(wf)).toMatchObject([{ state: 'interrupted' }])
    }
  )

  it.each(['blocked', 'snoozed', 'join group'])(
    'keeps the usual Post outcome without a restart (%s)',
    async (mode) => {
      if (mode === 'join group') {
        const first = await goDown(await groupMonitors())
        expect(await postDowntimeUnattended(first.id)).toBe('posted')
      }
      const wf = await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
      const dt = await goDown(monitor)
      if (mode === 'blocked') doubles.freshByUrl[URL_A] = 'up'
      if (mode === 'snoozed') {
        const until = new Date(Date.now() + 600_000)
        expect(await snoozeDowntime(dt.id, teammate, until)).toEqual({ ok: true })
      }
      await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
      expect(await runsOf(wf)).toMatchObject([{ state: 'done' }])
      expect((await downtime(dt.id)).state).toBe(mode === 'join group' ? 'posted' : 'not_posted')
    }
  )

  it('keeps the group deadline if the trigger recovers after the first lookup', async () => {
    const { dt, run, recover } = await interruptedPost(true)
    const draft = await draftOf(dt.groupDraftId!)
    const post = groupEscalation.postGroupDraftUnattended
    const race = vi
      .spyOn(groupEscalation, 'postGroupDraftUnattended')
      .mockImplementationOnce(async (...args) => {
        await goUp(monitor)
        return post(...args)
      })
    try {
      await recover()
    } finally {
      race.mockRestore()
    }
    expect((await downtime(dt.id)).endedAt).not.toBeNull()
    expect(await runEventKinds(run.id)).toEqual(['action_failed:post_status_incident'])
    expect((await draftOf(draft.id)).postAt).toEqual(draft.postAt)
    expect((await sweepAt(draft.postAt, -1000)).posted).toBe(0)
    expect((await sweepAt(draft.postAt)).posted).toBe(1)
  })

  it('rejects a closed draft when a later Down reopens its incident', async () => {
    const { dt, run, other, recover } = await interruptedPost(true)
    doubles.freshByUrl[URL_A] = 'up'
    expect(await postDowntimeUnattended(dt.id)).toBe('posted')
    const [incident] = await incidents()
    await goUp(other!)
    const next = await goDown(other!)
    expect(await postDowntimeUnattended(next.id)).toBe('posted')
    expect((await downtime(next.id)).incidentId).toBe(incident.id)
    expect((await draftOf(dt.groupDraftId!)).closedAt).not.toBeNull()
    await recover()
    expect(await runEventKinds(run.id)).toEqual(['action_failed:post_status_incident'])
    expect(await bellsFor(teammate)).toHaveLength(0)
  })

  it.each([
    'fresh check',
    'group fresh check',
    'minimum hold',
    'source restored',
    'group source restored',
  ])('continues a recovered Post while the sweep waits (%s)', async (hold) => {
    const { dt, run, recover } = await interruptedPost(hold.includes('group'))
    if (hold === 'minimum hold') {
      expect(await dismissDowntime(dt.id, teammate)).toMatchObject({ ok: true })
      expect(await undoDismissDowntime(dt.id)).toMatchObject({ ok: true })
    } else if (hold.includes('source')) {
      doubles.liveSources.clear()
      expect(await postDowntimeUnattended(dt.id)).toBe('blocked')
      doubles.liveSources.add('loc_a')
    } else {
      doubles.freshByUrl = { [URL_A]: 'up', [URL_B]: 'up' }
    }
    await recover()
    expect(await incidents()).toEqual([])
    expect(await runEventKinds(run.id)).toEqual(['completed'])
    expect(await bellsFor(teammate)).toHaveLength(1)
    doubles.freshByUrl = { [URL_A]: 'down', [URL_B]: 'down' }
    const pending = dt.groupDraftId ? await draftOf(dt.groupDraftId) : await downtime(dt.id)
    expect((await sweepAt(pending.postAt)).posted).toBe(1)
  })

  it.each([
    'before',
    'before group',
    'after',
    'group',
    'partial group',
    'teammate',
    'second crash',
  ])('recovers a lost Post checkpoint (%s)', async (when) => {
    const { dt, run, recover } = await interruptedPost(when.includes('group'))
    if (when === 'teammate') {
      expect(await postDowntime(dt.id, teammate)).toMatchObject({ ok: true })
    } else if (!when.startsWith('before')) {
      if (when === 'partial group') doubles.freshByUrl[URL_A] = 'up'
      expect(await postDowntimeUnattended(dt.id)).toBe('posted')
      doubles.freshByUrl[URL_A] = 'down'
    }
    if (when === 'second crash') {
      const begin = checkpoints.beginAction
      const loss = vi
        .spyOn(checkpoints, 'beginAction')
        .mockImplementation((current, action, tx) => {
          if (action.type === 'notify_team') throw new Error('Worker stopped')
          return begin(current, action, tx)
        })
      try {
        await expect(recover()).rejects.toThrow('Worker stopped')
      } finally {
        loss.mockRestore()
      }
      expect(await runEventKinds(run.id)).toEqual(['status_skipped:already_posted'])
    }
    await recover()
    expect(await runEventKinds(run.id)).toEqual(
      when.startsWith('before') ? ['completed'] : ['status_skipped:already_posted', 'completed']
    )
    expect(await runsOf(run.workflowId)).toMatchObject([{ state: 'done' }])
    expect(await bellsFor(teammate)).toHaveLength(1)
    const rows = await incidents()
    expect(rows).toHaveLength(1)
    expect(rows[0].notifiedAt).toBeInstanceOf(Date)
    expect(await updatesOf(rows[0].id)).toHaveLength(1)
    // The incident, subscriber event and delivery job must survive the same crash.
    const publications = getExecuteRows(
      await testDb.execute(sql`
      SELECT e.payload, j.queue, e.xmin = i.xmin AND j.xmin = i.xmin AS same_tx
      FROM status_incidents i
      JOIN events e ON e.entity_id = ${rows[0].id} AND e.type = 'status.incident_created'
      LEFT JOIN job_queue j ON j.payload->>'eventId' = e.event_id AND j.queue = 'event-dispatch'
      WHERE i.id = ${toUuid(rows[0].id)}`)
    )
    expect(publications).toMatchObject([
      {
        payload: { incident: { id: rows[0].id, notifySubscribers: true } },
        queue: 'event-dispatch',
        same_tx: true,
      },
    ])
    expect((await downtime(dt.id)).incidentId).toBe(when === 'partial group' ? null : rows[0].id)
  })

  it.each([
    'lasting hold',
    'dismissed',
    'snoozed',
    'group snoozed',
    'partial group snoozed',
    'partial group dismissed',
    'recovered',
    'down again',
    'resolved',
    'posted then recovered',
  ])('does not count a changed outage as a recovered Post (%s)', async (change) => {
    const { dt, run, recover } = await interruptedPost(change.includes('group'))
    if (change.startsWith('partial')) {
      doubles.freshByUrl[URL_A] = 'up'
      expect(await postDowntimeUnattended(dt.id)).toBe('posted')
      expect((await downtime(dt.id)).state).toBe('not_posted')
    }
    if (change === 'lasting hold') {
      doubles.freshByUrl[URL_A] = 'not_verifiable'
    } else if (change.includes('dismissed')) {
      expect(await dismissDowntime(dt.id, teammate)).toMatchObject({ ok: true })
    } else if (change.includes('snoozed')) {
      expect(await snoozeDowntime(dt.id, teammate, new Date(Date.now() + 600_000))).toMatchObject({
        ok: true,
      })
    } else if (change === 'resolved' || change === 'posted then recovered') {
      expect(await postDowntimeUnattended(dt.id)).toBe('posted')
      if (change === 'resolved') {
        const [incident] = await incidents()
        await postIncidentUpdate(
          incident.id,
          { status: 'resolved', body: 'All clear.' },
          { principalId: teammate }
        )
      } else await goUp(monitor)
    } else {
      await goUp(monitor)
      if (change === 'down again') expect((await goDown(monitor)).id).toBe(dt.id)
    }
    const before = await incidents()
    await recover()
    expect(await runEventKinds(run.id)).toEqual(['action_failed:post_status_incident'])
    expect(await incidents()).toEqual(before)
    expect(await bellsFor(teammate)).toHaveLength(0)
  })

  it('does not post a replacement group draft after the original incident was resolved', async () => {
    const { dt, run, recover } = await interruptedPost(true)
    doubles.freshByUrl[URL_A] = 'up'
    expect(await postDowntimeUnattended(dt.id)).toBe('posted')
    const [incident] = await incidents()
    await postIncidentUpdate(
      incident.id,
      { status: 'resolved', body: 'All clear.' },
      { principalId: teammate }
    )
    doubles.freshByUrl[URL_A] = 'down'
    expect(await postDowntimeUnattended(dt.id)).toBe('rescheduled')
    expect((await downtime(dt.id)).groupDraftId).not.toBe(dt.groupDraftId)
    await recover()
    expect(await incidents()).toMatchObject([{ id: incident.id, status: 'resolved' }])
    expect(await runEventKinds(run.id)).toEqual(['action_failed:post_status_incident'])
  })

  it.each(['new Down', 'group new Down', 'rescheduled', 'group rescheduled'])(
    'rejects a change during the retry probe (%s)',
    async (change) => {
      const { dt, run, recover } = await interruptedPost(change.includes('group'))
      const rescheduled = change.includes('rescheduled')
      const until = new Date(Date.now() + 600_000)
      const probe = vi.spyOn(deps, 'freshCheck').mockImplementation(async (component) => {
        if (component.id !== monitor) return 'down'
        if (rescheduled) await snoozeDowntime(dt.id, null, until)
        else {
          await goUp(monitor)
          await goDown(monitor)
        }
        return 'down'
      })
      try {
        await recover()
      } finally {
        probe.mockRestore()
      }
      const current = await downtime(dt.id)
      expect(current.endedAt).toBeNull()
      if (rescheduled) {
        const schedule = dt.groupDraftId ? await draftOf(dt.groupDraftId) : current
        expect(schedule.postAt).toEqual(until)
      } else expect(current.confirmedAt!.getTime()).toBeGreaterThan(dt.confirmedAt!.getTime())
      expect(await runEventKinds(run.id)).toEqual(['action_failed:post_status_incident'])
      expect(await incidents()).toEqual([])
    }
  )

  it.each(['current', 'legacy', 'ambiguous', 'after second update', 'after consuming receipt'])(
    'records only an identifiable recovered publication (%s)',
    async (mode) => {
      await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
      const first = {
        type: 'add_status_incident_update',
        status: 'identified',
        body: 'Found it.',
        notifySubscribers: false,
      } as const
      const second = { ...first, status: 'monitoring', body: 'Watching.' } as const
      const id = await addStatusWorkflow('status.incident_posted', [first, second])
      await goDown(monitor)
      await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
      const trigger = statusEventToWorkflowTrigger(await lastEvent('status.incident_created'))!
      const facts = (await resolveStatusFacts(trigger))!
      const [workflow] = await testDb.select().from(workflows).where(eq(workflows.id, id))
      const progress = await (await claimedDispatch())()
      const [run] = await testDb
        .insert(workflowRuns)
        .values({
          workflowId: id,
          state: 'running',
          graph: workflow.graph,
          cursor: startCheckpoint(progress.jobId),
        })
        .returning()
      const context = { workflow, trigger, facts, progress }
      await applyStatusAction(first, { ...context, run, index: 0, nodeId: 'step0' })
      if (mode === 'after second update') {
        const [published] = await runsOf(id)
        await applyStatusAction(second, {
          ...context,
          run: published,
          index: 1,
          nodeId: 'step1',
          previousUpdateId: checkpoint(published)!.statusUpdateId,
        })
      } else if (mode === 'after consuming receipt') {
        // Lose the retry after it records the skip but before it starts step 1.
        const [published] = await runsOf(id)
        await commitStatusEffect(published, 0, async () => ({ skipped: 'already_posted' }))
        expect(await runEventKinds(run.id)).toEqual(['status_skipped:already_posted'])
      }
      const [saved] = await runsOf(id)
      if (mode === 'legacy' || mode === 'ambiguous') delete checkpoint(saved)!.statusUpdateIndex
      if (mode === 'ambiguous') checkpoint(saved)!.next = 2
      await continueStatusRun(saved, workflow, trigger, facts, progress)
      if (mode === 'ambiguous') {
        expect(await runEventKinds(run.id)).toEqual(['completed'])
        return
      }
      const [incident] = await incidents()
      expect((await updatesOf(incident.id)).slice(1).map((row) => row.body)).toEqual([
        'Found it.',
        'Watching.',
      ])
      expect(await runEventKinds(run.id)).toEqual(['status_skipped:already_posted', 'completed'])
    }
  )

  // A teammate's update between the two still means the incident changed.
  it.each([false, true])(
    'sibling rules for one incident post in turn (teammate update between: %s)',
    async (teammateUpdate) => {
      await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
      const update = (status: string, body: string) => ({
        type: 'add_status_incident_update',
        status,
        body,
        notifySubscribers: false,
      })
      const rules = [
        await addStatusWorkflow('status.incident_posted', [update('identified', 'Found it.')]),
        await addStatusWorkflow('status.incident_posted', [update('monitoring', 'Watching.')]),
      ]
      await goDown(monitor)
      await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
      const trigger = statusEventToWorkflowTrigger(await lastEvent('status.incident_created'))!
      const facts = (await resolveStatusFacts(trigger))!
      const progress = await (await claimedDispatch())()
      const [incident] = await incidents()
      const { postIncidentUpdate } = await import('@/lib/server/domains/status/status.service')
      // One job, one rule after the other, as when the second starts on a retry.
      const kinds = []
      for (const rule of rules) {
        const [workflow] = await testDb.select().from(workflows).where(eq(workflows.id, rule))
        await runStatusWorkflow(workflow, trigger, facts, progress)
        const [run] = await runsOf(rule)
        kinds.push(await runEventKinds(run.id))
        if (teammateUpdate && rule === rules[0]) {
          await postIncidentUpdate(
            incident.id,
            { status: 'identified', body: 'Still looking.', notifySubscribers: false },
            { principalId: teammate }
          )
        }
      }
      const second = teammateUpdate
        ? ['started', 'status_skipped:incident_changed', 'completed']
        : ['started', 'completed']
      expect(kinds).toEqual([['started', 'completed'], second])
      const bodies = (await updatesOf(incident.id)).map((u) => u.body)
      expect(bodies.slice(1)).toEqual(
        teammateUpdate ? ['Found it.', 'Still looking.'] : ['Found it.', 'Watching.']
      )
    }
  )

  describe("an update step's email counts against the daily automatic email cap", () => {
    async function postAndUpdate() {
      await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
      await addStatusWorkflow('status.incident_posted', [diagnosis])
      await goDown(monitor)
      await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
      await dispatchWorkflowsForEvent(await lastEvent('status.incident_created'))
      const [incident] = await incidents()
      return (await updatesOf(incident.id)).at(-1)!
    }

    it('emails while there is room, and the email is counted against the cap', async () => {
      expect((await postAndUpdate()).notifiedAt).not.toBeNull()
      // The real event the update writes is what the cap counts.
      const { countUnattendedEmails, EMAIL_CAP_WINDOW_MS } =
        await import('@/lib/server/domains/status/status.monitor-autopost')
      const since = Date.now() - EMAIL_CAP_WINDOW_MS
      // The workflow's auto-post emailed once, and its update once more.
      expect(await countUnattendedEmails(testDb as never, since)).toBe(2)
    })

    it('posts without the email once the cap is used up', async () => {
      const cap = EMAIL_CAP
      const other = await addMonitor({ name: 'Acme web health' })
      const now = Date.now()
      await testDb.insert(statusMonitorDowntimes).values(
        Array.from({ length: cap }, (_, i) => ({
          componentId: other,
          startedAt: new Date(now - (i + 2) * 60_000),
          endedAt: new Date(now - (i + 1) * 60_000),
          endReason: 'recovered' as const,
          state: 'posted' as const,
          postedAt: new Date(now - (i + 1) * 60_000),
          autoEmailed: true,
        }))
      )
      const update = await postAndUpdate()
      expect(update).toMatchObject({ status: 'identified', body: 'We found the cause.' })
      expect(update.notifiedAt).toBeNull()
    })
  })

  it('"Incident resolved" runs once, when an update resolves it, and not for a later one', async () => {
    const onResolved = await addStatusWorkflow('status.incident_resolved', [
      { type: 'notify_team', principalIds: [teammate] },
    ])
    await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
    await goDown(monitor)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
    const [incident] = await incidents()

    const { postIncidentUpdate } = await import('@/lib/server/domains/status/status.service')
    await postIncidentUpdate(
      incident.id,
      { status: 'resolved', body: 'All good.', notifySubscribers: false },
      { principalId: teammate }
    )
    await dispatchWorkflowsForEvent(await lastEvent('status.incident_updated'))
    expect(await runsOf(onResolved)).toHaveLength(1)
    const bells = await bellsFor(teammate)
    expect(bells.map((b) => b.title)).toContain('Resolved: Acme API is down')

    await postIncidentUpdate(
      incident.id,
      { status: 'resolved', body: 'Still good.', notifySubscribers: false },
      { principalId: teammate }
    )
    await dispatchWorkflowsForEvent(await lastEvent('status.incident_updated'))
    expect(await runsOf(onResolved)).toHaveLength(1)
  })

  it('"Monitor recovered" runs when a monitor that was down is up again', async () => {
    const onUp = await addStatusWorkflow('status.monitor_up', [
      { type: 'notify_team', principalIds: [teammate] },
    ])
    await goDown(monitor)
    await goUp(monitor)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_up'))
    const [run] = await runsOf(onUp)
    expect(run).toMatchObject({ conversationId: null, state: 'done' })
    const [bell] = await bellsFor(teammate)
    expect(bell.title).toBe('Up again: Acme API health')
  })

  it('a failing step stops later notifications by default', async () => {
    const wf = await addStatusWorkflow('status.monitor_down', [
      // Not posted yet: there is no incident to update.
      {
        type: 'add_status_incident_update',
        status: 'monitoring',
        body: 'x',
        notifySubscribers: false,
      },
      { type: 'notify_team', principalIds: [teammate] },
    ])
    await goDown(monitor)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
    const [run] = await runsOf(wf)
    expect(await runEventKinds(run.id)).toEqual([
      'started',
      'action_failed:add_status_incident_update',
    ])
    expect(run.state).toBe('interrupted')
    expect(await bellsFor(teammate)).toHaveLength(0)
  })

  it('notifies only teammates who still manage or publish the status page', async () => {
    const viewerUser = createId('user') as UserId
    const viewer = createId('principal') as PrincipalId
    await testDb
      .insert(user)
      .values({ id: viewerUser, name: 'Sam', email: `sam-${viewer}@example.com` })
    // A portal user holds no status permission.
    await testDb
      .insert(principal)
      .values({ id: viewer, userId: viewerUser, role: 'user', type: 'user', createdAt: new Date() })
    await addStatusWorkflow('status.monitor_down', [
      { type: 'notify_team', principalIds: [teammate, viewer] },
    ])
    await goDown(monitor)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
    expect(await bellsFor(teammate)).toHaveLength(1)
    expect(await bellsFor(viewer)).toEqual([])
  })

  it("a workflow's own updates never start a status workflow again", async () => {
    // Reopen, then resolve again: without the rule this would run for ever.
    const loop = await addStatusWorkflow('status.incident_resolved', [
      {
        type: 'add_status_incident_update',
        status: 'monitoring',
        body: 'Back on.',
        notifySubscribers: false,
      },
      {
        type: 'add_status_incident_update',
        status: 'resolved',
        body: 'Off again.',
        notifySubscribers: false,
      },
    ])
    await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
    await goDown(monitor)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
    const [incident] = await incidents()
    const { postIncidentUpdate } = await import('@/lib/server/domains/status/status.service')
    await postIncidentUpdate(
      incident.id,
      { status: 'resolved', body: 'All good.', notifySubscribers: false },
      { principalId: teammate }
    )
    const seen = (await eventsOfType('status.incident_updated')).length
    await dispatchWorkflowsForEvent(await lastEvent('status.incident_updated'))
    expect(await runsOf(loop)).toHaveLength(1)

    // Deliver every update the run wrote: none starts it again.
    const written = (await eventsOfType('status.incident_updated')).slice(seen)
    expect(written.map((e) => (e.payload as { status: string }).status)).toEqual([
      'monitoring',
      'resolved',
    ])
    for (const row of written) await dispatchWorkflowsForEvent(delivered(row))
    expect(await runsOf(loop)).toHaveLength(1)
    expect((await updatesOf(incident.id)).map((u) => u.status).slice(-3)).toEqual([
      'resolved',
      'monitoring',
      'resolved',
    ])
  })

  it('"Incident resolved" runs when a posted outage resolves itself on recovery', async () => {
    const onResolved = await addStatusWorkflow('status.incident_resolved', [
      { type: 'notify_team', principalIds: [teammate] },
    ])
    await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
    await goDown(monitor)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
    await goUp(monitor)
    const [incident] = await incidents()
    expect(incident.status).toBe('resolved')
    await dispatchWorkflowsForEvent(await lastEvent('status.incident_updated'))
    expect(await runsOf(onResolved)).toHaveLength(1)
  })

  it('"Post the incident" never posts a hidden monitor', async () => {
    const hidden = await addMonitor({
      name: 'Acme internal',
      visibility: 'hidden',
      checkConfig: { url: 'https://d.example.com/health' },
    })
    const wf = await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
    const dt = await goDown(hidden)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
    expect(await incidents()).toEqual([])
    expect((await downtime(dt.id)).state).toBe('not_posted')
    const [run] = await runsOf(wf)
    expect(await runEventKinds(run.id)).toContain('action_failed:post_status_incident')
  })

  it('a paused or draft status workflow does not run', async () => {
    const wf = await addStatusWorkflow('status.monitor_down', [
      { type: 'notify_team', principalIds: [teammate] },
    ])
    await testDb
      .update(workflows)
      .set({ status: 'paused' })
      .where(and(eq(workflows.id, wf)))
    await goDown(monitor)
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
    expect(await runsOf(wf)).toEqual([])
  })
})
