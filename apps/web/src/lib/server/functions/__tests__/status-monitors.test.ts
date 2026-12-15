/**
 * The monitor server functions: a hidden monitor is not a public line, the
 * monitor settings reach the domain, pause goes through, and Test now on a
 * saved monitor passes its id so its stored secrets are used.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      handler: (fn: unknown) => fn,
    }
    return chain
  },
}))

const requireAuth = vi.fn()
vi.mock('../auth-helpers', () => ({
  requireAuth: (...a: unknown[]) => requireAuth(...a),
  getOptionalAuth: vi.fn(),
  policyActorFromAuth: vi.fn(),
}))
vi.mock('../portal-access', () => ({ resolvePortalAccessForRequest: vi.fn() }))
vi.mock('@/lib/server/domains/settings/settings.status', () => ({
  getStatusSettings: vi.fn(),
  updateStatusSettings: vi.fn(),
}))

const enforceStatusComponentLimit = vi.fn()
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  enforceStatusComponentLimit: () => enforceStatusComponentLimit(),
}))

const createStatusComponent = vi.fn()
const updateStatusComponent = vi.fn()
const setStatusMonitorPaused = vi.fn()
const rotateHeartbeatPingUrl = vi.fn()
const postDowntime = vi.fn()
const postDowntimeAsPastIncident = vi.fn()
const snoozeDowntime = vi.fn()
const dismissDowntime = vi.fn()
const undoDismissDowntime = vi.fn()
const listStatusComponentGroupsWithComponents = vi.fn()
const listUngroupedStatusComponents = vi.fn()
vi.mock('@/lib/server/domains/status', () => ({
  listStatusComponentGroupsWithComponents: () => listStatusComponentGroupsWithComponents(),
  listUngroupedStatusComponents: () => listUngroupedStatusComponents(),
  rotateHeartbeatPingUrl: (...a: unknown[]) => rotateHeartbeatPingUrl(...a),
  createStatusComponent: (...a: unknown[]) => createStatusComponent(...a),
  updateStatusComponent: (...a: unknown[]) => updateStatusComponent(...a),
  setStatusMonitorPaused: (...a: unknown[]) => setStatusMonitorPaused(...a),
  postDowntime: (...a: unknown[]) => postDowntime(...a),
  postDowntimeAsPastIncident: (...a: unknown[]) => postDowntimeAsPastIncident(...a),
  snoozeDowntime: (...a: unknown[]) => snoozeDowntime(...a),
  dismissDowntime: (...a: unknown[]) => dismissDowntime(...a),
  undoDismissDowntime: (...a: unknown[]) => undoDismissDowntime(...a),
}))

const runTestNow = vi.fn()
vi.mock('@/lib/server/domains/status/monitor/test-now', () => ({
  runTestNow: (...a: unknown[]) => runTestNow(...a),
}))

import {
  createStatusComponentFn,
  dismissStatusDowntimeFn,
  listStatusComponentChoicesFn,
  postStatusDowntimeAsPastIncidentFn,
  postStatusDowntimeFn,
  rotateStatusHeartbeatPingUrlFn,
  setStatusMonitorPausedFn,
  snoozeStatusDowntimeFn,
  testStatusMonitorNowFn,
  undoDismissStatusDowntimeFn,
  updateStatusComponentFn,
} from '../status'

type Handler = (args: { data: Record<string, unknown> }) => Promise<unknown>
const call = (fn: unknown, data: Record<string, unknown>) => (fn as Handler)({ data })

const ID = 'status_component_01h455vb4pex5vsknk084sn02q'
const HTTP = { checkType: 'http', check: { url: 'https://example.com/health' } }

beforeEach(() => {
  vi.clearAllMocks()
  requireAuth.mockResolvedValue({ principal: { id: 'principal_1' } })
})

describe('monitor server functions', () => {
  it('create checks the public line cap for a visible monitor and passes its settings', async () => {
    await call(createStatusComponentFn, { name: 'Acme API', monitor: HTTP })
    expect(enforceStatusComponentLimit).toHaveBeenCalledTimes(1)
    expect(createStatusComponent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Acme API', monitor: HTTP })
    )
  })

  it('a hidden monitor is not a public line', async () => {
    await call(createStatusComponentFn, {
      name: 'Acme API',
      monitor: { ...HTTP, visibility: 'hidden' },
    })
    expect(enforceStatusComponentLimit).not.toHaveBeenCalled()
    expect(createStatusComponent).toHaveBeenCalled()
  })

  it('edit passes the monitor settings', async () => {
    await call(updateStatusComponentFn, { id: ID, monitor: { publicName: 'API' } })
    expect(updateStatusComponent).toHaveBeenCalledWith(
      ID,
      expect.objectContaining({ monitor: { publicName: 'API' } })
    )
  })

  it('pause passes through', async () => {
    await call(setStatusMonitorPausedFn, { id: ID, paused: true })
    expect(setStatusMonitorPaused).toHaveBeenCalledWith(ID, true)
  })

  it('rotate returns the new ping URL', async () => {
    rotateHeartbeatPingUrl.mockResolvedValue({ pingUrl: 'https://acme.example.com/p' })
    expect(await call(rotateStatusHeartbeatPingUrlFn, { id: ID })).toEqual({
      pingUrl: 'https://acme.example.com/p',
    })
    expect(rotateHeartbeatPingUrl).toHaveBeenCalledWith(ID)
  })

  it('create passes Heartbeat settings', async () => {
    const monitor = { checkType: 'heartbeat', intervalSeconds: 3600, graceSeconds: 600 }
    await call(createStatusComponentFn, { name: 'Nightly backup', monitor })
    expect(createStatusComponent).toHaveBeenCalledWith(expect.objectContaining({ monitor }))
  })

  it("Test now passes a saved monitor's id apart from the request", async () => {
    await call(testStatusMonitorNowFn, { url: 'https://example.com/health', monitorId: ID })
    expect(runTestNow).toHaveBeenCalledWith(
      { url: 'https://example.com/health' },
      'principal_1',
      ID,
      undefined
    )
  })

  it('keeps the selected stored headers separate from the draft probe request', async () => {
    await call(testStatusMonitorNowFn, {
      url: 'https://example.com/health',
      monitorId: ID,
      retainedSecretHeaders: ['Authorization'],
    })
    expect(runTestNow).toHaveBeenCalledWith(
      { url: 'https://example.com/health' },
      'principal_1',
      ID,
      ['Authorization']
    )
  })

  it('Test now passes a Port or DNS check through as its type', async () => {
    await call(testStatusMonitorNowFn, { type: 'port', host: 'db.example.com', port: 5432 })
    expect(runTestNow).toHaveBeenLastCalledWith(
      { type: 'port', host: 'db.example.com', port: 5432 },
      'principal_1',
      undefined,
      undefined
    )
    await call(testStatusMonitorNowFn, { type: 'dns', host: 'example.com', recordType: 'MX' })
    expect(runTestNow).toHaveBeenLastCalledWith(
      { type: 'dns', host: 'example.com', recordType: 'MX' },
      'principal_1',
      undefined,
      undefined
    )
  })
})

describe("a monitor's Not posted incident", () => {
  const DOWNTIME = 'status_downtime_01h455vb4pex5vsknk084sn02q'
  const PUBLISH = { permission: 'status_page.publish' }

  it('Post passes the poster and the email choice', async () => {
    postDowntime.mockResolvedValue({ ok: true, incidentId: 'status_incident_1', emailed: false })
    const result = await call(postStatusDowntimeFn, { id: DOWNTIME, notifySubscribers: false })
    expect(requireAuth).toHaveBeenCalledWith(PUBLISH)
    expect(postDowntime).toHaveBeenCalledWith(DOWNTIME, 'principal_1', { notifySubscribers: false })
    expect(result).toEqual({ ok: true, incidentId: 'status_incident_1', emailed: false })
  })

  it('a refusal comes back as a value, its time as an ISO string', async () => {
    const postedAt = new Date('2026-12-01T09:51:00Z')
    postDowntime.mockResolvedValue({
      ok: false,
      code: 'ALREADY_POSTED',
      postedAt,
      message: 'This incident was already posted.',
    })
    expect(await call(postStatusDowntimeFn, { id: DOWNTIME })).toEqual({
      ok: false,
      code: 'ALREADY_POSTED',
      postedAt: '2026-12-01T09:51:00.000Z',
      message: 'This incident was already posted.',
    })
  })

  it('Post as past incident passes the poster and the email choice', async () => {
    postDowntimeAsPastIncident.mockResolvedValue({ ok: true })
    await call(postStatusDowntimeAsPastIncidentFn, { id: DOWNTIME, notifySubscribers: true })
    expect(requireAuth).toHaveBeenCalledWith(PUBLISH)
    expect(postDowntimeAsPastIncident).toHaveBeenCalledWith(DOWNTIME, 'principal_1', {
      notifySubscribers: true,
    })
  })

  it('Snooze passes the time it was given', async () => {
    snoozeDowntime.mockResolvedValue({ ok: true })
    await call(snoozeStatusDowntimeFn, { id: DOWNTIME, until: '2026-12-01T10:15:00Z' })
    expect(requireAuth).toHaveBeenCalledWith(PUBLISH)
    expect(snoozeDowntime).toHaveBeenCalledWith(DOWNTIME, 'principal_1', '2026-12-01T10:15:00Z')
  })

  it('Not an outage and its undo pass through', async () => {
    dismissDowntime.mockResolvedValue({ ok: true })
    undoDismissDowntime.mockResolvedValue({ ok: true })
    await call(dismissStatusDowntimeFn, { id: DOWNTIME })
    await call(undoDismissStatusDowntimeFn, { id: DOWNTIME })
    expect(dismissDowntime).toHaveBeenCalledWith(DOWNTIME, 'principal_1')
    expect(undoDismissDowntime).toHaveBeenCalledWith(DOWNTIME)
    expect(requireAuth).toHaveBeenCalledTimes(2)
    expect(requireAuth).toHaveBeenNthCalledWith(1, PUBLISH)
    expect(requireAuth).toHaveBeenNthCalledWith(2, PUBLISH)
  })

  it('nothing runs when the caller lacks the permission', async () => {
    requireAuth.mockRejectedValue(new Error('forbidden'))
    await expect(call(postStatusDowntimeFn, { id: DOWNTIME })).rejects.toThrow('forbidden')
    expect(postDowntime).not.toHaveBeenCalled()
  })
})

describe('the affected services picker', () => {
  it('never hands a publisher a checked URL with its credentials or query values', async () => {
    requireAuth.mockResolvedValue({ principal: { id: 'principal_1' } })
    listStatusComponentGroupsWithComponents.mockResolvedValue([])
    listUngroupedStatusComponents.mockResolvedValue([
      {
        id: ID,
        name: 'Acme API health',
        publicName: 'Acme API',
        checkConfig: { url: 'https://ops:hunter2@example.com/health?token=s3cret#top' },
      },
      { id: 'status_component_2', name: 'Manual', publicName: null, checkConfig: null },
    ])
    const result = (await (
      listStatusComponentChoicesFn as unknown as () => Promise<unknown>
    )()) as {
      ungrouped: Array<{ url: string | null }>
    }
    expect(result.ungrouped.map((c) => c.url)).toEqual([
      'https://example.com/health?token=redacted',
      null,
    ])
    expect(JSON.stringify(result)).not.toContain('hunter2')
    expect(JSON.stringify(result)).not.toContain('s3cret')
  })
})
