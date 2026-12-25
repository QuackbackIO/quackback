import { describe, it, expect, vi, beforeEach } from 'vitest'

const incrementBuckets = vi.fn()
const bucketRetryAfter = vi.fn()
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBuckets: (...args: unknown[]) => incrementBuckets(...args),
  bucketRetryAfter: (...args: unknown[]) => bucketRetryAfter(...args),
}))

const runMonitorProbe = vi.fn()
vi.mock('../probe-monitor', () => ({
  runMonitorProbe: (...args: unknown[]) => runMonitorProbe(...args),
}))

const canUseCheckedMonitors = vi.fn()
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  canUseCheckedMonitors: () => canUseCheckedMonitors(),
}))

const findStatusMonitorSecrets = vi.fn()
vi.mock('../../status.monitors', () => ({
  findStatusMonitorSecrets: (...args: unknown[]) => findStatusMonitorSecrets(...args),
}))

const { runTestNow } = await import('../test-now')

const PROBE = { url: 'https://acme.example.com/health' }
const PRINCIPAL = 'principal_01h455vb4pex5vsknk084sn02q'

beforeEach(() => {
  incrementBuckets.mockReset()
  bucketRetryAfter.mockReset()
  runMonitorProbe.mockReset()
  runMonitorProbe.mockResolvedValue({ outcome: 'up', cause: null })
  bucketRetryAfter.mockResolvedValue(42)
  canUseCheckedMonitors.mockReset()
  canUseCheckedMonitors.mockResolvedValue(true)
  findStatusMonitorSecrets.mockReset()
  findStatusMonitorSecrets.mockResolvedValue([])
})

describe('runTestNow', () => {
  it('counts the workspace and the principal, per minute and per day, in one round trip', async () => {
    incrementBuckets.mockResolvedValue([1, 1, 1, 1])
    const response = await runTestNow(PROBE, PRINCIPAL)
    expect(response).toEqual({ ok: true, result: { outcome: 'up', cause: null } })
    expect(incrementBuckets).toHaveBeenCalledTimes(1)
    expect(incrementBuckets.mock.calls[0][0]).toEqual([
      { key: 'status:monitor-test:workspace:minute', windowSeconds: 60 },
      { key: 'status:monitor-test:workspace:day', windowSeconds: 86_400 },
      { key: `status:monitor-test:principal:${PRINCIPAL}:minute`, windowSeconds: 60 },
      { key: `status:monitor-test:principal:${PRINCIPAL}:day`, windowSeconds: 86_400 },
    ])
    expect(runMonitorProbe).toHaveBeenCalledWith({ type: 'http', request: PROBE })
  })

  it.each([
    ['the workspace minute', [11, 11, 1, 1], 0],
    ['the workspace day', [1, 101, 1, 1], 1],
    ['the principal minute', [1, 1, 11, 11], 2],
    ['the principal day', [1, 1, 1, 101], 3],
  ])('refuses past %s cap without probing', async (_label, counts, tripped) => {
    incrementBuckets.mockResolvedValue(counts)
    const response = await runTestNow(PROBE, PRINCIPAL)
    expect(response).toEqual({ ok: false, code: 'RATE_LIMITED', retryAfterSeconds: 42 })
    expect(bucketRetryAfter).toHaveBeenCalledWith(incrementBuckets.mock.calls[0][0][tripped])
    expect(runMonitorProbe).not.toHaveBeenCalled()
  })

  it('allows exactly the cap', async () => {
    incrementBuckets.mockResolvedValue([10, 100, 10, 100])
    expect((await runTestNow(PROBE, PRINCIPAL)).ok).toBe(true)
  })

  it('is not available when the plan has no checked monitors, and spends no budget', async () => {
    canUseCheckedMonitors.mockResolvedValue(false)
    const response = await runTestNow(PROBE, PRINCIPAL)
    expect(response).toEqual({ ok: false, code: 'NOT_AVAILABLE' })
    expect(incrementBuckets).not.toHaveBeenCalled()
    expect(runMonitorProbe).not.toHaveBeenCalled()
  })

  it('refuses when the counter store fails, rather than probing unmetered', async () => {
    incrementBuckets.mockResolvedValue([null, null, null, null])
    const response = await runTestNow(PROBE, PRINCIPAL)
    expect(response).toMatchObject({ ok: false, code: 'RATE_LIMITED' })
    expect(runMonitorProbe).not.toHaveBeenCalled()
  })

  it("adds a saved monitor's stored secrets, marked secret, after the form's own headers", async () => {
    incrementBuckets.mockResolvedValue([1, 1, 1, 1])
    findStatusMonitorSecrets.mockResolvedValue([
      { name: 'Authorization', value: 'Bearer stored' },
      { name: 'X-Api-Key', value: 'stored-key' },
    ])
    const monitorId = 'status_component_01h455vb4pex5vsknk084sn02q'
    await runTestNow(
      { ...PROBE, headers: [{ name: 'x-api-key', value: 'typed' }] },
      PRINCIPAL,
      monitorId as never
    )
    expect(findStatusMonitorSecrets).toHaveBeenCalledWith(monitorId, PROBE.url)
    expect(runMonitorProbe).toHaveBeenCalledWith({
      type: 'http',
      request: {
        ...PROBE,
        headers: [
          { name: 'x-api-key', value: 'typed' },
          { name: 'Authorization', value: 'Bearer stored', secret: true },
        ],
      },
    })
  })

  it('leaves out a removed secret when testing an edit and never forwards the selection', async () => {
    incrementBuckets.mockResolvedValue([1, 1, 1, 1])
    findStatusMonitorSecrets.mockResolvedValue([
      { name: 'Authorization', value: 'Bearer stored' },
      { name: 'X-Api-Key', value: 'stored-key' },
    ])
    const id = 'status_component_01h455vb4pex5vsknk084sn02q' as never
    await runTestNow(PROBE, PRINCIPAL, id, ['x-api-key', 'Absent'])
    expect(findStatusMonitorSecrets).toHaveBeenCalledWith(id, PROBE.url)
    expect(runMonitorProbe).toHaveBeenCalledWith({
      type: 'http',
      request: { ...PROBE, headers: [{ name: 'X-Api-Key', value: 'stored-key', secret: true }] },
    })
  })

  it('reads no stored secrets without a monitor id', async () => {
    incrementBuckets.mockResolvedValue([1, 1, 1, 1])
    await runTestNow(PROBE, PRINCIPAL)
    expect(findStatusMonitorSecrets).not.toHaveBeenCalled()
  })

  it('runs a Port or DNS check as its type, metered the same, with no secrets', async () => {
    incrementBuckets.mockResolvedValue([1, 1, 1, 1])
    const monitorId = 'status_component_01h455vb4pex5vsknk084sn02q' as never
    await runTestNow({ type: 'port', host: 'db.example.com', port: 5432 }, PRINCIPAL, monitorId)
    expect(runMonitorProbe).toHaveBeenLastCalledWith({
      type: 'port',
      request: { host: 'db.example.com', port: 5432 },
    })
    await runTestNow({ type: 'dns', host: 'example.com', recordType: 'A' }, PRINCIPAL, monitorId)
    expect(runMonitorProbe).toHaveBeenLastCalledWith({
      type: 'dns',
      request: { host: 'example.com', recordType: 'A' },
    })
    expect(incrementBuckets).toHaveBeenCalledTimes(2)
    expect(findStatusMonitorSecrets).not.toHaveBeenCalled()
  })
})
