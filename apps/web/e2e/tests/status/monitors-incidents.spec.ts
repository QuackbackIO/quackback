/**
 * Uptime monitors, end to end: a real checked monitor on the monitor fake
 * target, checked by the prober in the test server every 2 seconds, from Down
 * through its Not posted incident to the public page, the subscribers' inbox
 * and chat.
 *
 * Journeys: STA-M-05 (Confirm first, nobody acts), STA-M-20 (Post),
 * STA-M-21 (Snooze), STA-M-22 (Not an outage), STA-M-09 (recovery before the
 * post time), STA-M-10 (Post automatically), STA-M-11 (flap), STA-M-25
 * (First Up guard), STA-M-18 and STA-M-27 (a Not posted incident and its draft
 * stay private).
 *
 * Each test checks its own key on the target, so flipping its answer moves
 * only its own monitor. The posting time and a Snooze's end are not waited
 * for: `runEscalation` runs the escalation sweep for that one downtime as of
 * then, and the unattended post guard still probes the target for real.
 * Posting emails every page-wide subscriber in the workspace, so a test's
 * subscriber reads only mail that names its own monitor.
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { mailTo, waitForMail } from '../../support/mailpit'
import { monitorTarget } from '../../support/monitor-target-client'
import { connectIntegration, fakeProvider } from '../../support/fake-provider-client'
import { callServerFn } from '../../support/server-fns'
import { apiFor, createKey } from '../../support/api-client'
import { supportEnv } from '../../support/env'
import { runSweep } from '../../support/sweeps'
import {
  backdatePostedIncident,
  createMonitor,
  deleteMadeMonitors,
  monitorDetail,
  runEscalation,
  waitForOpenDowntime,
  waitForState,
} from '../../product/monitors'
import {
  deleteMadeIncidents,
  downtimeRow,
  mintPortalUser,
  must,
  searchList,
  type PortalUser,
  openAdmin,
  publicSnapshot,
  subscribeAs,
  unsubscribeAs,
} from '../../product/status'

// A monitor needs a few checks to go Up, then Down: allow two minutes.
test.describe.configure({ timeout: 120_000 })

let admin: APIRequestContext

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
})
test.afterEach(async () => {
  await deleteMadeMonitors(admin)
  await deleteMadeIncidents(admin)
  await admin.dispose()
})

/** Subjects of mail to `address` that name this test's monitor. */
async function mailsNaming(address: string, marker: string): Promise<string[]> {
  return (await mailTo(address)).map((m) => m.Subject).filter((s) => s.includes(marker))
}

/** Slack, connected once for the workspace, with a channel of this test's own. */
async function slackChannel(request: APIRequestContext, marker: string) {
  const { integrationId } = await connectIntegration(request, { type: 'slack' })
  const channelId = `C${marker
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
    .slice(-20)}`
  const added = await callServerFn(admin, 'addNotificationChannelFn', {
    integrationId,
    channelId,
    events: ['status.monitor_down', 'status.incident_created'],
  })
  expect(added.ok, added.error).toBe(true)
  return {
    channelId,
    remove: () => callServerFn(admin, 'removeNotificationChannelFn', { integrationId, channelId }),
  }
}

