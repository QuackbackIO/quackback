/**
 * The exact "emailed N subscribers" count against real Postgres: the event
 * dispatcher stores how many subscriber emails it queued for a status publish
 * or an emailed update, in the transaction that queues them. A failed attempt
 * stores nothing, a retry stores it once, a send that chose nobody stores 0,
 * and events not meant to email store nothing.
 *
 * The incidents, updates and events are written by the real status service;
 * the resolver is stubbed with the targets a fan-out would have built, so the
 * test controls who the send chose. Jobs are queued for real.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { and, asc, eq, events, statusIncidentUpdates, statusIncidents } from '@/lib/server/db'
import { createId, type StatusIncidentId } from '@quackback/ids'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import type { HookTarget } from '../hook-types'
import type { EventData } from '../types'
import type { Transaction } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/events/scheduler', () => ({
  scheduleDispatch: vi.fn().mockResolvedValue(undefined),
  cancelScheduledDispatch: vi.fn().mockResolvedValue(undefined),
}))

const { runEventDispatch } = await import('../event-dispatch-queue')
const { enqueueHookJobsWithIds } = await import('../process')
const { createIncident, postIncidentUpdate } =
  await import('@/lib/server/domains/status/status.service')
const { recordNotifiedRecipientCount } =
  await import('@/lib/server/domains/status/status.notified-count')
const { author, beginTest, fixture, service } =
  await import('@/lib/server/domains/status/__tests__/status-lifecycle-harness')

function job(eventId: string, attempts = 1): ClaimedJob {
  return {
    id: 1n as unknown as ClaimedJob['id'],
    jobId: createId('job'),
    queue: 'event-dispatch',
    dedupeKey: `event-dispatch:${eventId}`,
    payload: { eventId },
    workspaceKey: null,
    attempts,
    maxAttempts: 10,
    leaseToken: 'test',
    lockedUntil: new Date(),
    runAt: new Date(),
  }
}

/** One subscriber email, as the status fan-out builds it. */
function email(n: number): HookTarget {
  return {
    type: 'email',
    target: {
      email: `subscriber-${n}@example.com`,
      unsubscribeUrl: `https://portal.example.com/unsubscribe?token=t${n}`,
      principalId: createId('principal'),
    },
    config: { eventType: 'status.incident_created' },
  }
}
const bell: HookTarget = {
  type: 'notification',
  target: { principalIds: [createId('principal')] },
  config: { eventType: 'status.incident_created' },
}

/** Resolves to these targets, as a fan-out that chose these people would. */
const resolvesTo = (targets: HookTarget[]) => vi.fn().mockResolvedValue(targets)

async function publish(notifySubscribers = true) {
  const api = await service('API')
  return createIncident(
    {
      kind: 'incident',
      title: 'Errors',
      status: 'investigating',
      body: 'Looking into it.',
      affectedComponents: [{ componentId: api, componentStatus: 'major_outage' }],
      notifySubscribers,
    },
    { principalId: author }
  )
}

async function eventOf(type: string, incidentId: StatusIncidentId) {
  const rows = await testDb
    .select({ eventId: events.eventId })
    .from(events)
    .where(and(eq(events.type, type), eq(events.entityId, incidentId)))
    .orderBy(asc(events.id))
  return rows.map((r) => r.eventId)
}

async function publishCount(id: StatusIncidentId) {
  const [row] = await testDb
    .select({ count: statusIncidents.notifiedRecipientCount })
    .from(statusIncidents)
    .where(eq(statusIncidents.id, id))
  return row.count
}

async function updateCounts(id: StatusIncidentId) {
  const rows = await testDb
    .select({ count: statusIncidentUpdates.notifiedRecipientCount })
    .from(statusIncidentUpdates)
    .where(eq(statusIncidentUpdates.incidentId, id))
    .orderBy(asc(statusIncidentUpdates.createdAt), asc(statusIncidentUpdates.id))
  return rows.map((r) => r.count)
}

