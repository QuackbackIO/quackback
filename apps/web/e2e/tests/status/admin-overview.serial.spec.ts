/**
 * Status admin overview against the whole workspace's service state: runs in
 * the product-serial project, with no other test running.
 *
 * Journeys: STA-A-56, STA-A-57, STA-A-63.
 *
 * The top-level status test hides every other live service from visitors for
 * its duration and puts their visibility back afterwards. Other specs leave
 * services in all sorts of states, and their incidents, maintenance and
 * monitors keep recomputing those statuses in the background, so a status
 * forced to operational would not hold; visibility is only ever set by a
 * person. A Not posted incident turns the whole Overview into its decision
 * view. Check both versions here so another test cannot replace the usual
 * incident and maintenance cards partway through the assertions.
 */
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import {
  createIncident,
  createSegment,
  createService,
  deleteMadeIncidents,
  must,
  openAdmin,
  postUpdate,
  publicSnapshot,
  scheduleWindow,
} from '../../product/status'

test(
  'STA-A-56 the overview reflects the live state',
  { tag: '@nightly' },
  async ({ asPerson, playwright, marker }) => {
    test.setTimeout(60_000)
    const admin = await personApi(playwright, 'admin')
    try {
      const svc = await createService(admin, `${marker} Overview`)
      const inc = await createIncident(admin, {
        title: `${marker} open one`,
        services: [[svc.id, 'partial_outage']],
      })
      const running = await scheduleWindow(admin, {
        title: `${marker} running`,
        services: [[svc.id, 'under_maintenance']],
      })
      await postUpdate(admin, running.id, 'in_progress', 'started')
      const upcoming = await scheduleWindow(admin, {
        title: `${marker} upcoming`,
        services: [[svc.id, 'under_maintenance']],
        startMin: 2,
        endMin: 30,
      })

      const after = await must<{
        activeIncidents: { id: string }[]
        liveMaintenance: { id: string }[]
        upcomingMaintenance: { id: string }[]
      }>(admin, 'getStatusOverviewAdminFn', undefined, { method: 'GET' })
      expect(after.activeIncidents.map((i) => i.id)).toContain(inc.id)
      expect(after.liveMaintenance.map((i) => i.id)).toContain(running.id)
      expect(after.upcomingMaintenance.map((i) => i.id)).toContain(upcoming.id)

      const ui = await asPerson('contributor')
      await openAdmin(ui, '/admin/status?view=overview')
      // The Visitors card: what visitors currently see, and the public page.
      await expect(ui.getByText('Visitors currently see').first()).toBeVisible()
      await expect(ui.getByRole('link', { name: /View public page/ })).toHaveAttribute(
        'href',
        '/status'
      )
      for (const [card, title] of [
        ['Open incidents', `${marker} open one`],
        ['Maintenance in progress', `${marker} running`],
        ['Upcoming maintenance', `${marker} upcoming`],
      ] as const) {
        await expect(ui.getByRole('heading', { name: card }), card).toBeVisible()
        await expect(ui.getByText(title).first(), title).toBeVisible()
      }
      const upcomingRow = ui
        .locator('div', { has: ui.getByRole('button', { name: `${marker} upcoming` }) })
        .filter({ has: ui.getByRole('button', { name: 'Start now' }) })
        .last()
      await expect(upcomingRow.getByRole('button', { name: 'Start now' })).toBeVisible()
    } finally {
      // The scheduled window would otherwise start during a later test.
      await deleteMadeIncidents(admin)
      await admin.dispose()
    }
  }
)