test(
  'STA-M-05 Confirm first, nobody acts: alerted, held as Not posted, then posted at its time',
  { tag: '@core' },
  async ({ asPerson, playwright, request, people, marker }) => {
    const slack = await slackChannel(request, marker)
    const sub = await mintPortalUser(playwright, marker)
    try {
      const m = await createMonitor(admin, marker)
      await subscribeAs(sub, 'components', [m.id])
      await waitForState(admin, m.id, 'up')

      await monitorTarget.script(m.key, { status: 503 })
      const downtime = await waitForOpenDowntime(m.id)
      expect(downtime.postAt).not.toBeNull()

      // The team is alerted: an email naming the Friendly name and when it posts...
      const alert = await waitForMail({
        to: people.people.admin.email,
        subject: `Down: ${m.friendlyName} (not posted, posts at`,
      })
      expect(alert.Subject).toContain(m.friendlyName)
      // ...and one Slack message.
      const [down] = await fakeProvider.waitForRequests({
        contains: m.friendlyName,
        host: 'slack.com',
      })
      expect(down.path).toBe('/api/chat.postMessage')

      // The incident page: went Down, confirmed, posts by itself, in that order.
      const ui = await asPerson('admin')
      await openAdmin(ui, `/admin/status/incidents/${downtime.id}`)
      await expect(ui.getByRole('heading', { name: `${m.friendlyName} is down` })).toBeVisible()
      const activity = ui.locator('ol', { hasText: 'went Down' }).locator('li')
      await expect(activity.first()).toContainText(`${m.friendlyName} went Down`)
      await expect(activity.nth(1)).toHaveText(/Confirmed Down, incident opened, not posted/)
      await expect(activity.last()).toContainText('Posts itself if nobody acts')
      await expect(ui.getByText(/^Posts in .+, at .+, unless someone acts\.$/)).toBeVisible()
      // Nobody outside the team hears of it before the post time.
      expect(await mailsNaming(sub.email, marker)).toEqual([])

      // At its post time, still failing: it posts under the public title.
      expect(await runEscalation(request, downtime.id, downtime.postAt!)).toBe('posted')
      const row = await downtimeRow(downtime.id)
      expect(row.state).toBe('posted')
      expect(row.posted_by).toBeNull()

      // Subscribers get one email, named by the public name.
      await waitForMail({ to: sub.email, subject: m.publicName! })
      await expect.poll(async () => (await mailsNaming(sub.email, marker)).length).toBe(1)
      // Slack: the original alert is edited to the public title, and a new
      // message announces the post (an edit notifies nobody).
      const posted = await fakeProvider.waitForRequests({
        contains: `Posted: ${m.publicName}`,
        host: 'slack.com',
        count: 2,
      })
      expect(posted.map((c) => c.path).sort()).toEqual([
        '/api/chat.postMessage',
        '/api/chat.update',
      ])
      expect(posted.every((c) => (c.json as { channel: string }).channel === slack.channelId)).toBe(
        true
      )

      // The public page reads the public title.
      const anon = await playwright.request.newContext({ baseURL: test.info().project.use.baseURL })
      const snapshot = await publicSnapshot(anon)
      expect(JSON.stringify(snapshot)).toContain(m.publicName!)
      await anon.dispose()
    } finally {
      await slack.remove()
      await unsubscribeAs(sub)
      await sub.api.dispose()
    }
  }
)

/**
 * A monitor that went Up, then Down: its Not posted incident. A subscriber
 * given here follows this monitor only, so other tests' posts never reach
 * them and the page-wide subscriber count other tests read stays put.
 */
async function downMonitor(
  marker: string,
  input: Parameters<typeof createMonitor>[2] = {},
  sub?: PortalUser
) {
  const m = await createMonitor(admin, marker, input)
  if (sub) await subscribeAs(sub, 'components', [m.id])
  await waitForState(admin, m.id, 'up')
  await monitorTarget.script(m.key, { status: 503 })
  const downtime = await waitForOpenDowntime(m.id)
  return { m, downtime }
}

test(
  'STA-M-20 Post: one click on "Post and email N" posts at once, under the public title',
  { tag: '@core' },
  async ({ asPerson, playwright, marker }) => {
    const sub = await mintPortalUser(playwright, marker)
    try {
      const { m, downtime } = await downMonitor(marker, {}, sub)
      const ui = await asPerson('admin')
      await openAdmin(ui, `/admin/status/incidents/${downtime.id}`)
      const post = ui.getByRole('button', { name: /^Post and email \d[\d,]*$/ })
      await expect(post).toBeVisible()
      await post.click()

      // No confirm: it posts at once and opens the report, under the public title.
      await expect(ui).toHaveURL(/\/admin\/status\/incidents\/status_incident_/)
      await expect(ui.getByRole('dialog')).toHaveCount(0)
      const title = `${m.publicName} is down`
      await expect(ui.getByRole('heading', { name: title })).toBeVisible()
      expect((await downtimeRow(downtime.id)).state).toBe('posted')

      // The subscriber is emailed under the public title.
      const mail = await waitForMail({ to: sub.email, subject: `Incident: ${title}` })
      expect(mail.Subject).not.toContain(m.friendlyName)

      // Visitors read the public title, never the Friendly name (D16). The
      // service line's own name on the public page is the public page's work
      // (not asserted here).
      const visitor = await ui.context().browser()!.newPage()
      await visitor.goto(`${test.info().project.use.baseURL}/status`)
      await expect(visitor.getByText(title).first()).toBeVisible()
      await expect(visitor.getByText(`${m.friendlyName} is down`)).toHaveCount(0)
      await visitor.close()
    } finally {
      await unsubscribeAs(sub)
      await sub.api.dispose()
    }
  }
)

