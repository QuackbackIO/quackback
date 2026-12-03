/**
 * A group's shared incident, end to end: two real checked monitors in one
 * group on the monitor fake target, checked by the prober in the test server
 * every 2 seconds.
 *
 * Journeys: STA-M-90 (two monitors in a group go Down together: one Not
 * posted incident listing both, posted once at the group's time, resolved
 * only once both are Up), STA-M-91 (a monitor joining the group's incident
 * after a person posted it).
 *
 * Each test makes its own group and checks its own keys on the target. The
 * posting time is not waited for: `runEscalation` runs the escalation sweep
 * for one of the group's downtimes as of the group's post time, and the
 * unattended post guard still probes the target for real.
 */
import type { APIRequestContext } from '@playwright/test'
import { fromUuid, toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { personApi, callServerFn } from '../../support/server-fns'
import { pollFor, supportDb } from '../../support/db'
import { monitorTarget } from '../../support/monitor-target-client'
import {
  createMonitor,
  deleteMadeMonitors,
  runEscalation,
  waitForOpenDowntime,
  waitForState,
  type Monitor,
} from '../../product/monitors'
import { deleteMadeIncidents, must, openAdmin } from '../../product/status'

// Monitors need a few checks to go Up, then Down: allow three minutes.
test.describe.configure({ timeout: 180_000 })

let admin: APIRequestContext
const groups: string[] = []

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async () => {
  await deleteMadeMonitors(admin)
  await deleteMadeIncidents(admin)
  for (const id of groups.splice(0)) await callServerFn(admin, 'deleteStatusGroupFn', { id })
  await admin.dispose()
})

const downtimeUuid = (id: string) => toUuid(id as `status_downtime_${string}`)
const componentUuid = (id: string) => toUuid(id as `status_component_${string}`)

/** A group of two monitors, both Up. */
async function groupOfTwo(marker: string): Promise<[Monitor, Monitor]> {
  const group = await must<{ id: string }>(admin, 'createStatusGroupFn', {
    name: `${marker} Payments`,
  })
  groups.push(group.id)
  const checkout = await createMonitor(admin, `${marker}-a`, {
    groupId: group.id,
    name: `${marker} Checkout health`,
    publicName: `${marker} Checkout`,
  })
  const cards = await createMonitor(admin, `${marker}-b`, {
    groupId: group.id,
    name: `${marker} Cards health`,
    publicName: `${marker} Cards`,
  })
  await waitForState(admin, checkout.id, 'up')
  await waitForState(admin, cards.id, 'up')
  return [checkout, cards]
}

interface DowntimeFacts {
  state: string
  post_at: Date | null
  group_draft_id: string | null
  incident_id: string | null
  draft_post_at: Date | null
}

async function facts(downtimeId: string): Promise<DowntimeFacts> {
  const [row] = await supportDb()<DowntimeFacts[]>`
    SELECT d.state, d.post_at, d.group_draft_id, d.incident_id, g.post_at AS draft_post_at
    FROM status_monitor_downtimes d
    LEFT JOIN status_group_drafts g ON g.id = d.group_draft_id
    WHERE d.id = ${downtimeUuid(downtimeId)}`
  if (!row) throw new Error(`no downtime ${downtimeId}`)
  return row
}

/** What the incident shows for each monitor, by component. */
async function linksOf(incidentUuid: string): Promise<Record<string, string>> {
  const rows = await supportDb()<{ component_id: string; component_status: string }[]>`
    SELECT component_id, component_status FROM status_incident_components
    WHERE incident_id = ${incidentUuid}`
  return Object.fromEntries(
    rows.map((r) => [fromUuid('status_component', r.component_id), r.component_status])
  )
}

async function incidentStatus(incidentUuid: string): Promise<string> {
  const [row] = await supportDb()<{ status: string }[]>`
    SELECT status FROM status_incidents WHERE id = ${incidentUuid}`
  return row!.status
}