describe('the emailed-subscriber count the dispatcher stores (Postgres)', () => {
  beforeEach(async () => {
    expect(fixture.available).toBe(true)
    await beginTest()
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('stores the number of subscriber emails a publish queued, bells aside', async () => {
    const incident = await publish()
    const [eventId] = await eventOf('status.incident_created', incident.id)
    const enqueue = vi.fn(enqueueHookJobsWithIds)

    await runEventDispatch(job(eventId), {
      resolve: resolvesTo([email(1), bell, email(2), email(3)]),
      enqueue,
    })

    const queuedEmails = enqueue.mock.calls[0][0].filter((j) => j.data.hookType === 'email')
    expect(queuedEmails).toHaveLength(3)
    expect(await publishCount(incident.id)).toBe(3)
  })

  it('stores nothing for a failed attempt, and the number once for the retry', async () => {
    const incident = await publish()
    const [eventId] = await eventOf('status.incident_created', incident.id)

    await expect(
      runEventDispatch(job(eventId, 1), {
        resolve: resolvesTo([email(1), email(2)]),
        enqueue: vi.fn().mockRejectedValue(new Error('queue down')),
      })
    ).rejects.toThrow('queue down')
    expect(await publishCount(incident.id)).toBeNull()

    await runEventDispatch(job(eventId, 2), { resolve: resolvesTo([email(1), email(2)]) })
    expect(await publishCount(incident.id)).toBe(2)

    // A redelivered job finds the event published and changes nothing.
    await runEventDispatch(job(eventId, 3), {
      resolve: resolvesTo([email(1), email(2), email(3), email(4)]),
    })
    expect(await publishCount(incident.id)).toBe(2)
  })

  it('stores 0 when the send chose nobody', async () => {
    const incident = await publish()
    const [eventId] = await eventOf('status.incident_created', incident.id)

    await runEventDispatch(job(eventId), { resolve: resolvesTo([bell]) })

    expect(await publishCount(incident.id)).toBe(0)
  })

  it('stores nothing for a publish without "Email subscribers"', async () => {
    const incident = await publish(false)
    const [eventId] = await eventOf('status.incident_created', incident.id)

    await runEventDispatch(job(eventId), { resolve: resolvesTo([]) })

    expect(await publishCount(incident.id)).toBeNull()
  })

  it('stores nothing when a best-effort pass may have dropped the emails', async () => {
    const incident = await publish()
    const [eventId] = await eventOf('status.incident_created', incident.id)

    await runEventDispatch(job(eventId, 10), { resolve: resolvesTo([email(1)]) })

    expect(await publishCount(incident.id)).toBeNull()
  })

  it('stores the count on an update posted with "Notify subscribers", and only there', async () => {
    const incident = await publish(false)
    for (const notifySubscribers of [true, false]) {
      await postIncidentUpdate(
        incident.id,
        { status: 'identified', body: 'Found it.', notifySubscribers },
        { principalId: author }
      )
    }
    const [notified, quiet] = await eventOf('status.incident_updated', incident.id)

    await runEventDispatch(job(notified), { resolve: resolvesTo([email(1), email(2)]) })
    await runEventDispatch(job(quiet), { resolve: resolvesTo([]) })

    // The publish row, the notified update, the quiet one.
    expect(await updateCounts(incident.id)).toEqual([null, 2, null])
    expect(await publishCount(incident.id)).toBeNull()
  })

  describe('writing the number', () => {
    const tx = testDb as unknown as Transaction
    const published = (id: StatusIncidentId) =>
      ({
        type: 'status.incident_created',
        data: { incident: { id, notifySubscribers: true } },
      }) as unknown as EventData
    const updated = (incidentId: StatusIncidentId, updateId: string) =>
      ({
        type: 'status.incident_updated',
        data: { incidentId, updateId, notifySubscribers: true },
      }) as unknown as EventData

    async function notifiedUpdate(incidentId: StatusIncidentId) {
      await postIncidentUpdate(
        incidentId,
        { status: 'identified', body: 'Found it.', notifySubscribers: true },
        { principalId: author }
      )
      const [, update] = await testDb
        .select({ id: statusIncidentUpdates.id })
        .from(statusIncidentUpdates)
        .where(eq(statusIncidentUpdates.incidentId, incidentId))
        .orderBy(asc(statusIncidentUpdates.createdAt), asc(statusIncidentUpdates.id))
      return update.id
    }

    it('keeps the first number stored for a publish', async () => {
      const incident = await publish()
      await recordNotifiedRecipientCount(published(incident.id), [email(1), email(2)], tx)
      await recordNotifiedRecipientCount(published(incident.id), [email(1), email(2), email(3)], tx)
      expect(await publishCount(incident.id)).toBe(2)
    })

    it('keeps the first number stored for an update', async () => {
      const incident = await publish(false)
      const updateId = await notifiedUpdate(incident.id)
      await recordNotifiedRecipientCount(updated(incident.id, updateId), [email(1)], tx)
      await recordNotifiedRecipientCount(updated(incident.id, updateId), [email(1), email(2)], tx)
      expect(await updateCounts(incident.id)).toEqual([null, 1])
    })

    it('stores nothing on an update not stamped as emailed', async () => {
      const incident = await publish(false)
      const updateId = await notifiedUpdate(incident.id)
      await testDb
        .update(statusIncidentUpdates)
        .set({ notifiedAt: null })
        .where(eq(statusIncidentUpdates.id, updateId as never))
      await recordNotifiedRecipientCount(updated(incident.id, updateId), [email(1)], tx)
      expect(await updateCounts(incident.id)).toEqual([null, null])
    })
  })
})
