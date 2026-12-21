/**
 * Maintenance windows that stay off the page or repeat.
 *
 * Journeys: STA-A-64, STA-A-65, STA-A-66, STA-A-67.
 *
 * The window sweep acts on every window whose occurrence has ended, so a test
 * moves its own window's schedule into the past and runs the sweep on the
 * wall clock; no other test's window is due then.
 */
import type { APIRequestContext } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { supportDb } from '../../support/db'
import { mailTo, waitForMail } from '../../support/mailpit'
import { waitForEventHandled } from '../../support/bells'
import { runSweep } from '../../support/sweeps'
import { pollFor } from '../../support/db'
import { monitorTarget } from '../../support/monitor-target-client'
import {
  createMonitor,
  deleteMadeMonitors,
  downtimesOf,
  monitorDetail,
  waitForOpenDowntime,
  waitForState,
} from '../../product/monitors'
import {
  createService,
  deleteMadeIncidents,
  incidentRow,
  mintPortalUser,
  openAdmin,
  publicSnapshot,
  serviceRow,
  subscribeAs,
  unsubscribeAs,
  type PortalUser,
} from '../../product/status'
import {
  createMaintenanceWindow,
  deleteMadeWindows,
  endWindowOccurrence,
  windowRow,
} from '../../product/status-maintenance'

test.describe.configure({ timeout: 60_000 })

let admin: APIRequestContext
let users: PortalUser[] = []

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
  users = []
})
test.afterEach(async () => {
  for (const u of users) {
    await unsubscribeAs(u)
    await u.api.dispose()
  }
  await deleteMadeWindows(admin)
  await deleteMadeMonitors(admin)
  await deleteMadeIncidents(admin)
  await admin.dispose()
})

test(
  'STA-A-64 a silent window never reaches the status page',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const svc = await createService(admin, `${marker} Search`)
    const running = await createMaintenanceWindow(admin, {
      title: `${marker} silent running`,
      componentIds: [svc.id],
      startMin: -5,
    })
    const upcoming = await createMaintenanceWindow(admin, {
      title: `${marker} silent upcoming`,
      componentIds: [svc.id],
      startMin: 120,
    })
    expect(running.state).toBe('in_progress')
    expect(running.incidentId).toBeNull()
    expect(upcoming.incidentId).toBeNull()
    const made = await supportDb()<{ id: string }[]>`
      SELECT id FROM status_incidents WHERE title LIKE ${`${marker}%`}`
    expect(made).toEqual([])
    // A running silent window holds checks, but the line stays as it was.
    expect((await serviceRow(svc.id)).status).toBe('operational')

    const snap = await publicSnapshot(admin)
    expect(JSON.stringify(snap)).not.toContain(marker + ' silent')
    const visitor = await asPerson('admin')
    await visitor.goto('/status')
    await expect(visitor.getByText(svc.name).first()).toBeVisible()
    await expect(visitor.getByText(`${marker} silent`)).toHaveCount(0)
    const feed = await (await admin.get('/status/feed')).text()
    expect(feed).not.toContain(`${marker} silent`)

    // The team sees both, marked as off the page.
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status?view=maintenance')
    for (const w of [running, upcoming]) {
      const row = ui.locator(`[data-maintenance-window="${w.id}"]`)
      await expect(
        row.locator('[data-window-flag]', { hasText: 'Not on status page' })
      ).toBeVisible()
    }
  }
)

test(
  'STA-A-65 a repeating window moves on to its next occurrence, emailing nobody again',
  { tag: '@core' },
  async ({ playwright, request, marker }) => {
    const svc = await createService(admin, `${marker} Database`)
    const sub = await mintPortalUser(playwright, marker, 'sub')
    users.push(sub)
    await subscribeAs(sub, 'page')

    const w = await createMaintenanceWindow(admin, {
      title: `${marker} patching`,
      componentIds: [svc.id],
      postOnStatusPage: true,
      startMin: 120,
      repeat: 'daily',
    })
    const first = w.incidentId!
    await waitForMail({ to: sub.email, subject: `${marker} patching` })
    expect((await incidentRow(first)).status).toBe('scheduled')

    await endWindowOccurrence(w.id)
    const ended = await windowRow(w.id)
    await runSweep(request, 'status-maintenance-windows')
    const moved = await windowRow(w.id)
    expect(moved.last_ended_at!.getTime()).toBe(ended.occurrence_end_at!.getTime())
    // A day on, at the same local time.
    expect(moved.occurrence_start_at!.getTime()).toBe(
      ended.occurrence_start_at!.getTime() + 86_400_000
    )
    const next = moved.incident_id!
    expect(next).not.toBe(first)
    const nextRow = await incidentRow(next)
    expect(nextRow.status).toBe('scheduled')
    expect(nextRow.scheduled_start_at!.getTime()).toBe(moved.occurrence_start_at!.getTime())
    expect(nextRow.notify_subscribers).toBe(false)
    expect((await publicSnapshot(admin)).upcomingMaintenance.map((m) => m.id)).toContain(next)

    // The next occurrence's publish is handled, and still only the first emailed.
    await waitForEventHandled(next, { type: 'status.maintenance_scheduled' })
    const mails = (await mailTo(sub.email)).filter((m) => m.Subject.includes(`${marker} patching`))
    expect(mails).toHaveLength(1)

    // A second sweep moves nothing more.
    await runSweep(request, 'status-maintenance-windows')
    expect((await windowRow(w.id)).incident_id).toBe(next)
  }
)

