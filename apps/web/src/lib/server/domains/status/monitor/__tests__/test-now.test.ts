import { describe, it, expect, vi, beforeEach } from 'vitest'

const incrementBuckets = vi.fn()
const bucketRetryAfter = vi.fn()
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBuckets: (...args: unknown[]) => incrementBuckets(...args),
  bucketRetryAfter: (...args: unknown[]) => bucketRetryAfter(...args),
}))

const probeHttp = vi.fn()
vi.mock('../probe-client', () => ({ probeHttp: (...args: unknown[]) => probeHttp(...args) }))

const planAllowsCheckedMonitors = vi.fn()
vi.mock('../monitor-plan', () => ({
  planAllowsCheckedMonitors: () => planAllowsCheckedMonitors(),
}))

const { runTestNow } = await import('../test-now')

const PROBE = { url: 'https://acme.example.com/health' }
const PRINCIPAL = 'principal_01h455vb4pex5vsknk084sn02q'

beforeEach(() => {
  incrementBuckets.mockReset()
  bucketRetryAfter.mockReset()
  probeHttp.mockReset()
  probeHttp.mockResolvedValue({ outcome: 'up', cause: null })
  bucketRetryAfter.mockResolvedValue(42)
  planAllowsCheckedMonitors.mockReset()
  planAllowsCheckedMonitors.mockResolvedValue(true)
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
    expect(probeHttp).toHaveBeenCalledWith(PROBE)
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
    expect(probeHttp).not.toHaveBeenCalled()
  })

  it('allows exactly the cap', async () => {
    incrementBuckets.mockResolvedValue([10, 100, 10, 100])
    expect((await runTestNow(PROBE, PRINCIPAL)).ok).toBe(true)
  })

  it('is not available when the plan has no checked monitors, and spends no budget', async () => {
    planAllowsCheckedMonitors.mockResolvedValue(false)
    const response = await runTestNow(PROBE, PRINCIPAL)
    expect(response).toEqual({ ok: false, code: 'NOT_AVAILABLE' })
    expect(incrementBuckets).not.toHaveBeenCalled()
    expect(probeHttp).not.toHaveBeenCalled()
  })

  it('refuses when the counter store fails, rather than probing unmetered', async () => {
    incrementBuckets.mockResolvedValue([null, null, null, null])
    const response = await runTestNow(PROBE, PRINCIPAL)
    expect(response).toMatchObject({ ok: false, code: 'RATE_LIMITED' })
    expect(probeHttp).not.toHaveBeenCalled()
  })
})