test(
  'STA-M-21 Snooze: the post time moves to the chosen time, and nothing posts before it',
  { tag: '@core' },
  async ({ asPerson, request, people, marker }) => {
    const { m, downtime } = await downMonitor(marker)
    const ui = await asPerson('admin')
    await openAdmin(ui, `/admin/status/incidents/${downtime.id}`)
    const snooze = ui.getByRole('button', { name: /^Snooze until \d/ })
    const time = (await snooze.textContent())!.replace('Snooze until ', '')
    await snooze.click()
    await expect(ui.getByText(`Snoozed. It posts at ${time} if still down.`)).toBeVisible()

    // The deadline names the chosen time.
    await expect(ui.getByText(`, at ${time}, unless someone acts.`, { exact: false })).toBeVisible()
    const row = await downtimeRow(downtime.id)
    const until = row.snoozed_until!
    expect(row.post_at?.getTime()).toBe(until.getTime())

    // A minute before that time nothing posts; at it, still failing, it posts.
    expect(await runEscalation(request, downtime.id, new Date(until.getTime() - 60_000))).toBe(
      'skipped'
    )
    expect((await downtimeRow(downtime.id)).state).toBe('not_posted')
    expect(await runEscalation(request, downtime.id, until)).toBe('posted')

    // The monitor's Downtimes keep who snoozed it.
    await openAdmin(ui, `/admin/status/monitors/${m.id}`)
    await expect(ui.locator('[data-downtime-row]').first()).toContainText(
      `snoozed by ${people.people.admin.displayName} until`
    )
  }
)

test(
  'STA-M-22 Not an outage: nothing posts, and no past post until the dismissal is undone',
  { tag: '@core' },
  async ({ asPerson, request, marker }) => {
    const { m, downtime } = await downMonitor(marker)
    const ui = await asPerson('admin')
    await openAdmin(ui, `/admin/status/incidents/${downtime.id}`)
    await ui.getByRole('button', { name: 'Not an outage' }).click()
    await expect(ui.getByText('Dismissed as Not an outage.')).toBeVisible()
    await expect.poll(async () => (await downtimeRow(downtime.id)).state).toBe('dismissed')

    // Its post time passing posts nothing.
    expect(await runEscalation(request, downtime.id, downtime.postAt!)).toBe('skipped')
    expect(
      (await publicSnapshot(admin)).activeIncidents.some((i) => i.title.includes(marker))
    ).toBe(false)

    // It recovers. The monitor page names who dismissed it, and its hour
    // counts no downtime.
    await monitorTarget.script(m.key, {})
    await waitForState(admin, m.id, 'up')
    await expect
      .poll(async () => (await monitorDetail(admin, m.id)).health.hours24h.at(-1))
      .toBe(false)
    await openAdmin(ui, `/admin/status/monitors/${m.id}`)
    await expect(ui.locator('[data-downtime-row]').first()).toContainText(
      /Dismissed as Not an outage by /
    )

    // History: Undo dismissal is offered, Post as past incident is not.
    await openAdmin(ui, '/admin/status?view=all')
    const history = ui.locator('[data-history-row]', { hasText: m.friendlyName })
    // Other tests' Not posted incidents fold into one line: find this one.
    await searchList(ui, m.friendlyName, history)
    await expect(history).toContainText(/dismissed by .+/)
    await expect(history.getByRole('button', { name: 'Post as past incident' })).toHaveCount(0)
    await history.getByRole('button', { name: 'Undo dismissal' }).click()
    await expect(history.getByRole('button', { name: 'Post as past incident' })).toBeVisible()
  }
)