test(
  'STA-A-66 set a weekly window to repeat on chosen days, then pause and delete it',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const svc = await createService(admin, `${marker} Queue`)
    const w = await createMaintenanceWindow(admin, {
      title: `${marker} weekly`,
      componentIds: [svc.id],
      startMin: 120,
    })
    const ui = await asPerson('admin')
    await openAdmin(ui, `/admin/status/maintenance/${w.id}`)
    await ui.getByRole('combobox', { name: 'Repeat' }).click()
    await ui.getByRole('option', { name: 'Every week' }).click()
    await ui.getByRole('button', { name: 'Mon', exact: true }).click()
    await ui.getByRole('button', { name: 'Thu', exact: true }).click()
    await expect(ui.getByText(/then every Monday and Thursday/)).toBeVisible()
    await ui.getByRole('button', { name: 'Save changes' }).click()
    await expect(ui).toHaveURL(/view=maintenance/)

    const row = await windowRow(w.id)
    expect(row.repeat).toBe('weekly')
    const weekday = row.occurrence_start_at!.getUTCDay()
    expect([1, 4]).toContain(weekday)
    await expect(
      ui
        .locator(`[data-maintenance-window="${w.id}"]`)
        .locator('[data-window-repeat]', { hasText: /Repeats every Monday and Thursday/ })
    ).toBeVisible()

    await openAdmin(ui, `/admin/status/maintenance/${w.id}`)
    await ui.getByRole('button', { name: 'Pause' }).click()
    await expect(ui.getByRole('button', { name: 'Resume' })).toBeVisible()
    const [paused] = await supportDb()<{ paused_at: Date | null }[]>`
      SELECT paused_at FROM status_maintenance_windows WHERE title = ${`${marker} weekly`}`
    expect(paused.paused_at).not.toBeNull()

    await ui.getByRole('button', { name: 'Delete' }).click()
    await ui.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click()
    await expect(ui).toHaveURL(/view=maintenance/)
    const gone = await supportDb()<{ id: string }[]>`
      SELECT id FROM status_maintenance_windows WHERE title = ${`${marker} weekly`}`
    expect(gone).toEqual([])
  }
)

test(
  'STA-A-67 a monitor inside a running window holds its Down, then opens it Not posted once the window ends',
  { tag: '@core' },
  async ({ request, marker }) => {
    // A monitor needs a few checks to go Up, then Down.
    test.setTimeout(120_000)
    const m = await createMonitor(admin, marker)
    await waitForState(admin, m.id, 'up')
    const w = await createMaintenanceWindow(admin, {
      title: `${marker} upgrade`,
      componentIds: [m.id],
      startMin: -5,
    })
    expect(w.state).toBe('in_progress')

    await monitorTarget.script(m.key, { status: 503 })
    // The confirmed Down is held: marked on the state row, no downtime, no Down.
    const heldAt = await pollFor(
      `monitor ${m.id} held by maintenance`,
      async () => {
        const [row] = await supportDb()<{ maintenance_held_at: Date | null }[]>`
          SELECT maintenance_held_at FROM status_monitor_state
          WHERE component_id = ${toUuid(m.id as `status_component_${string}`)}`
        return row?.maintenance_held_at ?? null
      },
      { timeoutMs: 30_000 }
    )
    expect(await downtimesOf(m.id)).toEqual([])
    expect((await monitorDetail(admin, m.id)).health.state).not.toBe('down')

    // The window ends: the sweep opens the held Down as a Not posted incident
    // starting now, so none of the window counts as down.
    await endWindowOccurrence(w.id)
    const ended = await windowRow(w.id)
    await runSweep(request, 'status-maintenance-windows')
    const downtime = await waitForOpenDowntime(m.id)
    const [row] = await downtimesOf(m.id)
    expect(row.state).toBe('not_posted')
    expect(row.incident_id).toBeNull()
    expect(downtime.confirmedAt!.getTime()).toBeGreaterThan(heldAt.getTime())
    expect(downtime.confirmedAt!.getTime()).toBeGreaterThan(ended.occurrence_end_at!.getTime())
    await waitForState(admin, m.id, 'down')
  }
)
