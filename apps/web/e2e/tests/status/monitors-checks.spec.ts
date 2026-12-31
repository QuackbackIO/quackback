/**
 * Uptime monitors, end to end: what a check finds on the monitor fake target
 * and how the admin shows it. Test now, Keyword, the certificate warning,
 * Pause, Heartbeat, Port, DNS, hostile targets and who may do what.
 *
 * Journeys: STA-M-04 (Test now), STA-M-14 (Keyword and the certificate
 * warning), STA-M-15 (Pause), STA-M-13 (Heartbeat), STA-M-19 (hostile
 * targets), STA-M-17 (permissions), STA-M-28 (Port), STA-M-29 (DNS).
 * STA-M-16 uses the measured downtime fixture in public-page.spec.ts.
 *
 * Each test checks its own key on the target; Port monitors share the
 * target's one TCP listener, which only STA-M-28 closes, and each DNS test
 * scripts a name of its own. Test now is metered at 10 a minute per
 * workspace, so only STA-M-04, STA-M-28 and STA-M-29 use it; the hostile targets are
 * real monitors, which show the same refusals on their page.
 */
import type { APIRequestContext } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { callServerFn, personApi } from '../../support/server-fns'
import { supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import { runSweep } from '../../support/sweeps'
import { monitorTarget, targetKey } from '../../support/monitor-target-client'
import { sink } from '../../support/webhook-sink-client'
import { hooksApi, subscribe, unsubscribe, bodyOf } from '../../support/webhooks'
import {
  createMonitor,
  deleteMadeMonitors,
  monitorDetail,
  openMonitor,
  trackMonitor,
  waitForOpenDowntime,
  waitForState,
} from '../../product/monitors'
import { must, openAdmin } from '../../product/status'

test.describe.configure({ timeout: 120_000 })

let admin: APIRequestContext

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async () => {
  await deleteMadeMonitors(admin)
  await admin.dispose()
})

test(
  'STA-M-04 New monitor: Test now shows what the target answered, then the monitor checks it',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const key = targetKey(marker)
    const url = monitorTarget.url(key, { https: true, host: 'days10' })
    await monitorTarget.script(key, { delayMs: 150 })
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status/monitors/new')
    await ui.locator('[data-type-tile="http"]').click()
    await ui.getByLabel('URL').fill(url)
    await ui.getByRole('button', { name: 'Test now' }).click()

    // The inline result matches the target: its status, a time, the
    // certificate's days left (10, or 9 once a few seconds have passed).
    const result = ui.locator('[data-test-now-result]')
    await expect(result).toContainText('Up')
    await expect(result).toContainText('HTTP/1.1 200 OK')
    await expect(result).toContainText(/\d+ ms/)
    await expect(result).toContainText(/certificate valid (9|10) days/)
    const ms = Number(/(\d+) ms/.exec((await result.textContent())!)![1])
    expect(ms).toBeGreaterThanOrEqual(150)
    expect((await monitorTarget.requests(key)).length).toBe(1)

    // An alert/name edit keeps the result. A changed check retires it even
    // after the prior values are restored, and a hidden error gets focus.
    await ui.getByLabel('Friendly name').fill(`${marker} Website`)
    await expect(result).toContainText('HTTP/1.1 200 OK')
    const request = ui.getByRole('button', { name: /HTTP request/ })
    await request.click()
    const timeout = ui.getByLabel('Timeout (seconds)')
    await timeout.fill('31')
    await expect(result).toBeHidden()
    await expect(ui.getByText('Check changed. Test again for a new result.')).toBeVisible()
    await request.click()
    await ui.getByRole('button', { name: 'Test now' }).click()
    await expect(timeout).toBeFocused()
    await timeout.fill('10')
    await expect(result).toBeHidden()
    expect(await monitorTarget.requests(key)).toHaveLength(1)
    await request.click()

    // The scheduled check uses the same target.
    await expect(ui.getByRole('switch', { name: 'Show on status page' })).not.toBeChecked()
    await ui.getByRole('button', { name: 'Create monitor' }).click()
    await expect(ui).toHaveURL(/\/admin\/status\/monitors\/status_component_/)
    const id = ui.url().split('/').pop()!.split('?')[0]
    trackMonitor(id)
    await expect(ui.getByRole('heading', { name: `${marker} Website` })).toBeVisible()
    await expect(ui.locator('[data-monitor-audience]')).toContainText('Team only')
    // The form's default interval is a minute.
    await expect
      .poll(async () => (await monitorTarget.requests(key)).length, { timeout: 75_000 })
      .toBeGreaterThan(1)
  }
)

