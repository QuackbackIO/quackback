/**
 * "Notify subscribers" on incident updates against real Postgres: which
 * updates are emailed, the stamp that records it, and the one event that
 * carries it to the subscriber fan-out.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { and, asc, eq, events, statusIncidentUpdates } from '@/lib/server/db'
import { createId, type StatusIncidentId, type StatusIncidentTemplateId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))

import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { getPublicStatusIncident, listActiveStatusIncidents } from '../status.public'
import { createIncident, getStatusIncidentById, postIncidentUpdate } from '../status.service'
import {
  HOUR,
  author,
  beginTest,
  fixture,
  scheduleWindow,
  service,
} from './status-lifecycle-harness'

async function publish(
  opts: { notifySubscribers?: boolean; templateId?: StatusIncidentTemplateId } = {}
) {
  const api = await service('API')
  return createIncident(
    {
      kind: 'incident',
      title: 'Errors',
      status: 'investigating',
      body: 'Looking into it.',
      affectedComponents: [{ componentId: api, componentStatus: 'major_outage' }],
      notifySubscribers: opts.notifySubscribers ?? true,
      templateId: opts.templateId,
    },
    { principalId: author }
  )
}

async function post(id: StatusIncidentId, status: string, notifySubscribers?: boolean) {
  return postIncidentUpdate(
    id,
    {
      status: status as never,
      body: `Now ${status}.`,
      ...(notifySubscribers === undefined ? {} : { notifySubscribers }),
    },
    { principalId: author }
  )
}

/** The updates after the publish row, oldest first. */
async function laterUpdates(id: StatusIncidentId) {
  const rows = await testDb
    .select()
    .from(statusIncidentUpdates)
    .where(eq(statusIncidentUpdates.incidentId, id))
    // One transaction stamps every row with the same created_at; ids keep the order.
    .orderBy(asc(statusIncidentUpdates.createdAt), asc(statusIncidentUpdates.id))
  return rows.slice(1)
}

async function updateEvents(id: StatusIncidentId) {
  const rows = await testDb
    .select({ payload: events.payload })
    .from(events)
    .where(and(eq(events.type, 'status.incident_updated'), eq(events.entityId, id)))
    .orderBy(asc(events.id))
  return rows.map((r) => r.payload as Record<string, unknown>)
}

describe('notify subscribers on an update (Postgres)', () => {
  beforeEach(async () => {
    expect(fixture.available).toBe(true)
    await beginTest()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('refuses to create an incident from a missing template', async () => {
    await expect(publish({ templateId: createId('status_tmpl') })).rejects.toMatchObject({
      code: 'STATUS_TEMPLATE_NOT_FOUND',
    })
  })

  it('does not post an update when its template no longer exists', async () => {
    const incident = await publish()
    await expect(
      postIncidentUpdate(
        incident.id,
        { status: 'identified', body: 'Found it.', templateId: createId('status_tmpl') },
        { principalId: author }
      )
    ).rejects.toMatchObject({ code: 'STATUS_TEMPLATE_NOT_FOUND' })
    expect(await laterUpdates(incident.id)).toHaveLength(0)
  })

  it('emails the update that resolves an incident by default', async () => {
    const incident = await publish()
    await post(incident.id, 'resolved')

    const [update] = await laterUpdates(incident.id)
    expect(update.notifiedAt).toBeInstanceOf(Date)
    expect(await updateEvents(incident.id)).toEqual([
      expect.objectContaining({
        incidentId: incident.id,
        updateId: update.id,
        status: 'resolved',
        notifySubscribers: true,
      }),
    ])
  })

  it('does not email other updates by default', async () => {
    const incident = await publish()
    await post(incident.id, 'identified')
    await post(incident.id, 'monitoring')

    const updates = await laterUpdates(incident.id)
    expect(updates.map((u) => u.notifiedAt)).toEqual([null, null])
    const sent = await updateEvents(incident.id)
    expect(sent.map((e) => e.notifySubscribers)).toEqual([false, false])
    expect(sent.map((e) => e.updateId)).toEqual(updates.map((u) => u.id))
  })

  it('emails any update the poster asks to, and holds a resolve they turn off', async () => {
    const incident = await publish()
    await post(incident.id, 'identified', true)
    await post(incident.id, 'resolved', false)

    const [identified, resolved] = await laterUpdates(incident.id)
    expect(identified.notifiedAt).toBeInstanceOf(Date)
    expect(resolved.notifiedAt).toBeNull()
    expect((await updateEvents(incident.id)).map((e) => e.notifySubscribers)).toEqual([true, false])
  })

  it('keeps an incident published without the email quiet when it resolves', async () => {
    const incident = await publish({ notifySubscribers: false })
    await post(incident.id, 'resolved')
    expect((await laterUpdates(incident.id))[0].notifiedAt).toBeNull()
  })

  it('does not email a maintenance window completing unless asked', async () => {
    const quiet = await scheduleWindow(new Date(Date.now() - HOUR), new Date(Date.now() + HOUR))
    await post(quiet.id, 'in_progress')
    await post(quiet.id, 'completed')
    expect((await laterUpdates(quiet.id)).map((u) => u.notifiedAt)).toEqual([null, null])

    const asked = await scheduleWindow(new Date(Date.now() - HOUR), new Date(Date.now() + HOUR))
    await post(asked.id, 'completed', true)
    expect((await laterUpdates(asked.id))[0].notifiedAt).toBeInstanceOf(Date)
  })

  it('never emails an update on a backfilled incident', async () => {
    const api = await service('API')
    const past = await createIncident(
      {
        kind: 'incident',
        title: 'Old outage',
        status: 'resolved',
        body: 'It happened.',
        affectedComponents: [{ componentId: api, componentStatus: 'major_outage' }],
        backfill: {
          startedAt: new Date(Date.now() - 3 * HOUR),
          resolvedAt: new Date(Date.now() - 2 * HOUR),
        },
      },
      { principalId: author }
    )
    await post(past.id, 'resolved', true)
    expect((await laterUpdates(past.id))[0].notifiedAt).toBeNull()
    expect((await updateEvents(past.id)).map((e) => e.notifySubscribers)).toEqual([false])
  })

  it('keeps simultaneous updates in posting order on every timeline', async () => {
    const { id } = await publish()
    await post(id, 'identified', true)
    await post(id, 'monitoring')

    // A timestamp alone must not let the last row written to disk win.
    // Rewrite the rows in reverse order with exactly the same timestamp.
    const at = new Date()
    for (const status of ['monitoring', 'identified', 'investigating'] as const) {
      await testDb
        .update(statusIncidentUpdates)
        .set({ createdAt: at })
        .where(
          and(eq(statusIncidentUpdates.incidentId, id), eq(statusIncidentUpdates.status, status))
        )
    }

    const admin = await getStatusIncidentById(id)
    const detail = await getPublicStatusIncident(ANONYMOUS_ACTOR, id)
    const list = await listActiveStatusIncidents(ANONYMOUS_ACTOR)
    for (const item of [admin, detail, list.find((incident) => incident.id === id)]) {
      expect
        .soft(item?.updates.map((update) => update.status))
        .toEqual(['investigating', 'identified', 'monitoring'])
    }
  })

  it('shows which updates were emailed on the incident', async () => {
    const incident = await publish()
    await post(incident.id, 'identified')
    const detail = await post(incident.id, 'resolved')
    const later = detail.updates.slice(1)
    expect(later.map((u) => [u.status, u.notifiedAt instanceof Date])).toEqual([
      ['identified', false],
      ['resolved', true],
    ])
  })
})
