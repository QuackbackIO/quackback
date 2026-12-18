/**
 * Uptime monitor journeys that change what every monitor in the workspace
 * sees: the prober's circuit breaker, the prober stopped and started, and
 * heartbeat ingest stopped. They run in the product-serial project, with no
 * other test running, and start again whatever they stopped.
 *
 * Journeys: STA-M-12 (circuit breaker), STA-M-23 (stale Down: the prober
 * stops after confirming), STA-M-24 (breaker across a restart), STA-M-26
 * (heartbeat on time; ingest stopped holds every heartbeat).
 *
 * The breaker opens when at least 20 distinct hosts, and over 30% of the
 * hosts checked in the last minute, newly fail. Each breaker test puts 25
 * monitors on 25 names under the fake target and fails them together.
 */
import type { APIRequestContext } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { pollFor, supportDb } from '../../support/db'
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import { callServerFn } from '../../support/server-fns'
import { monitorTarget } from '../../support/monitor-target-client'
import { runSweep } from '../../support/sweeps'
import {
  createMonitor,
  deleteMadeMonitors,
  downtimesOf,
  monitorDetail,
  proberControl,
  runEscalation,
  trackMonitor,
  waitForOpenDowntime,
  waitForState,
  type Monitor,
} from '../../product/monitors'
import { deleteMadeIncidents, downtimeRow, must, openAdmin } from '../../product/status'

test.describe.configure({ timeout: 240_000 })

let admin: APIRequestContext

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async ({ request }) => {
  // Whatever a test stopped runs again before the next one.
  await proberControl(request, 'prober-start')
  await proberControl(request, 'ingest-start')
  await deleteMadeMonitors(admin)
  await deleteMadeIncidents(admin)
  await admin.dispose()
})

const BREAKER_HOSTS = 25

/** When the built-in source's breaker holds until, or null when it is closed. */
async function breakerOpenUntil(): Promise<Date | null> {
  const [row] = await supportDb()<{ breaker_open_until: Date | null }[]>`
    SELECT breaker_open_until FROM status_monitor_sources WHERE id = 'builtin'`
  const until = row?.breaker_open_until ?? null
  return until && until.getTime() > Date.now() ? until : null
}

/** 25 monitors on 25 hosts, all Up. Checked every 10 seconds. */
async function monitorFleet(marker: string): Promise<Monitor[]> {
  const fleet: Monitor[] = []
  for (let i = 1; i <= BREAKER_HOSTS; i++) {
    fleet.push(await createMonitor(admin, marker, { host: `h${i}`, intervalSeconds: 10 }))
  }
  for (const m of fleet) await waitForState(admin, m.id, 'up', 60_000)
  return fleet
}

test(
  'STA-M-12 circuit breaker: when most targets fail at once, every Down is held and nothing posts',
  { tag: '@core' },
  async ({ asPerson, request, marker }) => {
    expect(await breakerOpenUntil()).toBeNull()
    const fleet = await monitorFleet(marker)

    for (const m of fleet) await monitorTarget.script(m.key, { status: 503 })
    await pollFor('the breaker to open', async () => ((await breakerOpenUntil()) ? true : null), {
      timeoutMs: 60_000,
    })
    // Two more rounds of failing checks while it is open.
    await new Promise((resolve) => setTimeout(resolve, 20_000))

    // A Down that landed before the breaker opened is held at its post time;
    // the rest never opened an incident. Nothing reaches the public page.
    for (const m of fleet) {
      for (const d of await downtimesOf(m.id)) {
        expect(d.state).toBe('not_posted')
      }
      const open = (await monitorDetail(admin, m.id)).health.openDowntime
      if (open) {
        expect(await runEscalation(request, open.id, new Date(open.postAt!))).toBe('blocked')
      }
    }
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status?view=open')
    const held = await ui.locator('[data-not-posted-row]', { hasText: marker }).count()
    expect(held).toBeLessThan(BREAKER_HOSTS / 2)

    // The network is back: the breaker closes and nothing was posted.
    for (const m of fleet) await monitorTarget.script(m.key, {})
    await pollFor('the breaker to close', async () => ((await breakerOpenUntil()) ? null : true), {
      timeoutMs: 120_000,
    })
    for (const m of fleet) {
      expect((await downtimesOf(m.id)).every((d) => d.incident_id === null)).toBe(true)
    }
  }
)