test(
  'STA-M-14 Keyword present or missing reads Up or Down, and the certificate warns below its threshold',
  { tag: '@nightly' },
  async ({ asPerson, playwright, people, marker }) => {
    const present = await createMonitor(admin, `${marker}-present`, {
      keyword: { text: 'All systems go', mode: 'present' },
    })
    const absent = await createMonitor(admin, `${marker}-absent`, {
      keyword: { text: 'Fatal error', mode: 'absent' },
    })
    await monitorTarget.script(present.key, { body: '<h1>All systems go</h1>' })
    await monitorTarget.script(absent.key, { body: '<h1>All systems go</h1>' })
    await waitForState(admin, present.id, 'up')
    await waitForState(admin, absent.id, 'up')

    await monitorTarget.script(present.key, { body: '<h1>Back soon</h1>' })
    await monitorTarget.script(absent.key, { body: '<h1>Fatal error</h1>' })
    await waitForOpenDowntime(present.id)
    await waitForOpenDowntime(absent.id)
    const ui = await asPerson('admin')
    await openMonitor(ui, present.id)
    await expect(ui.locator('[data-monitor-state="down"]').first()).toBeVisible()
    await expect(ui.getByText(/Keyword not found since/)).toBeVisible()
    await openMonitor(ui, absent.id)
    await expect(ui.getByText(/Keyword found since/)).toBeVisible()

    // The certificate: 5 days left, warned at 14. The team's webhook hears it.
    const rest = await hooksApi(playwright, supportEnv().baseUrl, people, marker)
    const hook = await subscribe(rest, marker, ['status.monitor_cert_expiring'])
    try {
      const cert = await createMonitor(admin, `${marker}-cert`, {
        https: true,
        host: 'days5',
        certExpiryWarnDays: [14],
      })
      await waitForState(admin, cert.id, 'up')
      const [delivery] = await sink.waitForDeliveries(marker, {
        where: (d) =>
          d.headers['x-quackback-event'] === 'status.monitor_cert_expiring' &&
          d.body.includes(cert.id),
        timeoutMs: 30_000,
      })
      const body = bodyOf<{ thresholdDays: number; daysLeft: number }>(delivery)
      expect(body.data).toMatchObject({ thresholdDays: 14 })
      expect([4, 5]).toContain(body.data.daysLeft)
      await openMonitor(ui, cert.id)
      await expect(ui.getByText('Warns 14 days ahead')).toBeVisible()
    } finally {
      await unsubscribe(rest, hook)
      await rest.dispose()
    }
  }
)

