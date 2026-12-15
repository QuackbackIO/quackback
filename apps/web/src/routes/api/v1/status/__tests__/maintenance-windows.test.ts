/**
 * The REST surface of maintenance windows: each call gated on
 * status_page.publish, the create defaults, a PATCH that edits and pauses,
 * and refusals from the domain passed through as 400 and 404.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'

const withApiKeyAuth = vi.hoisted(() => vi.fn(async () => ({ principalId: 'principal_1' })))
const domain = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  pause: vi.fn(),
  remove: vi.fn(),
}))

vi.mock('@/lib/server/domains/api/auth', () => ({ withApiKeyAuth }))
vi.mock('@/lib/server/domains/status', () => ({
  listMaintenanceWindows: (...a: unknown[]) => domain.list(...a),
  getMaintenanceWindow: (...a: unknown[]) => domain.get(...a),
  createMaintenanceWindow: (...a: unknown[]) => domain.create(...a),
  updateMaintenanceWindow: (...a: unknown[]) => domain.update(...a),
  setMaintenanceWindowPaused: (...a: unknown[]) => domain.pause(...a),
  deleteMaintenanceWindow: (...a: unknown[]) => domain.remove(...a),
}))

import {
  createMaintenanceWindowHandler,
  deleteMaintenanceWindowHandler,
  listMaintenanceWindowsHandler,
  updateMaintenanceWindowHandler,
} from '../-maintenance-window-handlers'
import { PERMISSIONS } from '@/lib/shared/permissions'

const WINDOW = 'status_window_01h455vb4pex5vsknk084sn02q'
const MONITOR = 'status_component_01h455vb4pex5vsknk084sn02q'

const view = {
  id: WINDOW,
  title: 'Database patching',
  message: 'Checkout may be slow.',
  componentIds: [MONITOR],
  monitors: [{ id: MONITOR, name: 'Checkout API health', publicName: 'Checkout API' }],
  postOnStatusPage: true,
  startsOn: '2026-12-06',
  startTime: '02:00',
  timezone: 'Europe/London',
  durationMinutes: 30,
  repeat: 'weekly',
  repeatDays: [0],
  pausedAt: null,
  occurrenceStartAt: new Date('2026-12-06T02:00:00Z'),
  occurrenceEndAt: new Date('2026-12-06T02:30:00Z'),
  lastEndedAt: null,
  incidentId: 'status_incident_01h455vb4pex5vsknk084sn02q',
  announcedAt: new Date('2026-12-02T10:00:00Z'),
  state: 'upcoming',
  createdAt: new Date('2026-12-02T10:00:00Z'),
  updatedAt: new Date('2026-12-02T10:00:00Z'),
}

function req(method: string, body?: unknown) {
  return new Request(`http://test/api/v1/status/maintenance-windows`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  domain.list.mockResolvedValue({ windows: [view], unowned: [] })
  domain.get.mockResolvedValue(view)
  domain.create.mockResolvedValue(view)
  domain.update.mockResolvedValue(view)
  domain.pause.mockResolvedValue({ ...view, pausedAt: new Date(), state: 'paused' })
  domain.remove.mockResolvedValue(undefined)
})

describe('maintenance windows over REST', () => {
  it('lists windows with status_page.publish', async () => {
    const res = await listMaintenanceWindowsHandler(req('GET'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data[0]).toMatchObject({
      id: WINDOW,
      monitorIds: [MONITOR],
      paused: false,
      state: 'upcoming',
      nextStartAt: '2026-12-06T02:00:00.000Z',
    })
    expect(withApiKeyAuth).toHaveBeenCalledWith(expect.anything(), {
      permission: PERMISSIONS.STATUS_PAGE_PUBLISH,
    })
  })

  it('creates as the key creator, posted in UTC once by default', async () => {
    const res = await createMaintenanceWindowHandler(
      req('POST', {
        title: 'Database patching',
        message: 'Checkout may be slow.',
        monitorIds: [MONITOR],
        startsOn: '2026-12-06',
        startTime: '02:00',
        durationMinutes: 30,
      })
    )
    expect(res.status).toBe(201)
    expect(domain.create).toHaveBeenCalledWith(
      {
        title: 'Database patching',
        message: 'Checkout may be slow.',
        componentIds: [MONITOR],
        postOnStatusPage: true,
        startsOn: '2026-12-06',
        startTime: '02:00',
        timezone: 'UTC',
        durationMinutes: 30,
        repeat: 'none',
        repeatDays: [],
      },
      { principalId: 'principal_1' }
    )
  })

  it('refuses a body that is not a window, and passes on what the domain refuses', async () => {
    const bad = await createMaintenanceWindowHandler(req('POST', { title: 'x' }))
    expect(bad.status).toBe(400)
    expect(domain.create).not.toHaveBeenCalled()

    domain.create.mockRejectedValueOnce(
      new ValidationError('VALIDATION_ERROR', 'This window ends in the past.')
    )
    const past = await createMaintenanceWindowHandler(
      req('POST', {
        title: 'x',
        monitorIds: [MONITOR],
        startsOn: '2020-01-01',
        startTime: '02:00',
        durationMinutes: 30,
        postOnStatusPage: false,
      })
    )
    expect(past.status).toBe(400)
  })

  it('PATCH edits and pauses before reconciling the incident', async () => {
    domain.update.mockResolvedValueOnce({ ...view, pausedAt: new Date(), state: 'paused' })
    const res = await updateMaintenanceWindowHandler(
      req('PATCH', { title: 'Patching', paused: true }),
      WINDOW
    )
    expect(res.status).toBe(200)
    expect(domain.update).toHaveBeenCalledWith(WINDOW, { title: 'Patching', paused: true })
    expect(domain.pause).not.toHaveBeenCalled()
    expect((await res.json()).data.paused).toBe(true)
  })

  it('PATCH with only paused leaves the fields alone', async () => {
    await updateMaintenanceWindowHandler(req('PATCH', { paused: true }), WINDOW)
    expect(domain.update).not.toHaveBeenCalled()
    expect(domain.pause).toHaveBeenCalledWith(WINDOW, true)
  })

  it('deletes, and answers 404 for a window that is gone', async () => {
    expect((await deleteMaintenanceWindowHandler(req('DELETE'), WINDOW)).status).toBe(204)
    domain.remove.mockRejectedValueOnce(
      new NotFoundError('STATUS_WINDOW_NOT_FOUND', 'Maintenance window not found')
    )
    expect((await deleteMaintenanceWindowHandler(req('DELETE'), WINDOW)).status).toBe(404)
    const wrong = await deleteMaintenanceWindowHandler(req('DELETE'), MONITOR)
    expect(wrong.status).toBe(400)
  })
})