test(
  'STA-M-09 recovery before the post time: nothing posts, nobody is emailed, History says Not posted',
  { tag: '@core' },
  async ({ asPerson, playwright, request, marker }) => {
    const sub = await mintPortalUser(playwright, marker)
    try {
      const { m, downtime } = await downMonitor(marker, {}, sub)
      await monitorTarget.script(m.key, {})
      await waitForState(admin, m.id, 'up')
      await expect.poll(async () => (await downtimeRow(downtime.id)).ended_at).not.toBeNull()

      // Its old post time comes and goes.
      expect(await runEscalation(request, downtime.id, downtime.postAt!)).toBe('skipped')
      expect((await downtimeRow(downtime.id)).state).toBe('not_posted')

      const ui = await asPerson('admin')
      await openAdmin(ui, '/admin/status?view=all')
      const history = ui.locator('[data-history-row]', { hasText: m.friendlyName })
      await searchList(ui, m.friendlyName, history)
      await expect(history).toContainText(`${m.friendlyName} was down`)
      await expect(history).toContainText('recovered on its own')
      await expect(history.getByRole('button', { name: 'Post as past incident' })).toBeVisible()
      expect(
        (await publicSnapshot(admin)).activeIncidents.some((i) => i.title.includes(marker))
      ).toBe(false)
      expect(await mailsNaming(sub.email, marker)).toEqual([])
    } finally {
      await unsubscribeAs(sub)
      await sub.api.dispose()
    }
  }
)

test(
  'STA-M-10 Post automatically posts and emails once Down is confirmed; recovery resolves it',
  { tag: '@core' },
  async ({ asPerson, playwright, request, marker }) => {
    const sub = await mintPortalUser(playwright, marker)
    try {
      const { m, downtime } = await downMonitor(marker, { publishMode: 'post_automatically' }, sub)
      // Due at confirmation: the sweep's next tick posts it.
      expect(downtime.postAt!.getTime()).toBe(downtime.confirmedAt!.getTime())
      expect(await runEscalation(request, downtime.id, new Date())).toBe('posted')
      const title = `${m.publicName} is down`
      await waitForMail({ to: sub.email, subject: `Incident: ${title}` })

      const ui = await asPerson('admin')
      await openAdmin(ui, `/admin/status/incidents/${downtime.id}`)
      await expect(ui.getByRole('heading', { name: title })).toBeVisible()

      // It recovers: the incident resolves and subscribers get the Resolved
      // email (held for an unattended incident under five minutes, so it is
      // dated as one that lasted longer).
      await backdatePostedIncident(downtime.id, 6)
      await monitorTarget.script(m.key, {})
      await waitForMail({ to: sub.email, subject: `Resolved: ${title}` })
      await expect
        .poll(async () =>
          (await publicSnapshot(admin)).activeIncidents.some((i) => i.title === title)
        )
        .toBe(false)
      expect(await mailsNaming(sub.email, marker)).toHaveLength(2)
    } finally {
      await unsubscribeAs(sub)
      await sub.api.dispose()
    }
  }
)

test(
  'STA-M-11 flap: a target that keeps flipping has one incident, not one per flip',
  { tag: '@nightly' },
  async ({ asPerson, marker }) => {
    const { m, downtime } = await downMonitor(marker)
    for (let flip = 0; flip < 2; flip++) {
      await monitorTarget.script(m.key, {})
      await waitForState(admin, m.id, 'up')
      await monitorTarget.script(m.key, { status: 503 })
      await waitForState(admin, m.id, 'down')
    }
    // The same Not posted incident resumed each time.
    expect((await waitForOpenDowntime(m.id)).id).toBe(downtime.id)

    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status?view=open')
    await expect(ui.locator('[data-not-posted-row]', { hasText: m.friendlyName })).toHaveCount(1)
    await openAdmin(ui, `/admin/status/monitors/${m.id}`)
    await expect(ui.locator('[data-downtime-row]')).toHaveCount(1)
  }
)

