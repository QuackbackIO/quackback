/**
 * The uptime monitor seams (behind the harness gate, see
 * src/lib/server/e2e-harness/monitors.ts): probes reach the monitor fake
 * target on loopback and nowhere else on it, the check interval floor is
 * seconds, the escalation sweep runs for one downtime, and the prober switch
 * names only its four actions.
 */
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { supportEnv } from '../../support/env'
import { monitorTarget } from '../../support/monitor-target-client'
import { createMonitor, deleteMadeMonitors, waitForState } from '../../product/monitors'

test(
  'a monitor on the fake target is checked every couple of seconds, with the monitor user agent',
  { tag: '@core' },
  async ({ playwright, marker }) => {
    const admin = await personApi(playwright, 'admin')
    try {
      const m = await createMonitor(admin, marker, { https: true })
      await waitForState(admin, m.id, 'up')
      const seen = await monitorTarget.requests(m.key)
      expect(seen[0]).toMatchObject({ secure: true, method: 'GET' })
      expect(seen[0].userAgent).toContain('QuackbackMonitor/1.0')
      // Two seconds apart, not the 30-second production floor.
      const before = seen.length
      await expect
        .poll(async () => (await monitorTarget.requests(m.key)).length, { timeout: 10_000 })
        .toBeGreaterThan(before + 1)
    } finally {
      await deleteMadeMonitors(admin)
      await admin.dispose()
    }
  }
)

test(
  'the escalation sweep needs the one downtime it runs for, and the prober switch refuses anything else',
  { tag: '@core' },
  async ({ request }) => {
    const sweep = await request.post('/api/e2e/sweep', { data: { job: 'status-escalation' } })
    expect(sweep.status()).toBe(400)
    const prober = await request.post('/api/e2e/prober', { data: { action: 'prober-restart' } })
    expect(prober.status()).toBe(400)
    expect(supportEnv().app.E2E_MONITOR_TARGETS).toMatch(/^monitor-target\.localhost:\d+,/)
  }
)
