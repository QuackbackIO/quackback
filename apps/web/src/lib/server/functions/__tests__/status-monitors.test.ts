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

vi.mock('../auth-helpers', () => ({
  requireAuth: vi.fn().mockResolvedValue({ principal: { id: 'principal_1' } }),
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
vi.mock('@/lib/server/domains/status', () => ({
  rotateHeartbeatPingUrl: (...a: unknown[]) => rotateHeartbeatPingUrl(...a),
  createStatusComponent: (...a: unknown[]) => createStatusComponent(...a),
  updateStatusComponent: (...a: unknown[]) => updateStatusComponent(...a),
  setStatusMonitorPaused: (...a: unknown[]) => setStatusMonitorPaused(...a),
}))

const runTestNow = vi.fn()
vi.mock('@/lib/server/domains/status/monitor/test-now', () => ({
  runTestNow: (...a: unknown[]) => runTestNow(...a),
}))

import {
  createStatusComponentFn,
  rotateStatusHeartbeatPingUrlFn,
  setStatusMonitorPausedFn,
  testStatusMonitorNowFn,
  updateStatusComponentFn,
} from '../status'

type Handler = (args: { data: Record<string, unknown> }) => Promise<unknown>
const call = (fn: unknown, data: Record<string, unknown>) => (fn as Handler)({ data })

const ID = 'status_component_01h455vb4pex5vsknk084sn02q'
const HTTP = { checkType: 'http', check: { url: 'https://example.com/health' } }

beforeEach(() => {
  vi.clearAllMocks()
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
      ID
    )
  })
})