test(
  'STA-M-25 First Up guard: a monitor that was never Up alerts the team and never posts',
  { tag: '@core' },
  async ({ asPerson, request, people, marker }) => {
    const m = await createMonitor(admin, marker)
    await monitorTarget.script(m.key, { status: 401 })
    const downtime = await waitForOpenDowntime(m.id)

    await waitForMail({ to: people.people.admin.email, subject: `Down: ${m.friendlyName} (` })

    // Before its deadline it already waits for a person: no posting time is
    // promised, Snooze is not offered, and one sent anyway is refused.
    const held = 'Down since it was set up; check its settings. It will not post by itself.'
    const ui = await asPerson('admin')
    await openAdmin(ui, `/admin/status/incidents/${downtime.id}`)
    await expect(ui.getByText(held)).toBeVisible()
    await expect(ui.getByText(/^Posts in /)).toHaveCount(0)
    await expect(ui.getByText('Posts itself if nobody acts')).toHaveCount(0)
    await expect(ui.getByRole('button', { name: /^Snooze until / })).toHaveCount(0)
    await expect(ui.getByRole('button', { name: /^Post( and email [\d,]+)?$/ })).toBeVisible()
    const snoozed = await callServerFn(admin, 'snoozeStatusDowntimeFn', {
      id: downtime.id,
      until: new Date(Date.now() + 30 * 60_000).toISOString(),
    })
    expect(snoozed.data).toMatchObject({ ok: false, code: 'HELD', reason: 'never_up' })
    expect((await downtimeRow(downtime.id)).snoozed_until).toBeNull()

    expect(await runEscalation(request, downtime.id, downtime.postAt!)).toBe('blocked')
    expect((await downtimeRow(downtime.id)).state).toBe('not_posted')
    await ui.reload()
    await expect(ui.getByText(held)).toBeVisible()
    expect(
      (await publicSnapshot(admin)).activeIncidents.some((i) => i.title.includes(marker))
    ).toBe(false)
  }
)

test(
  'STA-M-18 STA-M-27 a Not posted incident stays off the public page, RSS, the summary API, public history and subscriber mail',
  { tag: '@core' },
  async ({ playwright, request, people, marker }) => {
    const sub = await mintPortalUser(playwright, marker)
    const anon = await playwright.request.newContext({ baseURL: supportEnv().baseUrl })
    const created = createKey({ creatorEmail: people.people.admin.email, kind: 'personal' })
    const api = await apiFor(playwright, supportEnv().baseUrl, created.key)
    try {
      const { m, downtime } = await downMonitor(marker, {}, sub)
      // A draft title of its own, to look for everywhere.
      await must(admin, 'updateStatusDowntimeDraftFn', {
        id: downtime.id,
        title: `${marker} draft title`,
        body: `${marker} draft message`,
      })
      // The publish email reconciler (what an older version's notify sweep
      // ran) finds nothing to announce.
      await runSweep(request, 'status-notify')

      // The service line itself is on the page; its incident and draft are not.
      const pageRes = await anon.get('/status')
      expect(pageRes.status()).toBe(200)
      const page = await pageRes.text()
      expect(page).not.toContain(`${marker} draft`)
      expect(page).not.toContain(`${m.publicName} is down`)
      expect(page).not.toContain(`${m.friendlyName} is down`)
      const feedRes = await anon.get('/status/feed')
      expect(feedRes.status()).toBe(200)
      const feed = await feedRes.text()
      expect(feed).not.toContain(marker)
      const summaryRes = await api.get('/api/v1/status/summary')
      expect(summaryRes.status()).toBe(200)
      const summary = await summaryRes.text()
      expect(summary).not.toContain(`${marker} draft`)
      expect(summary).not.toContain(`${m.publicName} is down`)
      const history = await callServerFn(anon, 'listStatusHistoryFn', {}, { method: 'GET' })
      expect(history.ok, history.error).toBe(true)
      expect(JSON.stringify(history.data)).not.toContain(marker)
      // The service itself still reads Operational to visitors until it posts.
      const snapshot = await publicSnapshot(anon)
      const line = [
        ...snapshot.ungroupedComponents,
        ...snapshot.groups.flatMap((g) => g.components),
      ].find((c) => c.id === m.id)
      expect(line?.status).toBe('operational')
      expect(await mailsNaming(sub.email, marker)).toEqual([])
    } finally {
      await unsubscribeAs(sub)
      await sub.api.dispose()
      await anon.dispose()
      await api.dispose()
    }
  }
)
