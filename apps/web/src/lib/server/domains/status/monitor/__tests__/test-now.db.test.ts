/**
 * Test now's metering against the real rate-bucket store: the minute and day
 * budgets are separate rows, so the 11th test in a minute is refused and the
 * day window really is a day.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import {
  ensureKvSchema,
  withRealWorkspace,
  workspacePair,
  cleanupWorkspaces,
  closeHarness,
  testSql,
} from '@/lib/server/kv/__tests__/harness'

const probeHttp = vi.fn(async () => ({ outcome: 'up', cause: null }))
vi.mock('../probe-client', () => ({ probeHttp: () => probeHttp() }))

const { runTestNow } = await import('../test-now')

const [WORKSPACE, OTHER_WORKSPACE] = workspacePair()
const PROBE = { url: 'https://acme.example.com/health' }

beforeAll(async () => {
  await ensureKvSchema()
})

afterAll(async () => {
  await cleanupWorkspaces(WORKSPACE, OTHER_WORKSPACE)
  await closeHarness()
})

describe('runTestNow metering', () => {
  it('allows 10 tests a minute for a principal and refuses the 11th', async () => {
    const principal = `principal_${crypto.randomUUID()}`
    for (let i = 0; i < 10; i++) {
      const response = await withRealWorkspace(WORKSPACE, () => runTestNow(PROBE, principal))
      expect(response.ok, `test ${i + 1}`).toBe(true)
    }
    const refused = await withRealWorkspace(WORKSPACE, () => runTestNow(PROBE, principal))
    expect(refused).toMatchObject({ ok: false, code: 'RATE_LIMITED' })
    expect(probeHttp).toHaveBeenCalledTimes(10)

    const rows = await testSql()<{ key: string; seconds: number }[]>`
      SELECT key, extract(epoch FROM window_expires_at - now())::int AS seconds
      FROM rate_bucket WHERE workspace_key = ${WORKSPACE} AND key LIKE ${'status:monitor-test:%'}
      ORDER BY key
    `
    const day = rows.find((r) => r.key === 'status:monitor-test:workspace:day')
    const minute = rows.find((r) => r.key === 'status:monitor-test:workspace:minute')
    expect(day?.seconds).toBeGreaterThan(86_000)
    expect(minute?.seconds).toBeLessThanOrEqual(60)
  })

  it('shares the workspace budget across principals, and not across workspaces', async () => {
    // WORKSPACE spent its minute budget above; a fresh principal is still refused.
    const fresh = `principal_${crypto.randomUUID()}`
    const refused = await withRealWorkspace(WORKSPACE, () => runTestNow(PROBE, fresh))
    expect(refused).toMatchObject({ ok: false, code: 'RATE_LIMITED' })

    const elsewhere = await withRealWorkspace(OTHER_WORKSPACE, () => runTestNow(PROBE, fresh))
    expect(elsewhere.ok).toBe(true)
  })
})
