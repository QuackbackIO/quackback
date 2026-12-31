/** A Down run follows its original confirmation through a restart or a change of draft. */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addStatusWorkflow,
  beginWorkflowTest,
  bellsFor,
  diagnosis,
  draftOf,
  groupMonitors,
  interruptedPost,
  lastEvent,
  monitor,
  runEventKinds,
  runsOf,
  teammate,
} from './status-workflow-harness'
import { toUuid } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  statusGroupDrafts,
  inArray,
  sql,
  statusComponents,
  statusMonitorDowntimes,
  workflows,
} from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import {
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
  postDowntimeAsPastIncident,
  snoozeDowntime,
  undoDismissDowntime,
} from '../../status/status.monitor-post'
import { postDowntimeUnattended } from '../../status/status.monitor-requested-post'
import { postIncidentUpdate } from '../../status/status.service'
import { dispatchWorkflowsForEvent } from '../event-trigger'
import * as checkpoints from '../workflow-checkpoint'
import { resolveStatusFacts, runStatusWorkflow } from '../status-dispatcher'
import { statusEventToWorkflowTrigger } from '../status-trigger'

describe.skipIf(!fixture.available)('monitor Down workflows (real Postgres)', () => {
  beforeEach(beginWorkflowTest)
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it.each(['Down', 'released Down', 'Up'])(
    'checks for newer news after recovery (%s)',
    async (when) => {
      const type = when === 'Up' ? 'status.monitor_up' : 'status.monitor_down'
      const wf = await addStatusWorkflow(type, [diagnosis])
      const other = when === 'released Down' ? await groupMonitors() : null
      const dt = await goDown(monitor)
      const down = await lastEvent('status.monitor_down')
      if (when === 'Down') expect(await postDowntimeUnattended(dt.id)).toBe('posted')
      await goUp(monitor)
      const up = await lastEvent('status.monitor_up')
      if (other) {
        expect(await postDowntimeUnattended((await goDown(other)).id)).toBe('posted')
        expect((await downtime(dt.id)).groupDraftId).toBeNull()
      }
      if (when !== 'Down') {
        expect(await postDowntimeAsPastIncident(dt.id, teammate)).toMatchObject({ ok: true })
      }
      const incidentId = (await downtime(dt.id)).incidentId!
      const before = await updatesOf(incidentId)
      // The fixture shares one transaction timestamp. Queue the event before the latest update.
      const event = when === 'Up' ? up : down
      event.timestamp = new Date(before.at(-1)!.createdAt.getTime() - 1000).toISOString()
      await dispatchWorkflowsForEvent(event)
      expect(await runEventKinds((await runsOf(wf))[0].id)).toEqual([
        'started',
        'status_skipped:incident_changed',
        'completed',
      ])
      expect(await updatesOf(incidentId)).toEqual(before)
    }
  )

  it.each(['stop', 'continue'])(
    'an old Up with no posted incident follows If an action fails (%s)',
    async (onActionFailure) => {
      const wf = await addStatusWorkflow('status.monitor_up', [
        { ...diagnosis, status: 'resolved', body: 'Back up.' },
        { type: 'notify_team', principalIds: [teammate] },
      ])
      await testDb
        .update(workflows)
        .set({ triggerSettings: { onActionFailure } })
        .where(eq(workflows.id, wf))
      const dt = await goDown(monitor)
      await goUp(monitor)
      const up = await lastEvent('status.monitor_up')
      expect((await goDown(monitor)).id).toBe(dt.id)
      await dispatchWorkflowsForEvent(up)
      const [run] = await runsOf(wf)
      expect(await runEventKinds(run.id)).toContain('action_failed:add_status_incident_update')
      expect(run.state).toBe(onActionFailure === 'stop' ? 'interrupted' : 'done')
      expect(await bellsFor(teammate)).toHaveLength(onActionFailure === 'stop' ? 0 : 1)
    }
  )

  it.each(['resumed', 'ended again'])(
    'ignores an old Up after rejoining a group (%s)',
    async (when) => {
      const wf = await addStatusWorkflow('status.monitor_up', [
        { ...diagnosis, status: 'resolved', body: 'Back up.' },
      ])
      await goDown(await groupMonitors())
      expect(await postDowntimeUnattended((await goDown(monitor)).id)).toBe('posted')
      const [incident] = await incidents()
      await goUp(monitor)
      const dt = await goDown(monitor)
      await goUp(monitor)
      const up = await lastEvent('status.monitor_up')
      expect(up.data).toMatchObject({ downtimeId: dt.id, incidentId: null })
      expect((await goDown(monitor)).id).toBe(dt.id)
      expect(await postDowntimeUnattended(dt.id)).toBe('posted')
      if (when === 'ended again') await goUp(monitor)
      expect((await downtime(dt.id)).incidentId).toBe(incident.id)
      expect(await updatesOf(incident.id)).toHaveLength(1)
      await dispatchWorkflowsForEvent(up)
      expect((await incidents())[0].status).toBe(incident.status)
      expect(await eventsOfType('status.incident_updated')).toHaveLength(0)
      expect(await runEventKinds((await runsOf(wf))[0].id)).toContain(
        'status_skipped:incident_changed'
      )
    }
  )

  it.each([false, true])('keeps a teammate’s snooze after Continue (group: %s)', async (group) => {
    const { dt, run, recover } = await interruptedPost(group, [
      { type: 'snooze_status_incident', minutes: 5 },
    ])
    const until = new Date(Date.now() + 60 * 60_000)
    expect(await snoozeDowntime(dt.id, teammate, until)).toEqual({ ok: true })
    await recover()
    const row = dt.groupDraftId ? await draftOf(dt.groupDraftId) : await downtime(dt.id)
    expect(row).toMatchObject({ postAt: until, snoozedUntil: until, snoozedBy: teammate })
    expect(await runEventKinds(run.id)).toEqual(['action_failed:post_status_incident', 'completed'])
    expect((await sweepAt(until, -1000)).posted).toBe(0)
  })

  it.each([
    [false, 5, false],
    [true, 5, false],
    [false, 60, false],
    [true, 60, false],
    [true, 60, true],
  ] as const)(
    'keeps the later snooze and the teammate’s name (group: %s, minutes: %s, deadline moved: %s)',
    async (group, minutes, moved) => {
      if (group) await groupMonitors()
      const wf = await addStatusWorkflow('status.monitor_down', [
        { type: 'snooze_status_incident', minutes: 30 },
        { type: 'post_status_incident' },
      ])
      const dt = await goDown(monitor)
      const now = Date.now()
      expect(await snoozeDowntime(dt.id, teammate, new Date(now + minutes * 60_000))).toEqual({
        ok: true,
      })
      // Another monitor joining a posted group makes its draft due at once.
      if (moved) {
        await testDb
          .update(statusGroupDrafts)
          .set({ postAt: new Date(now) })
          .where(eq(statusGroupDrafts.id, dt.groupDraftId!))
      }
      await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
      const row = dt.groupDraftId ? await draftOf(dt.groupDraftId) : await downtime(dt.id)
      expect(row.snoozedBy).toBe(teammate)
      expect(row.postAt!.getTime()).toBeGreaterThanOrEqual(now + Math.max(minutes, 30) * 60_000)
      expect(await incidents()).toEqual([])
      expect(row.snoozedUntil).toEqual(row.postAt)
      expect(await runsOf(wf)).toMatchObject([{ state: 'done' }])
    }
  )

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

  it('tries the remaining group members when the sweep already posted the trigger', async () => {
    const other = await goDown(await groupMonitors())
    const dt = await goDown(monitor)
    const wf = await addStatusWorkflow('status.monitor_down', [
      { type: 'post_status_incident' },
      { type: 'notify_team', principalIds: [teammate] },
    ])
    doubles.freshByUrl[URL_B] = 'up'
    expect((await sweepAt((await draftOf(dt.groupDraftId!)).postAt)).posted).toBe(1)
    const [incident] = await incidents()
    expect((await downtime(dt.id)).incidentId).toBe(incident.id)
    expect((await downtime(other.id)).state).toBe('not_posted')
    doubles.freshByUrl[URL_B] = 'down'
    await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
    expect((await downtime(other.id)).incidentId).toBe(incident.id)
    expect(await runsOf(wf)).toMatchObject([{ state: 'done' }])
    expect(await bellsFor(teammate)).toHaveLength(1)
  })

  it.each([false, true])(
    'rejects a new deadline for a different Down during Post (group: %s)',
    async (group) => {
      if (group) await groupMonitors()
      const dt = await goDown(monitor)
      const wf = await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
      const probe = vi.spyOn(deps, 'freshCheck').mockImplementationOnce(async () => {
        await goUp(monitor)
        await goDown(monitor)
        if (!group) await snoozeDowntime(dt.id, null, new Date(Date.now() + 600_000))
        return 'down'
      })
      try {
        await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
      } finally {
        probe.mockRestore()
      }
      const current = await downtime(dt.id)
      expect(current.confirmedAt!.getTime()).toBeGreaterThan(dt.confirmedAt!.getTime())
      const schedule = dt.groupDraftId ? await draftOf(dt.groupDraftId) : current
      expect(schedule.postAt!.getTime()).toBeGreaterThan(Date.now())
      expect(await incidents()).toEqual([])
      expect(await runsOf(wf)).toMatchObject([{ state: 'interrupted' }])
    }
  )

  it('keeps the group deadline if the trigger recovers after the first lookup', async () => {
    await goDown(await groupMonitors())
    const dt = await goDown(monitor)
    const wf = await addStatusWorkflow('status.monitor_down', [{ type: 'post_status_incident' }])
    const draft = await draftOf(dt.groupDraftId!)
    const post = groupEscalation.postGroupDraftUnattended
    const race = vi
      .spyOn(groupEscalation, 'postGroupDraftUnattended')
      .mockImplementationOnce(async (...args) => {
        await goUp(monitor)
        return post(...args)
      })
    try {
      await dispatchWorkflowsForEvent(await lastEvent('status.monitor_down'))
    } finally {
      race.mockRestore()
    }
    expect((await downtime(dt.id)).endedAt).not.toBeNull()
    expect(await runsOf(wf)).toMatchObject([{ state: 'interrupted' }])
    expect((await draftOf(draft.id)).postAt).toEqual(draft.postAt)
    expect((await sweepAt(draft.postAt, -1000)).posted).toBe(0)
    expect((await sweepAt(draft.postAt)).posted).toBe(1)
  })

  it('rejects a closed draft when a later Down reopens its incident', async () => {
    const { dt, run, other, recover } = await interruptedPost(true, [
      { type: 'snooze_status_incident', minutes: 5 },
    ])
    doubles.freshByUrl[URL_A] = 'up'
    expect(await postDowntimeUnattended(dt.id)).toBe('posted')
    const [incident] = await incidents()
    await goUp(other!)
    const next = await goDown(other!)
    expect(await postDowntimeUnattended(next.id)).toBe('posted')
    expect((await downtime(next.id)).incidentId).toBe(incident.id)
    expect((await draftOf(dt.groupDraftId!)).closedAt).not.toBeNull()
    await recover()
    expect((await draftOf(dt.groupDraftId!)).snoozedUntil).toBeNull()
    expect(await runEventKinds(run.id)).toEqual([
      'action_failed:post_status_incident',
      'action_failed:snooze_status_incident',
      'completed',
    ])
  })

  it.each(['future', 'group future', 'restored', 'group restored', 'sweep', 'group sweep'])(
    'leaves the next posting time to the sweep (%s)',
    async (when) => {
      const { dt, run, recover } = await interruptedPost(when.includes('group'))
      const pending = () => (dt.groupDraftId ? draftOf(dt.groupDraftId) : downtime(dt.id))
      if (!when.includes('future')) {
        doubles.liveSources.clear()
        expect(await postDowntimeUnattended(dt.id)).toBe('blocked')
        doubles.liveSources.add('loc_a')
      }
      if (when.includes('restored')) expect(await postDowntimeUnattended(dt.id)).toBe('rescheduled')
      let deadline = (await pending()).postAt
      const probe = vi.spyOn(deps, 'freshCheck')
      if (when.includes('sweep')) {
        probe.mockImplementationOnce(async () => {
          await sweepAt(new Date())
          deadline = (await pending()).postAt
          return 'down'
        })
      }
      try {
        await recover()
      } finally {
        probe.mockRestore()
      }
      expect(deadline!.getTime()).toBeGreaterThan(Date.now())
      expect(await incidents()).toEqual([])
      expect((await pending()).postAt).toEqual(deadline)
      expect(await runEventKinds(run.id)).toEqual(['completed'])
      expect(await bellsFor(teammate)).toHaveLength(1)
      expect((await sweepAt(deadline, -1000)).posted).toBe(0)
      expect((await sweepAt(deadline)).posted).toBe(1)
    }
  )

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
      expect(await postDowntimeUnattended(dt.id)).toBe('blocked')
    }
    await recover()
    expect(await incidents()).toEqual([])
    expect(await runEventKinds(run.id)).toEqual(['completed'])
    expect(await bellsFor(teammate)).toHaveLength(1)
    doubles.freshByUrl = { [URL_A]: 'down', [URL_B]: 'down' }
    const pending = dt.groupDraftId ? await draftOf(dt.groupDraftId) : await downtime(dt.id)
    expect((await sweepAt(pending.postAt)).posted).toBe(1)
  })

  it.each(['never up', 'group never up', 'hidden'])(
    'rejects a recovered Post before the sweep records its hold (%s)',
    async (hold) => {
      const { dt, run, other, recover } = await interruptedPost(hold.includes('group'))
      await testDb
        .update(statusComponents)
        .set(hold === 'hidden' ? { visibility: 'hidden' } : { firstUpAt: null })
        .where(inArray(statusComponents.id, other ? [monitor, other] : [monitor]))
      const pending = dt.groupDraftId ? await draftOf(dt.groupDraftId) : dt
      expect(pending.postAt!.getTime()).toBeGreaterThan(Date.now())
      expect(pending.postBlockedReason).toBeNull()
      await recover()
      expect(await runEventKinds(run.id)).toEqual(['action_failed:post_status_incident'])
      expect(await bellsFor(teammate)).toHaveLength(0)
    }
  )

  it('leaves no hold when an overdue Post retries on a hidden monitor', async () => {
    const { dt, run, recover } = await interruptedPost()
    await testDb
      .update(statusMonitorDowntimes)
      .set({ postAt: new Date(Date.now() - 60_000) })
      .where(eq(statusMonitorDowntimes.id, dt.id))
    await testDb
      .update(statusComponents)
      .set({ visibility: 'hidden' })
      .where(eq(statusComponents.id, monitor))
    await recover()
    expect(await runEventKinds(run.id)).toEqual(['action_failed:post_status_incident'])
    expect((await downtime(dt.id)).postBlockedReason).toBeNull()
    await testDb
      .update(statusComponents)
      .set({ visibility: 'everyone' })
      .where(eq(statusComponents.id, monitor))
    expect(await snoozeDowntime(dt.id, teammate, new Date(Date.now() + 600_000))).toEqual({
      ok: true,
    })
  })

  it('joins the current group incident when the pending monitor is due', async () => {
    const { dt, run, recover } = await interruptedPost(true)
    doubles.freshByUrl[URL_A] = 'up'
    expect(await postDowntimeUnattended(dt.id)).toBe('posted')
    const [incident] = await incidents()
    expect((await downtime(dt.id)).incidentId).toBeNull()
    doubles.freshByUrl[URL_A] = 'down'
    await recover()
    expect((await downtime(dt.id)).incidentId).toBe(incident.id)
    expect(await runEventKinds(run.id)).toEqual(['completed'])
    expect(await eventsOfType('status.incident_created')).toHaveLength(1)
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
    if (when.startsWith('before')) {
      doubles.freshByUrl = { [URL_A]: 'up', [URL_B]: 'up' }
      expect(await postDowntimeUnattended(dt.id)).toBe('blocked')
      doubles.freshByUrl = { [URL_A]: 'down', [URL_B]: 'down' }
    } else if (when === 'teammate') {
      expect(await postDowntime(dt.id, teammate)).toMatchObject({ ok: true })
    } else {
      if (when === 'partial group') doubles.freshByUrl[URL_A] = 'up'
      expect(await postDowntimeUnattended(dt.id)).toBe('posted')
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
    'group lasting hold',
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
    if (change.includes('lasting hold')) {
      doubles.freshByUrl = { [URL_A]: 'not_verifiable', [URL_B]: 'not_verifiable' }
      expect(await postDowntimeUnattended(dt.id)).toBe('blocked')
      doubles.freshByUrl = { [URL_A]: 'down', [URL_B]: 'down' }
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

  it.each(['retry', 'post', 'snooze', 'update'])(
    'follows the same Down to its new draft (%s)',
    async (step) => {
      const { dt, run, event, recover } = await interruptedPost(true)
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
      const moved = await downtime(dt.id)
      expect(moved.groupDraftId).not.toBe(dt.groupDraftId)
      if (step !== 'retry') {
        const action =
          step === 'snooze'
            ? { type: 'snooze_status_incident', minutes: 30 }
            : step === 'post'
              ? { type: 'post_status_incident' }
              : diagnosis
        if (step === 'update') expect(await postDowntimeUnattended(dt.id)).toBe('posted')
        const wf = await addStatusWorkflow('status.monitor_down', [action])
        const [workflow] = await testDb.select().from(workflows).where(eq(workflows.id, wf))
        const trigger = statusEventToWorkflowTrigger(event)!
        const result = await runStatusWorkflow(
          workflow,
          trigger,
          (await resolveStatusFacts(trigger))!
        )
        expect(result?.state).toBe('done')
        if (step === 'snooze')
          expect((await draftOf(moved.groupDraftId!)).snoozedUntil).toBeInstanceOf(Date)
        else {
          const posted = await downtime(dt.id)
          expect(posted.state).toBe('posted')
          if (step === 'update') {
            expect((await updatesOf(posted.incidentId!)).at(-1)?.body).toBe(diagnosis.body)
          }
        }
        return
      }
      await recover()
      expect(await incidents()).toMatchObject([{ id: incident.id, status: 'resolved' }])
      expect(await runEventKinds(run.id)).toEqual(['completed'])
      const draft = await draftOf((await downtime(dt.id)).groupDraftId!)
      expect((await sweepAt(draft.postAt)).posted).toBe(1)
    }
  )

  it.each([false, true])(
    'respects a lasting hold set during the fresh check (group: %s)',
    async (group) => {
      const { dt, run, recover } = await interruptedPost(group)
      doubles.freshByUrl = { [URL_A]: 'up', [URL_B]: 'up' }
      expect(await postDowntimeUnattended(dt.id)).toBe('blocked')
      doubles.freshByUrl = { [URL_A]: 'not_verifiable', [URL_B]: 'not_verifiable' }
      const probe = vi.spyOn(deps, 'freshCheck').mockImplementationOnce(async () => {
        await sweepAt(new Date())
        return 'down'
      })
      try {
        await recover()
      } finally {
        probe.mockRestore()
      }
      expect(await incidents()).toEqual([])
      expect(await runEventKinds(run.id)).toEqual(['action_failed:post_status_incident'])
    }
  )

  it.each(['new Down', 'group new Down', 'rescheduled', 'group rescheduled'])(
    'rechecks the current outage after the retry probe (%s)',
    async (change) => {
      const { dt, run, recover } = await interruptedPost(change.includes('group'))
      doubles.freshByUrl = { [URL_A]: 'up', [URL_B]: 'up' }
      expect(await postDowntimeUnattended(dt.id)).toBe('blocked')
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
      expect(await runEventKinds(run.id)).toEqual(
        rescheduled ? ['completed'] : ['action_failed:post_status_incident']
      )
      expect(await incidents()).toEqual([])
    }
  )
})