test(
  'STA-M-24 breaker across a restart: nothing posts while it holds; on close a still-failing monitor gets a post time',
  { tag: '@nightly' },
  async ({ request, marker }) => {
    const fleet = await monitorFleet(marker)
    for (const m of fleet) await monitorTarget.script(m.key, { status: 503 })
    await pollFor('the breaker to open', async () => ((await breakerOpenUntil()) ? true : null), {
      timeoutMs: 60_000,
    })

    // The prober restarts (a deploy): the stored breaker holds the new one too.
    await proberControl(request, 'prober-stop')
    await proberControl(request, 'prober-start')
    await new Promise((resolve) => setTimeout(resolve, 15_000))
    expect(await breakerOpenUntil()).not.toBeNull()
    const before = new Map<string, number>()
    for (const m of fleet) before.set(m.id, (await downtimesOf(m.id)).length)

    // All but one recover. The breaker closes, and the one still failing is
    // confirmed Down afresh, with a post time from now.
    const [stillDown, ...recovered] = fleet
    for (const m of recovered) await monitorTarget.script(m.key, {})
    const closedAt = await pollFor(
      'the breaker to close',
      async () => ((await breakerOpenUntil()) ? null : Date.now()),
      { timeoutMs: 150_000 }
    )
    const downtime = await waitForOpenDowntime(stillDown.id, 60_000)
    expect(downtime.postAt!.getTime()).toBeGreaterThan(closedAt - 60_000)
    expect((await downtimeRow(downtime.id)).state).toBe('not_posted')
    for (const m of recovered) {
      expect((await downtimesOf(m.id)).length).toBe(before.get(m.id))
    }
  }
)

test(
  'STA-M-23 stale Down: the prober stops after confirming, the target recovers, and at its post time nothing posts',
  { tag: '@nightly' },
  async ({ asPerson, request, marker }) => {
    const { integrationId } = await connectIntegration(request, { type: 'slack' })
    const channelId = `C${marker
      .replace(/[^a-z0-9]/gi, '')
      .toUpperCase()
      .slice(-20)}`
    const added = await callServerFn(admin, 'addNotificationChannelFn', {
      integrationId,
      channelId,
      events: ['status.monitor_down'],
    })
    expect(added.ok, added.error).toBe(true)
    try {
      const m = await createMonitor(admin, marker)
      await waitForState(admin, m.id, 'up')
      await monitorTarget.script(m.key, { status: 503 })
      const downtime = await waitForOpenDowntime(m.id)

      await proberControl(request, 'prober-stop')
      await monitorTarget.script(m.key, {})
      expect(await runEscalation(request, downtime.id, downtime.postAt!)).toBe('blocked')
      expect((await downtimeRow(downtime.id)).state).toBe('not_posted')

      // The team hears it could not be verified.
      await fakeProvider.waitForRequests({
        contains: `Could not verify, not posted: ${m.friendlyName}`,
        host: 'slack.com',
      })
      const ui = await asPerson('admin')
      await openAdmin(ui, `/admin/status/incidents/${downtime.id}`)
      await expect(
        ui.getByText('Could not verify, not posted. Checking again every minute.')
      ).toBeVisible()
    } finally {
      await callServerFn(admin, 'removeNotificationChannelFn', { integrationId, channelId })
    }
  }
)

test(
  'STA-M-26 heartbeat on time never goes Down; with ingest stopped a late heartbeat is held, not Down',
  { tag: '@nightly' },
  async ({ asPerson, request, marker }) => {
    const created = await must<{ id: string; pingUrl: string }>(admin, 'createStatusComponentFn', {
      name: `${marker} Nightly backup`,
      monitor: { checkType: 'heartbeat', intervalSeconds: 60, graceSeconds: 60 },
    })
    trackMonitor(created.id)
    const component = toUuid(created.id as `status_component_${string}`)
    const ping = () => request.post(new URL(created.pingUrl).pathname)
    expect((await ping()).status()).toBeLessThan(300)
    await waitForState(admin, created.id, 'up')

    // A ping a minute and a half ago is inside the period and grace.
    await supportDb()`
      UPDATE status_monitor_state SET last_ping_at = now() - interval '90 seconds'
      WHERE component_id = ${component}`
    const onTime = await runSweep(request, 'status-heartbeat')
    expect(onTime.result).toMatchObject({ down: 0 })
    expect((await monitorDetail(admin, created.id)).health.state).toBe('up')

    // Ingest stops: no ping could have arrived, so a missed one is held.
    await proberControl(request, 'ingest-stop')
    await supportDb()`UPDATE status_ingest_liveness SET alive_at = now() - interval '5 minutes'`
    await supportDb()`
      UPDATE status_monitor_state SET last_ping_at = now() - interval '3 minutes'
      WHERE component_id = ${component}`
    const held = await runSweep(request, 'status-heartbeat')
    expect(held.result).toMatchObject({ down: 0 })
    expect(Number(held.result.held)).toBeGreaterThanOrEqual(1)

    const ui = await asPerson('admin')
    await openAdmin(ui, `/admin/status/monitors/${created.id}`)
    await expect(ui.locator('[data-monitor-state="up"]').first()).toBeVisible()
    expect(await downtimesOf(created.id)).toEqual([])
  }
)