test(
  'STA-A-57 the overview banner shows what visitors see, not gated services',
  {
    tag: '@nightly',
  },
  async ({ playwright, marker }) => {
    const sql = supportDb()
    const shown = await sql<{ id: string; visibility: string }[]>`
      SELECT id, visibility FROM status_components
      WHERE deleted_at IS NULL AND visibility <> 'hidden'`
    const admin = await personApi(playwright, 'admin')
    const anon = await playwright.request.newContext({ baseURL: supportEnv().baseUrl })
    try {
      if (shown.length > 0) {
        await sql`UPDATE status_components SET visibility = 'hidden'
          WHERE id IN ${sql(shown.map((row) => row.id))}`
      }
      const visible = await createService(admin, `${marker} Visible`)
      expect(visible.status).toBe('operational')
      const segment = await createSegment(marker)
      const gated = await createService(admin, `${marker} Gated`, {
        segmentIds: [segment.id],
        status: 'major_outage',
      })
      expect(gated.status).toBe('major_outage')

      const visitors = await publicSnapshot(anon)
      expect((visitors as unknown as { topLevel: { status: string } }).topLevel.status).toBe(
        'operational'
      )
      const overview = await must<{ topLevelStatus: string }>(
        admin,
        'getStatusOverviewAdminFn',
        undefined,
        { method: 'GET' }
      )
      expect(overview.topLevelStatus).toBe('operational')
    } finally {
      for (const row of shown) {
        await sql`UPDATE status_components SET visibility = ${row.visibility} WHERE id = ${row.id}`
      }
      await sql`UPDATE status_components SET deleted_at = now()
        WHERE name IN (${`${marker} Visible`}, ${`${marker} Gated`})`
      await admin.dispose()
      await anon.dispose()
    }
  }
)

test(
  'STA-A-63 a Not posted incident needs a decision on the Overview, and Not an outage clears it',
  { tag: '@nightly' },
  async ({ asPerson, marker }) => {
    const sql = supportDb()
    const name = `${marker} Checkout API health`
    // A Heartbeat monitor that has just gone Down: nothing probes it, and its
    // deadline is far enough ahead that the escalation sweep leaves it alone.
    const [monitor] = await sql<{ id: string }[]>`
      INSERT INTO status_components
        (id, name, public_name, check_type, check_config, interval_seconds, down_status, first_up_at, position)
      VALUES (gen_random_uuid(), ${name}, ${`${marker} Checkout API`}, 'heartbeat', '{"graceSeconds":3600}', 86400,
        'major_outage', now() - interval '1 day', 999)
      RETURNING id`
    await sql`
      INSERT INTO status_monitor_state (component_id, state, state_changed_at, last_ping_at)
      VALUES (${monitor.id}, 'down', now() - interval '5 minutes', now() - interval '5 minutes')`
    const [downtime] = await sql<{ id: string }[]>`
      INSERT INTO status_monitor_downtimes
        (id, component_id, started_at, confirmed_at, root_cause, state, post_at, draft_title, draft_body)
      VALUES (gen_random_uuid(), ${monitor.id}, now() - interval '5 minutes', now() - interval '4 minutes',
        'No ping for 1 h', 'not_posted', now() + interval '30 minutes',
        ${`${marker} Checkout API is unavailable`}, 'Payments may fail until this is fixed.')
      RETURNING id`
    try {
      const ui = await asPerson('contributor')
      await openAdmin(ui, '/admin/status')
      const card = ui.locator('[data-decision-card]').filter({ hasText: name })
      // Said once, in the line under the heading.
      await expect(card.getByText(/· Not posted/)).toBeVisible()
      await expect(card.getByText('Needs a decision')).toHaveCount(0)
      await expect(card.getByRole('heading', { name: `${name} is down` })).toBeVisible()
      await expect(card.getByText(/Posts in \d+ min, at .+, unless someone acts\./)).toBeVisible()
      await expect(card.getByText('Visitors currently see')).toBeVisible()
      await expect(card.locator('[data-after-post]')).toContainText(
        `${marker} Checkout API is unavailable`
      )
      await expect(card.getByRole('button', { name: /^Post( and email [\d,]+)?$/ })).toBeVisible()
      await expect(card.getByRole('button', { name: /^Snooze until \d/ })).toBeVisible()

      await card.getByRole('button', { name: 'Not an outage' }).click()
      await expect(card).toHaveCount(0)
      const [row] = await sql<{ state: string }[]>`
        SELECT state FROM status_monitor_downtimes WHERE id = ${downtime.id}`
      expect(row.state).toBe('dismissed')
    } finally {
      await sql`DELETE FROM status_monitor_downtimes WHERE component_id = ${monitor.id}`
      await sql`UPDATE status_components SET deleted_at = now() WHERE id = ${monitor.id}`
    }
  }
)