test(
  'STA-M-90 two monitors of a group go Down together: one incident, posted once, resolved when both are Up',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const [checkout, cards] = await groupOfTwo(marker)
    await monitorTarget.script(checkout.key, { status: 503 })
    await monitorTarget.script(cards.key, { status: 503 })
    const first = await waitForOpenDowntime(checkout.id)
    const second = await waitForOpenDowntime(cards.id)

    // One Not posted incident for the group: the draft holds the post time.
    const [a, b] = [await facts(first.id), await facts(second.id)]
    expect(a.group_draft_id).not.toBeNull()
    expect(b.group_draft_id).toBe(a.group_draft_id)
    expect(a.post_at).toBeNull()
    expect(b.post_at).toBeNull()
    expect(a.draft_post_at).not.toBeNull()

    // The team sees one item that names both monitors.
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status?view=open')
    const rows = ui.locator('[data-not-posted-row]', { hasText: marker })
    await expect(rows).toHaveCount(1)
    await openAdmin(ui, `/admin/status/incidents/${first.id}`)
    await expect(ui.locator('[data-group-monitors]')).toContainText(checkout.publicName!)
    await expect(ui.locator('[data-group-monitors]')).toContainText(cards.publicName!)

    // At the group's post time the sweep posts both, once.
    expect(
      await runEscalation(ui.request, first.id, new Date(a.draft_post_at!.getTime() + 1_000))
    ).toBe('posted')
    const [postedA, postedB] = [await facts(first.id), await facts(second.id)]
    expect(postedA.state).toBe('posted')
    expect(postedB.state).toBe('posted')
    expect(postedB.incident_id).toBe(postedA.incident_id)
    const incident = postedA.incident_id!
    expect(await linksOf(incident)).toEqual({
      [checkout.id]: 'major_outage',
      [cards.id]: 'major_outage',
    })

    // Visitors read both services on the incident page, by public name.
    const visitor = await ui.context().browser()!.newPage()
    await visitor.goto(
      `${test.info().project.use.baseURL}/status/${fromUuid('status_incident', incident)}`
    )
    await expect(visitor.getByText(`${marker} Payments is down`).first()).toBeVisible()
    await expect(visitor.getByText(checkout.publicName!, { exact: true })).toBeVisible()
    await expect(visitor.getByText(cards.publicName!, { exact: true })).toBeVisible()
    await visitor.close()

    // One monitor back: the incident stays open, its line is Operational.
    await monitorTarget.script(checkout.key, { status: 200 })
    await waitForState(admin, checkout.id, 'up')
    expect(await incidentStatus(incident)).toBe('investigating')
    expect((await linksOf(incident))[checkout.id]).toBe('operational')

    // Both back: it resolves itself.
    await monitorTarget.script(cards.key, { status: 200 })
    await waitForState(admin, cards.id, 'up')
    await pollFor('the group incident to resolve', async () =>
      (await incidentStatus(incident)) === 'resolved' ? true : null
    )
  }
)

test(
  'STA-M-91 a monitor going Down after its group was posted joins the open incident',
  { tag: '@nightly' },
  async ({ asPerson, marker }) => {
    const [checkout, cards] = await groupOfTwo(marker)
    await monitorTarget.script(checkout.key, { status: 503 })
    const first = await waitForOpenDowntime(checkout.id)

    // A person posts the group's incident.
    const ui = await asPerson('admin')
    await openAdmin(ui, `/admin/status/incidents/${first.id}`)
    await ui.getByRole('button', { name: /^Post( and email \d[\d,]*)?$/ }).click()
    await expect(ui).toHaveURL(/\/admin\/status\/incidents\/status_incident_/)
    const incident = (await facts(first.id)).incident_id!

    // Cards fails later: it attaches to the posted group and joins through the guard.
    await monitorTarget.script(cards.key, { status: 503 })
    const joiner = await waitForOpenDowntime(cards.id)
    const joined = await facts(joiner.id)
    expect(joined.group_draft_id).toBe((await facts(first.id)).group_draft_id)
    expect(await runEscalation(ui.request, joiner.id, new Date(Date.now() + 1_000))).toBe('posted')
    expect((await facts(joiner.id)).incident_id).toBe(incident)
    expect(await linksOf(incident)).toMatchObject({ [cards.id]: 'major_outage' })
    const updates = await supportDb()<{ body: string }[]>`
      SELECT body FROM status_incident_updates WHERE incident_id = ${incident}`
    expect(updates.filter((u) => u.body === `This also affects ${cards.publicName}.`)).toHaveLength(
      1
    )
    const [other] = await supportDb()<{ count: number }[]>`
      SELECT count(*)::int AS count FROM status_monitor_downtimes
      WHERE component_id = ${componentUuid(cards.id)} AND incident_id IS NOT NULL
        AND incident_id <> ${incident}`
    expect(other.count).toBe(0)
  }
)