test(
  'STA-M-15 Pause: no checks run while paused, and paused time is left out of uptime',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const m = await createMonitor(admin, marker)
    await waitForState(admin, m.id, 'up')
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status/monitors')
    const row = ui.locator(`[data-monitor-row="${m.friendlyName}"]`)
    await row.getByRole('button', { name: 'Monitor actions' }).click()
    await ui.getByRole('menuitem', { name: 'Pause' }).click()
    const dialog = ui.getByRole('alertdialog')
    await expect(dialog).toContainText(m.friendlyName)
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    await expect(row.locator('[data-monitor-state="up"]')).toBeVisible()
    await openMonitor(ui, m.id)
    await ui.getByRole('button', { name: 'Pause' }).click()
    await expect(dialog).toContainText('still counts toward your plan')
    await dialog.getByRole('button', { name: 'Pause' }).click()
    await expect(ui.locator('[data-monitor-state="paused"]').first()).toBeVisible()
    await expect(ui.getByRole('button', { name: 'Resume' })).toBeVisible()

    // The prober drops it within a reload (a second) and any check in flight
    // ends. Then the target fails, and nobody asks it.
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    await monitorTarget.script(m.key, { status: 503 })
    const before = (await monitorTarget.requests(m.key)).length
    await new Promise((resolve) => setTimeout(resolve, 6_000))
    expect((await monitorTarget.requests(m.key)).length).toBe(before)
    expect((await monitorDetail(admin, m.id)).health.openDowntime).toBeNull()

    // It is fine again before Resume: uptime counts only checks that ran.
    await monitorTarget.script(m.key, {})
    await ui.getByRole('button', { name: 'Resume' }).click()
    await waitForState(admin, m.id, 'up')
    await expect
      .poll(
        async () => {
          await ui.reload()
          return ui.getByText('Uptime, 24h').locator('..').textContent()
        },
        { timeout: 30_000 }
      )
      .toContain('100%')
  }
)

