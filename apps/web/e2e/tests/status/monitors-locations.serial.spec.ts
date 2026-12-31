/**
 * Checks from two locations, end to end: the test server's own prober and a
 * second prober in another place (support/remote-prober.ts) that has no
 * database and reaches the server only through the prober HTTP interface,
 * with its own source and key. Both check the monitor fake target.
 *
 * Journey: STA-M-95 (a monitor checked from two locations is Up when both
 * say Up, Down only once both say Down, 2 of 2, with a row per location on
 * its page, and Up again when the target recovers).
 *
 * Serial: while the second location runs, every checked monitor in the
 * workspace is checked from two locations.
 */
import type { APIRequestContext } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { pollFor, supportDb } from '../../support/db'
import { monitorTarget } from '../../support/monitor-target-client'
import { startRemoteProber, type RemoteProber } from '../../support/remote-prober'
import {
  createMonitor,
  deleteMadeMonitors,
  openMonitor,
  waitForOpenDowntime,
  waitForState,
} from '../../product/monitors'
import { deleteMadeIncidents } from '../../product/status'

test.describe.configure({ timeout: 240_000 })

let remote: RemoteProber | null = null
let admin: APIRequestContext

test.beforeAll(async () => {
  remote = await startRemoteProber()
})
test.afterAll(async () => {
  await remote?.stop()
})
test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async () => {
  await deleteMadeMonitors(admin)
  await deleteMadeIncidents(admin)
  await admin.dispose()
})

/** What each location says about the monitor, by source id. */
async function verdicts(componentId: string): Promise<Record<string, string>> {
  const rows = await supportDb()<{ source_id: string; verdict: string }[]>`
    SELECT source_id, verdict FROM status_monitor_source_state
    WHERE component_id = ${toUuid(componentId as `status_component_${string}`)}`
  return Object.fromEntries(rows.map((r) => [r.source_id, r.verdict]))
}

async function bothSay(componentId: string, verdict: 'up' | 'down'): Promise<void> {
  await pollFor(
    `both locations to say ${verdict}`,
    async () => {
      const seen = await verdicts(componentId)
      return seen.builtin === verdict && seen[remote!.sourceId] === verdict ? true : null
    },
    { timeoutMs: 60_000 }
  )
}

test(
  'STA-M-95 a monitor checked from two locations goes Down only when both fail, 2 of 2',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const monitor = await createMonitor(admin, marker)

    // The second location holds its own lease and checks the monitor too.
    await bothSay(monitor.id, 'up')
    await waitForState(admin, monitor.id, 'up')
    const [lease] = await supportDb()<{ live: boolean }[]>`
      SELECT locked_until > now() AS live FROM status_monitor_leases
      WHERE source_id = ${remote!.sourceId}`
    expect(lease?.live).toBe(true)

    // The target fails for everyone: Down from both locations, 2 of 2.
    await monitorTarget.script(monitor.key, { status: 503 })
    await waitForOpenDowntime(monitor.id, 60_000)
    const seen = await verdicts(monitor.id)
    expect(seen.builtin).toBe('down')
    expect(seen[remote!.sourceId]).toBe('down')
    const [state] = await supportDb()<
      {
        state: string
        quorum_required: number
        quorum_total: number
        quorum_source_ids: string[]
      }[]
    >`
      SELECT state, quorum_required, quorum_total, quorum_source_ids FROM status_monitor_state
      WHERE component_id = ${toUuid(monitor.id as `status_component_${string}`)}`
    expect(state).toMatchObject({ state: 'down', quorum_required: 2, quorum_total: 2 })
    expect([...state!.quorum_source_ids].sort()).toEqual(['builtin', remote!.sourceId].sort())

    // The monitor page shows each location and lets the chart show one.
    const ui = await asPerson('admin')
    await openMonitor(ui, monitor.id)
    const rows = ui.locator('[data-monitor-locations] [data-location]')
    await expect(rows).toHaveCount(2)
    await expect(ui.locator(`[data-location="${remote!.sourceId}"]`)).toContainText(remote!.label)
    await expect(
      ui.locator(`[data-location="${remote!.sourceId}"] [data-monitor-state="down"]`)
    ).toBeVisible()
    await expect(ui.getByRole('combobox', { name: 'Location' })).toBeVisible()

    // The target recovers: both locations say Up and so does the monitor.
    await monitorTarget.script(monitor.key, {})
    await bothSay(monitor.id, 'up')
    await waitForState(admin, monitor.id, 'up')
  }
)
