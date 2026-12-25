/**
 * Status admin: a monitor's Not posted incident, from the Incidents Open tab
 * and its incident page. Post is one click with no confirm, Snooze moves the
 * post time and History says who snoozed, and Not an outage keeps it off the
 * page until the dismissal is undone.
 *
 * Journeys: STA-M-06, STA-M-07, STA-M-08.
 *
 * The Not posted incidents are written straight to the database on Heartbeat
 * monitors nothing pings (`createNotPosted`): no prober runs against them and
 * the escalation sweep never posts them by itself. Posting from the Open row
 * would email every subscriber in the workspace, so Post is clicked on the
 * incident page with Notify off; the row's label is checked, not clicked.
 */
import type { APIRequestContext } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { personApi, callServerFn } from '../../support/server-fns'
import {
  createNotPosted,
  deleteMadeIncidents,
  downtimeRow,
  incidentRow,
  openAdmin,
  publicSnapshot,
  recoverDowntime,
  searchList,
} from '../../product/status'

test.describe.configure({ timeout: 60_000 })

let admin: APIRequestContext

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async () => {
  await deleteMadeIncidents(admin)
  await admin.dispose()
})

test(
  'STA-M-06 Post is one click with no confirm, and the public page reads the public title',
  { tag: '@core' },
  async ({ asPerson, people, marker }) => {
    const np = await createNotPosted(admin, marker)
    const ui = await asPerson('admin')

    // On the Open tab it needs a decision, named by the Friendly name, with
    // the deadline line and a Post button that names who it emails.
    await openAdmin(ui, '/admin/status?view=open')
    const row = ui.locator('[data-not-posted-row]', { hasText: np.friendlyName })
    await expect(row.getByRole('heading', { name: `${np.friendlyName} is down` })).toBeVisible()
    await expect(row.getByText(/^Posts in .+, at .+, unless someone acts\.$/)).toBeVisible()
    await expect(row.getByRole('button', { name: /^Post( and email [\d,]+)?$/ })).toBeVisible()
    await expect(ui.locator('[data-attention-badge]')).toBeVisible()

    // Its page: the draft is editable; Notify off posts without email.
    await row.getByRole('heading').click()
    await expect(ui).toHaveURL(new RegExp(`/admin/status/incidents/${np.id}`))
    await expect(ui.getByRole('heading', { name: `${np.friendlyName} is down` })).toBeVisible()
    await expect(ui.getByLabel('Title')).toHaveValue(`${np.publicName} is down`)
    const notify = ui.getByRole('switch')
    if ((await notify.getAttribute('aria-checked')) === 'true') await notify.click()
    await ui.getByRole('button', { name: 'Post', exact: true }).click()

    // No confirm: it posts at once and opens the report.
    await expect(ui).toHaveURL(/\/admin\/status\/incidents\/status_incident_/)
    await expect(ui.getByRole('dialog')).toHaveCount(0)
    const row2 = await downtimeRow(np.id)
    expect(row2.state).toBe('posted')
    expect(row2.posted_by).toBe(toUuid(people.people.admin.principalId as `principal_${string}`))
    const incidentId = ui.url().split('/').pop()!.split('?')[0]
    const incident = await incidentRow(incidentId)
    expect(incident).toMatchObject({ title: `${np.publicName} is down`, notify_subscribers: false })
    await expect(ui.getByRole('heading', { name: `${np.publicName} is down` })).toBeVisible()
    // The incident's own page, updated in place: its update box and timeline.
    await expect(ui.getByPlaceholder(/What's the latest\?/)).toBeVisible()
    await expect(ui.getByRole('heading', { name: 'Timeline' })).toBeVisible()

    // Visitors read the public title, never the Friendly name (D16).
    const snapshot = await publicSnapshot(admin)
    const shown = snapshot.activeIncidents.find((i) => i.id === incidentId)
    expect(shown?.title).toBe(`${np.publicName} is down`)

    // A second Post is refused with the time it posted.
    const again = await callServerFn(admin, 'postStatusDowntimeFn', { id: np.id })
    expect(again.data).toMatchObject({ ok: false, code: 'ALREADY_POSTED' })
    await callServerFn(admin, 'deleteStatusIncidentFn', { id: incidentId })
  }
)

test(
  'STA-M-07 Snooze moves the post time and History says who snoozed',
  { tag: '@core' },
  async ({ asPerson, people, marker }) => {
    const np = await createNotPosted(admin, marker, { postInMinutes: 4 })
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status?view=open')
    const row = ui.locator('[data-not-posted-row]', { hasText: np.friendlyName })
    const snooze = row.getByRole('button', { name: /^Snooze until \d/ })
    const time = (await snooze.textContent())!.replace('Snooze until ', '')
    await snooze.click()

    await expect
      .poll(async () => (await downtimeRow(np.id)).snoozed_until?.getTime() ?? null)
      .not.toBeNull()
    const after = await downtimeRow(np.id)
    expect(after.state).toBe('not_posted')
    expect(after.post_at?.getTime()).toBe(after.snoozed_until?.getTime())
    expect(after.snoozed_by).toBe(toUuid(people.people.admin.principalId as `principal_${string}`))
    // About 30 minutes ahead, on the quarter hour, at the time the button named.
    const until = after.snoozed_until!
    expect(until.getMinutes() % 15).toBe(0)
    expect(until.getTime() - Date.now()).toBeGreaterThan(20 * 60_000)
    await expect(
      row.getByText(`, at ${time}, unless someone acts.`, { exact: false })
    ).toBeVisible()

    // It recovers before then: History shows it, and who snoozed it until when.
    await recoverDowntime(np.id)
    await openAdmin(ui, '/admin/status?view=all')
    const history = ui.locator('[data-history-row]', { hasText: np.friendlyName })
    // Other tests' Not posted incidents fold into one line: find this one.
    await searchList(ui, np.friendlyName, history)
    await expect(history).toContainText(`${np.friendlyName} was down`)
    await expect(history).toContainText('recovered on its own')
    await expect(history).toContainText(/snoozed by .+ until /)
    await expect(history.getByRole('button', { name: 'Post as past incident' })).toBeVisible()
  }
)

test(
  'STA-M-08 Not an outage never posts, and Post as past incident waits for Undo dismissal',
  { tag: '@core' },
  async ({ asPerson, marker }) => {
    const np = await createNotPosted(admin, marker)
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status?view=open')
    const row = ui.locator('[data-not-posted-row]', { hasText: np.friendlyName })
    await row.getByRole('button', { name: 'Not an outage' }).click()
    await expect.poll(async () => (await downtimeRow(np.id)).state).toBe('dismissed')
    await expect(row).toHaveCount(0)

    // Not posted anywhere public.
    const snapshot = await publicSnapshot(admin)
    expect(snapshot.activeIncidents.some((i) => i.title.includes(marker))).toBe(false)

    // History: dismissed by someone; no Post as past incident, only Undo dismissal.
    await recoverDowntime(np.id)
    await openAdmin(ui, '/admin/status?view=all')
    const history = ui.locator('[data-history-row]', { hasText: np.friendlyName })
    await searchList(ui, np.friendlyName, history)
    await expect(history).toContainText(/dismissed by .+/)
    await expect(history.getByRole('button', { name: 'Post as past incident' })).toHaveCount(0)
    const refused = await callServerFn(admin, 'postStatusDowntimeAsPastIncidentFn', { id: np.id })
    expect(refused.data).toMatchObject({ ok: false, code: 'DISMISSED' })

    await history.getByRole('button', { name: 'Undo dismissal' }).click()
    await expect.poll(async () => (await downtimeRow(np.id)).state).toBe('not_posted')
    await expect(history.getByRole('button', { name: 'Post as past incident' })).toBeVisible()
  }
)