test(
  'STA-M-13 Heartbeat: no ping within period and grace confirms Down; a ping recovers it',
  { tag: '@core' },
  async ({ asPerson, request, marker }) => {
    const created = await must<{ id: string; pingUrl: string }>(admin, 'createStatusComponentFn', {
      name: `${marker} Nightly backup`,
      monitor: { checkType: 'heartbeat', intervalSeconds: 60, graceSeconds: 60 },
    })
    trackMonitor(created.id)
    expect(created.pingUrl).toMatch(/\/api\/v1\/status\/heartbeat\//)
    const ping = () => request.post(new URL(created.pingUrl).pathname)
    expect((await ping()).status()).toBeLessThan(300)
    await waitForState(admin, created.id, 'up')

    // The job stops: its last ping is now further back than period and grace.
    // Ingest has been up for longer than that too (a freshly started test
    // server would otherwise hold the miss, as it should after a restart).
    await supportDb()`
      UPDATE status_ingest_liveness SET alive_since = least(alive_since, now() - interval '10 minutes')`
    await supportDb()`
      UPDATE status_monitor_state SET last_ping_at = now() - interval '3 minutes'
      WHERE component_id = ${toUuid(created.id as `status_component_${string}`)}`
    await runSweep(request, 'status-heartbeat')
    await waitForState(admin, created.id, 'down')
    const ui = await asPerson('admin')
    await openMonitor(ui, created.id)
    await expect(
      ui.getByText(/No ping arrived within the period and grace period since/)
    ).toBeVisible()

    // It pings again: Up.
    await new Promise((resolve) => setTimeout(resolve, 10_500))
    expect((await ping()).status()).toBeLessThan(300)
    await waitForState(admin, created.id, 'up')
    await ui.reload()
    await expect(ui.locator('[data-monitor-state="up"]').first()).toBeVisible()
  }
)

test(
  'STA-M-19 hostile targets: private ranges, a redirect to one and loopback are refused; a slow huge body is capped',
  { tag: '@nightly' },
  async ({ asPerson, marker }) => {
    const env = supportEnv()
    const redirectKey = targetKey(`${marker}-redirect`)
    await monitorTarget.script(redirectKey, { redirect: 'http://10.1.2.3/' })
    const blocked = await Promise.all([
      // A private range the allowlist leaves out.
      createMonitor(admin, `${marker}-private`, { url: 'http://10.1.2.3/health' }),
      // The instance metadata address and loopback are never allowed.
      createMonitor(admin, `${marker}-metadata`, { url: 'http://169.254.169.254/latest' }),
      createMonitor(admin, `${marker}-loopback`, {
        url: `http://127.0.0.1:${env.monitorTargetHttpPort}/t/${redirectKey}`,
      }),
      // A public-looking target that redirects into a private range.
      createMonitor(admin, `${marker}-redirect`, { url: monitorTarget.url(redirectKey) }),
    ])
    // The allowlisted range (QUACKBACK_MONITOR_PRIVATE_CIDRS=10.99.0.0/16) is
    // tried: nothing answers there, so it times out or fails to connect
    // rather than being refused.
    const allowed = await createMonitor(admin, `${marker}-allowed`, {
      url: 'http://10.99.0.1/health',
      timeoutMs: 1_000,
    })
    const slowKey = targetKey(`${marker}-slow`)
    await monitorTarget.script(slowKey, { slowBody: true })
    const slow = await createMonitor(admin, `${marker}-slow`, { url: monitorTarget.url(slowKey) })

    const ui = await asPerson('admin')
    for (const m of blocked) {
      await waitForOpenDowntime(m.id)
      await openMonitor(ui, m.id)
      await expect(ui.getByText(/This address cannot be checked since/)).toBeVisible()
    }
    // The redirect's first hop reached the target; the private hop never left.
    expect((await monitorTarget.requests(redirectKey)).length).toBeGreaterThan(0)

    await waitForOpenDowntime(allowed.id)
    await openMonitor(ui, allowed.id)
    await expect(ui.getByText(/(Timed out|Connection failed) since/)).toBeVisible()
    await expect(ui.getByText(/This address cannot be checked/)).toHaveCount(0)

    // The endless body is read up to the cap and the check passes quickly.
    await waitForState(admin, slow.id, 'up')
    const detail = await monitorDetail(admin, slow.id)
    expect(detail.health.openDowntime).toBeNull()
  }
)

test(
  'STA-M-17 without status_page.manage nobody creates monitors or runs Test now; without publish nobody posts, snoozes or dismisses',
  { tag: '@core' },
  async ({ playwright, marker }) => {
    const m = await createMonitor(admin, marker)
    await waitForState(admin, m.id, 'up')
    await monitorTarget.script(m.key, { status: 503 })
    const downtime = await waitForOpenDowntime(m.id)

    const denied = (perm: string) =>
      new RegExp(`Access denied: Requires permission '${perm.replace('.', '\\.')}'`)
    // contributor: publish only. noAccess: neither.
    for (const who of ['contributor', 'noAccess'] as const) {
      const api = await personApi(playwright, who)
      try {
        const create = await callServerFn(api, 'createStatusComponentFn', {
          name: `${marker} by ${who}`,
          monitor: { checkType: 'http', check: { url: m.url } },
        })
        expect(create.ok).toBe(false)
        expect(create.error).toMatch(denied('status_page.manage'))
        const test = await callServerFn(api, 'testStatusMonitorNowFn', { url: m.url })
        expect(test.ok).toBe(false)
        expect(test.error).toMatch(denied('status_page.manage'))
      } finally {
        await api.dispose()
      }
    }

    const none = await personApi(playwright, 'noAccess')
    try {
      for (const fn of [
        'postStatusDowntimeFn',
        'snoozeStatusDowntimeFn',
        'dismissStatusDowntimeFn',
      ] as const) {
        const res = await callServerFn(none, fn, {
          id: downtime.id,
          ...(fn === 'snoozeStatusDowntimeFn'
            ? { until: new Date(Date.now() + 30 * 60_000).toISOString() }
            : {}),
        })
        expect(res.ok, fn).toBe(false)
        expect(res.error).toMatch(denied('status_page.publish'))
      }
    } finally {
      await none.dispose()
    }
    // Nothing moved.
    const detail = await monitorDetail(admin, m.id)
    expect(detail.health.openDowntime).toMatchObject({ id: downtime.id, state: 'not_posted' })
  }
)

test(
  'STA-M-28 Port: Test now connects and reads a TLS certificate, the form saves it, and a refused port reads Down in words',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const target = monitorTarget.tcpTarget()
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status/monitors/new')
    await ui.locator('[data-type-tile="port"]').click()
    await expect(ui.getByLabel('URL')).toHaveCount(0)
    await ui.getByRole('textbox', { name: 'Host' }).fill(target.host)
    await ui.getByRole('textbox', { name: 'Port' }).fill(String(target.port))
    await ui.getByRole('button', { name: 'Test now' }).click()
    const result = ui.locator('[data-test-now-result]')
    await expect(result).toContainText('Up')
    await expect(result).toContainText('Connected')
    await expect(result).toContainText(/\d+ ms/)

    // With TLS on, Test now reads the certificate too (10 days left, or 9).
    const tlsHost = `days10.${target.host}`
    const tlsPort = supportEnv().monitorTargetHttpsPort
    await ui.getByRole('textbox', { name: 'Host' }).fill(tlsHost)
    await ui.getByRole('textbox', { name: 'Port' }).fill(String(tlsPort))
    await ui.getByText('Use TLS and check the certificate').click()
    await expect(result).toHaveCount(0)
    await ui.getByRole('button', { name: /Team alerts/ }).click()
    await expect(ui.getByText('Certificate expiry warning')).toBeVisible()
    await ui.getByRole('button', { name: 'Test now' }).click()
    await expect(result).toContainText(/certificate valid (9|10) days/)
    await expect(result).toContainText('Connected')

    await ui.getByLabel('Friendly name').fill(`${marker} Mail`)
    await ui.getByRole('button', { name: 'Create monitor' }).click()
    await expect(ui).toHaveURL(/\/admin\/status\/monitors\/status_component_/)
    trackMonitor(ui.url().split('/').pop()!.split('?')[0])
    await expect(ui.getByText(`${tlsHost}:${tlsPort}, TLS`)).toBeVisible()

    // A monitor checked every 2 seconds follows the listener down and up.
    const m = await createMonitor(admin, marker, {
      checkType: 'port',
      check: { host: target.host, port: target.port },
    })
    await waitForState(admin, m.id, 'up')
    try {
      await monitorTarget.tcp(false)
      await waitForState(admin, m.id, 'down')
      await openMonitor(ui, m.id)
      await expect(ui.getByText(/Connection refused since/)).toBeVisible()
    } finally {
      await monitorTarget.tcp(true)
    }
    await waitForState(admin, m.id, 'up')
  }
)

