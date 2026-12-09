/**
 * The REST surface of a monitor's Not posted incident: each action gated on
 * status_page.publish. Post and Post as past incident go through the
 * unattended post guard (no person is looking), a hold answered as a BLOCKED
 * refusal with its reason; the other actions are passed to the domain with
 * the key's creator. Refusals carry their own codes, and a monitor's
 * downtimes are listed with their drafts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const withApiKeyAuth = vi.hoisted(() => vi.fn(async () => ({ principalId: 'principal_1' })))
const domain = vi.hoisted(() => ({
  post: vi.fn(),
  past: vi.fn(),
  snooze: vi.fn(),
  dismiss: vi.fn(),
  undo: vi.fn(),
  list: vi.fn(),
}))

vi.mock('@/lib/server/domains/api/auth', () => ({ withApiKeyAuth }))
vi.mock('@/lib/server/domains/status', () => ({
  postDowntimeGuarded: (...a: unknown[]) => domain.post(...a),
  postDowntimeAsPastIncidentGuarded: (...a: unknown[]) => domain.past(...a),
  snoozeDowntime: (...a: unknown[]) => domain.snooze(...a),
  dismissDowntime: (...a: unknown[]) => domain.dismiss(...a),
  undoDismissDowntime: (...a: unknown[]) => domain.undo(...a),
  listMonitorDowntimes: (...a: unknown[]) => domain.list(...a),
}))

import { downtimeActionHandler, listDowntimesHandler } from '../-downtime-handlers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { DowntimeRefusalSchema } from '@/lib/server/domains/api/schemas/status-downtimes'

const DOWNTIME = 'status_downtime_01h455vb4pex5vsknk084sn02q'
const MONITOR = 'status_component_01h455vb4pex5vsknk084sn02q'
const INCIDENT = 'status_incident_01h455vb4pex5vsknk084sn02q'

function req(method: string, body?: unknown, query = '') {
  return new Request(`http://test/api/v1/status/downtimes/${DOWNTIME}/x${query}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const fn of [domain.dismiss, domain.undo, domain.snooze]) fn.mockResolvedValue({ ok: true })
  domain.post.mockResolvedValue({ ok: true, incidentId: INCIDENT, emailed: true })
  domain.past.mockResolvedValue({ ok: true, incidentId: INCIDENT, emailed: false })
})

describe('person actions on a downtime', () => {
  it('posts through the unattended post guard, with status_page.publish', async () => {
    const res = await downtimeActionHandler(
      req('POST', { notifySubscribers: false }),
      DOWNTIME,
      'post'
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: { incidentId: INCIDENT, emailed: true } })
    expect(withApiKeyAuth).toHaveBeenCalledWith(expect.anything(), {
      permission: PERMISSIONS.STATUS_PAGE_PUBLISH,
    })
    expect(domain.post).toHaveBeenCalledWith(DOWNTIME, { notifySubscribers: false })
  })

  it('posts a recovered one as a past incident, with no body at all', async () => {
    const res = await downtimeActionHandler(req('POST'), DOWNTIME, 'past-incident')
    expect(res.status).toBe(200)
    expect(domain.past).toHaveBeenCalledWith(DOWNTIME, {})
  })

  it('snoozes until a time', async () => {
    const until = '2026-12-01T10:15:00Z'
    const res = await downtimeActionHandler(req('POST', { until }), DOWNTIME, 'snooze')
    expect(res.status).toBe(200)
    expect(domain.snooze).toHaveBeenCalledWith(DOWNTIME, 'principal_1', new Date(until))
  })

  it('refuses a snooze until a year the database cannot keep', async () => {
    const res = await downtimeActionHandler(
      req('POST', { until: '0020-02-29T00:00:00Z' }),
      DOWNTIME,
      'snooze'
    )
    expect(res.status).toBe(400)
    expect(domain.snooze).not.toHaveBeenCalled()
  })

  it('refuses a body that is not JSON, rather than posting with the defaults', async () => {
    const res = await downtimeActionHandler(
      new Request('http://test/api/v1/status/downtimes/x/post', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"notifySubscribers": false',
      }),
      DOWNTIME,
      'post'
    )
    expect(res.status).toBe(400)
    expect(domain.post).not.toHaveBeenCalled()
  })

  it('refuses a snooze with no time as a bad request', async () => {
    const res = await downtimeActionHandler(req('POST', {}), DOWNTIME, 'snooze')
    expect(res.status).toBe(400)
    expect(domain.snooze).not.toHaveBeenCalled()
  })

  it('dismisses and undoes', async () => {
    expect((await downtimeActionHandler(req('POST'), DOWNTIME, 'dismiss')).status).toBe(200)
    expect(domain.dismiss).toHaveBeenCalledWith(DOWNTIME, 'principal_1')
    expect((await downtimeActionHandler(req('DELETE'), DOWNTIME, 'undo-dismiss')).status).toBe(200)
    expect(domain.undo).toHaveBeenCalledWith(DOWNTIME)
  })

  it('answers a refusal with its own code', async () => {
    domain.post.mockResolvedValue({
      ok: false,
      code: 'ALREADY_POSTED',
      postedAt: new Date('2026-12-01T09:51:00Z'),
      message: 'This incident was already posted.',
    })
    const res = await downtimeActionHandler(req('POST'), DOWNTIME, 'post')
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: {
        code: 'ALREADY_POSTED',
        message: 'This incident was already posted.',
        details: { postedAt: '2026-12-01T09:51:00.000Z' },
      },
    })
    domain.snooze.mockResolvedValue({ ok: false, code: 'INVALID_TIME', message: 'Choose a time' })
    const late = await downtimeActionHandler(
      req('POST', { until: '2026-12-01T10:15:00Z' }),
      DOWNTIME,
      'snooze'
    )
    expect(late.status).toBe(400)
    domain.dismiss.mockResolvedValue({ ok: false, code: 'NOT_FOUND', message: 'Gone' })
    expect((await downtimeActionHandler(req('POST'), DOWNTIME, 'dismiss')).status).toBe(404)
  })

  it('answers a post the guard held back as a 409 BLOCKED naming the reason', async () => {
    domain.post.mockResolvedValue({
      ok: false,
      code: 'BLOCKED',
      reason: 'never_up',
      postAt: new Date('2026-12-01T10:00:00Z'),
      message: 'Not posted: the monitor has not been up once.',
    })
    const res = await downtimeActionHandler(req('POST'), DOWNTIME, 'post')
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body).toEqual({
      error: {
        code: 'BLOCKED',
        message: 'Not posted: the monitor has not been up once.',
        details: { reason: 'never_up', postAt: '2026-12-01T10:00:00.000Z' },
      },
    })
    // The documented refusal describes it, details and all.
    expect(DowntimeRefusalSchema.parse(body)).toEqual(body)
  })

  it('answers a Snooze on one that does not post by itself as a 409 HELD naming the reason', async () => {
    domain.snooze.mockResolvedValue({
      ok: false,
      code: 'HELD',
      reason: 'never_up',
      message: 'This incident does not post by itself, so there is nothing to snooze.',
    })
    const res = await downtimeActionHandler(
      req('POST', { until: '2026-12-01T10:00:00Z' }),
      DOWNTIME,
      'snooze'
    )
    expect(res.status).toBe(409)
    const body = await res.json()
    expect(body).toEqual({
      error: {
        code: 'HELD',
        message: 'This incident does not post by itself, so there is nothing to snooze.',
        details: { reason: 'never_up' },
      },
    })
    expect(DowntimeRefusalSchema.parse(body)).toEqual(body)
  })

  it('refuses an id that is not a downtime', async () => {
    const res = await downtimeActionHandler(req('POST'), MONITOR, 'post')
    expect(res.status).toBe(400)
    expect(domain.post).not.toHaveBeenCalled()
  })
})

describe("a monitor's downtimes", () => {
  it('lists them newest first with their drafts, paged', async () => {
    const at = new Date('2026-12-01T09:41:00Z')
    domain.list.mockResolvedValue({
      items: [
        {
          id: DOWNTIME,
          componentId: MONITOR,
          state: 'not_posted',
          startedAt: at,
          confirmedAt: at,
          endedAt: null,
          endReason: null,
          rootCause: 'HTTP 503',
          postAt: new Date('2026-12-01T09:51:00Z'),
          snoozedUntil: null,
          snoozedBy: null,
          dismissedAt: null,
          dismissedBy: null,
          postedAt: null,
          postedBy: null,
          incidentId: null,
          postBlockedReason: null,
          draftTitle: 'Checkout API is unavailable',
          draftBody: 'We are investigating.',
        },
      ],
      hasMore: true,
    })
    const res = await listDowntimesHandler(
      new Request(`http://test/api/v1/status/monitors/${MONITOR}/downtimes?limit=1`),
      MONITOR
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data[0]).toMatchObject({
      id: DOWNTIME,
      monitorId: MONITOR,
      state: 'not_posted',
      postAt: '2026-12-01T09:51:00.000Z',
      draftTitle: 'Checkout API is unavailable',
    })
    expect(body.meta.pagination.hasMore).toBe(true)
    expect(domain.list).toHaveBeenCalledWith(MONITOR, { offset: 0, limit: 1 })
    expect(withApiKeyAuth).toHaveBeenCalledWith(expect.anything(), {
      permission: PERMISSIONS.STATUS_PAGE_PUBLISH,
    })
  })
})