test(
  'STA-M-29 DNS: a name that resolves to the expected answer is Up; another answer is Down in words',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const name = monitorTarget.dnsName(targetKey(marker))
    await monitorTarget.dns(name, { records: { A: ['203.0.113.10'] } })
    const m = await createMonitor(admin, marker, {
      checkType: 'dns',
      check: {
        host: name,
        recordType: 'A',
        resolver: monitorTarget.dnsServer,
        expectedAnswer: { mode: 'equals', value: '203.0.113.10' },
      },
    })
    await waitForState(admin, m.id, 'up')

    const ui = await asPerson('admin')
    await openMonitor(ui, m.id)
    await expect(ui.getByText(`A ${name}`)).toBeVisible()
    await expect(ui.getByText('is “203.0.113.10”')).toBeVisible()
    await ui.getByRole('button', { name: 'Test now' }).click()
    const result = ui.locator('[data-test-now-result]')
    await expect(result).toContainText('Up')
    await expect(result).toContainText('203.0.113.10')

    await monitorTarget.dns(name, { records: { A: ['203.0.113.99'] } })
    await waitForState(admin, m.id, 'down')
    await openMonitor(ui, m.id)
    await expect(ui.getByText(/Answer did not match since/)).toBeVisible()

    await monitorTarget.dns(name, { records: { A: ['203.0.113.10'] } })
    await waitForState(admin, m.id, 'up')
  }
)
