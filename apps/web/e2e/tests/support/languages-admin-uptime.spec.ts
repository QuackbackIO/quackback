/**
 * Uptime monitoring and the status page in the teammate's or visitor's
 * language (area LANG-ADMIN-UPTIME), Languages plan phase 4, area A12.
 *
 * LANG-ADMIN-UPTIME-1: the monitors list (a checked monitor, a checked monitor
 * that is down with its stored cause worded in the language, and a service set
 * by hand, with its status menu), a monitor's page, its edit form with the
 * When down choices and the New monitor form read in German, Arabic (right to
 * left) and Russian: no English from the catalogue, no raw message ids, no
 * unfilled placeholders and, in Arabic and Russian, no stray Latin words; the page
 * carries the teammate's lang and dir and never scrolls sideways. Monitor
 * and service names are the workspace's words, marked to keep their own
 * direction, on the list, the page and the edit form's name fields. Pausing a
 * monitor still works and its state reads in the
 * language.
 *
 * LANG-ADMIN-UPTIME-2: the incidents (open and history), maintenance, new
 * maintenance window and subscribers views, the last with its Following and
 * Awaiting confirmation tabs holding a real follow and a real emailed
 * request: their tabs, rows, times and buttons read in the language, and
 * withdrawing the request says so in the language.
 *
 * LANG-ADMIN-UPTIME-3: Settings > Status reads in the language.
 *
 * LANG-ADMIN-UPTIME-5: a monitor down on a missed ping, its Not posted
 * incident, the open incidents and the overview read in the language, and
 * the stored cause shows in the teammate's words; the post the monitor
 * drafts is the workspace's content, in its main language. A posted
 * incident's report shows its title and update as written, each in its own
 * direction.
 *
 * LANG-ADMIN-UPTIME-4: a visitor's status page in Arabic, German and Russian:
 * a checked service's uptime bars and its response time chart (turned on,
 * with each hour's latency measured), a scheduled
 * maintenance and the email-only Subscribe dialog read in the visitor's
 * language, the maintenance title the workspace wrote keeps its own order,
 * and subscribing by email says so in the language.
 *
 * All four turn the status page on, so they run in support-isolated. Set
 * E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import type { APIRequestContext, Locator, Page } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { fromUuid, toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { isolatedSettingsBaseline, patchSettings } from '../../support/isolated-settings'
import { catalogue, expectDocIn, snap, words } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { ticketApi } from '../../support/tickets'
import { personApi } from '../../support/server-fns'
import { must } from '../../product/status'
import {
  adminLeftovers,
  adminPage,
  expectNoSidewaysScroll,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = ['de', 'ar', 'ru'] as const

/**
 * Names this spec makes (the workspace's words, not product copy): a
 * teammate's or customer's made name, and a service, incident or window named
 * with a test's marker, so a leftover of product copy that opens with one of
 * those words still fails.
 */
const MADE_NAMES =
  /(Teammate|Customer) [0-9a-z]{6,12}|(Uptime|Manual|Incident|Window) e2e-[a-z0-9-]+/

/** The computed bidi of `locator`: plaintext when it reads in its own direction. */
async function bidiOf(locator: Locator): Promise<string> {
  return locator.evaluate((el) => getComputedStyle(el).unicodeBidi)
}

/**
 * Text a test wrote (a title, an update, a window's message, a service's or
 * group's name carrying its marker), this spec's or another's still open: the workspace's
 * words, which a status page shows as written. Each is allowed as the exact
 * value, so product words drawn beside it (an "Edit {title}" label, a
 * sentence naming it) are still read.
 */
async function writtenByTests(): Promise<string[]> {
  const sql = supportDb()
  const rows = await sql`
    SELECT title AS text FROM status_incidents WHERE deleted_at IS NULL AND title LIKE '%e2e-%'
    UNION SELECT u.body FROM status_incident_updates u
      JOIN status_incidents i ON i.id = u.incident_id
      WHERE i.deleted_at IS NULL AND u.body LIKE '%e2e-%'
    UNION SELECT title FROM status_maintenance_windows WHERE title LIKE '%e2e-%'
    UNION SELECT message FROM status_maintenance_windows WHERE message LIKE '%e2e-%'
    UNION SELECT name FROM status_components WHERE deleted_at IS NULL AND name LIKE '%e2e-%'
    UNION SELECT public_name FROM status_components
      WHERE deleted_at IS NULL AND public_name LIKE '%e2e-%'
    UNION SELECT description FROM status_components
      WHERE deleted_at IS NULL AND description LIKE '%e2e-%'
    UNION SELECT name FROM status_component_groups WHERE name LIKE '%e2e-%'`
  // The leftover scan reads text with its spaces collapsed, and cuts allowed
  // values in order: longest first, so a name that starts another ("Uptime
  // <marker>" and "Uptime <marker>p") never leaves a piece of it behind.
  return rows
    .map((r) => (r.text as string).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
}

/** What a missed heartbeat stores as its root cause (the alert emails' words). */
const HEARTBEAT_MISSED = 'No ping arrived within the period and grace period'

/** What a checked monitor stores as the cause of a timed out check (the prober's words). */
const TIMED_OUT = 'Timed out'

/** Web and check terms the catalogue keeps in Latin letters in every language. */
const KEPT_TERMS = ['GET', '2xx', 'HTTP', 'HTTPS', 'URL', 'DNS', 'TCP', 'RSS', 'README']

async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string,
  scope?: string
): Promise<void> {
  await page.waitForLoadState('networkidle')
  const found = await adminLeftovers(page, locale, { allow, scope })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
}

async function created(res: Awaited<ReturnType<APIRequestContext['post']>>): Promise<string> {
  const text = await res.text()
  expect(res.ok(), text).toBe(true)
  return (JSON.parse(text) as { data: { id: string } }).data.id
}

/** A heartbeat monitor (no prober checks it), made the way the admin makes one. */
async function heartbeatMonitor(api: APIRequestContext, name: string): Promise<string> {
  const service = await must<{ id: string }>(api, 'createStatusComponentFn', {
    name,
    monitor: {
      checkType: 'heartbeat',
      intervalSeconds: 300,
      publicName: name,
      publishMode: 'confirm_first',
      visibility: 'everyone',
    },
  })
  return service.id
}

async function dropComponents(ids: string[]): Promise<void> {
  const sql = supportDb()
  for (const id of ids) {
    await sql`UPDATE status_components SET deleted_at = NOW() WHERE id = ${toUuid(id as `status_component_${string}`)}`
  }
}

test.describe(
  'uptime monitoring and the status page in each language',
  { tag: '@isolated' },
  () => {
    const baseline = isolatedSettingsBaseline()
    test.beforeEach(async () => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
      await baseline.apply()
      await patchSettings({
        feature_flags: { statusPage: true },
        metadata: { 'statusSettings.enabled': true, 'statusSettings.audience': 'public' },
      })
    })
    test.afterEach(() => baseline.restore())

    for (const locale of LOCALES) {
      test(
        `LANG-ADMIN-UPTIME-1-${locale} the monitors list, a monitor's page, its edit form and the New monitor form read in ${locale}, and pausing works`,
        { tag: '@core' },
        async ({ browser, newTeammate, marker, playwright, baseURL }) => {
          test.setTimeout(240_000)
          const w = catalogue(locale)
          const admin = await personApi(playwright, 'admin')
          const monitorName = `Uptime ${marker}`
          const monitorId = await heartbeatMonitor(admin, monitorName)
          const api = await ticketApi(playwright, baseURL)
          const manualId = await created(
            await api.post('/api/v1/status/services', { data: { name: `Manual ${marker}` } })
          )
          // A checked monitor that is down, its last check timed out. It is
          // made a checked monitor in the database with no check settings, so
          // the prober skips it and never replaces the stored cause.
          const downName = `Uptime ${marker}d`
          const downId = await created(
            await api.post('/api/v1/status/services', { data: { name: downName } })
          )
          await api.dispose()
          const sql = supportDb()
          const down = toUuid(downId as `status_component_${string}`)
          await sql`UPDATE status_components SET check_type = 'http' WHERE id = ${down}`
          await sql`INSERT INTO status_monitor_state (component_id, state, state_changed_at)
            VALUES (${down}, 'down', NOW() - INTERVAL '2 minutes')`
          await sql`INSERT INTO status_monitor_source_state
              (component_id, source_id, verdict, last_error, last_checked_at)
            VALUES (${down}, 'builtin', 'down', ${TIMED_OUT}, NOW())`
          const workspace = await workspaceName()
          const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
          const allow = [workspace, mate.name, mate.email, MADE_NAMES, ...KEPT_TERMS]
          try {
            await openAdminIn(page, '/admin/status/monitors', locale)
            const row = page.locator(`[data-monitor-row="${monitorName}"]`)
            await expect(row).toBeVisible({ timeout: 20_000 })
            // The monitor's name is the workspace's: it keeps its own direction.
            await expect(row.getByRole('link', { name: monitorName })).toHaveAttribute(
              'dir',
              'auto'
            )
            // The down monitor's stored cause reads in the teammate's words.
            const downRow = page.locator(`[data-monitor-row="${downName}"]`)
            await expect(downRow).toContainText(w['admin.status.monitors.cause.timeout'])
            await expect(downRow).not.toContainText(TIMED_OUT)
            await expectReads(page, locale, allow, 'monitors list')
            await snap(page, `uptime-${locale}-monitors`)

            // A service set by hand: its status menu names each status in the language.
            const manualRow = page.locator(`[data-monitor-row="Manual ${marker}"]`)
            await manualRow
              .getByRole('button', { name: w['portal.status.componentStatus.operational'] })
              .click()
            const menu = page.locator('[data-slot="popover-content"]')
            await expect(menu).toBeVisible()
            for (const key of [
              'portal.status.componentStatus.operational',
              'portal.status.componentStatus.majorOutage',
            ]) {
              await expect(menu.getByText(w[key], { exact: true })).toBeVisible()
            }
            await expectReads(
              page,
              locale,
              allow,
              'service status menu',
              '[data-slot="popover-content"]'
            )
            await snap(page, `uptime-${locale}-service-status-menu`)
            await page.keyboard.press('Escape')

            // A monitor's page, then pause it: the state pill says Paused in the language.
            await openAdminIn(page, `/admin/status/monitors/${monitorId}`, locale)
            await expect(
              page.getByRole('heading', { level: 1, name: monitorName })
            ).toHaveAttribute('dir', 'auto')
            await expectReads(page, locale, allow, 'monitor page')
            await snap(page, `uptime-${locale}-monitor-page`)
            await page.getByRole('button', { name: w['admin.status.monitors.pause'] }).click()
            const pauseDialog = page.getByRole('alertdialog')
            await expectReads(page, locale, allow, 'pause confirmation', '[role="alertdialog"]')
            await pauseDialog
              .getByRole('button', { name: w['admin.status.monitors.pause'] })
              .click()
            await expect(
              page.getByRole('button', { name: w['admin.status.monitors.resume'] })
            ).toBeVisible({ timeout: 20_000 })
            await expect(
              page.getByText(w['admin.status.monitors.state.paused'], { exact: true }).first()
            ).toBeVisible()
            await expectReads(page, locale, allow, 'paused monitor page')

            // Its edit form, with the When down choices open.
            await openAdminIn(page, `/admin/status/monitors/${monitorId}/edit`, locale)
            await expect(page.getByRole('link', { name: monitorName })).toHaveAttribute(
              'dir',
              'auto'
            )
            // The names typed into the form keep their own direction too.
            if (!(await page.locator('#monitor-public-name').isVisible())) {
              await page
                .getByRole('button', { name: w['admin.status.monitors.form.differentName'] })
                .click()
            }
            for (const field of ['#monitor-name', '#monitor-public-name']) {
              await expect(page.locator(field)).toHaveAttribute('dir', 'auto')
            }
            await expectReads(page, locale, allow, 'edit monitor form')
            await snap(page, `uptime-${locale}-edit-monitor`)

            await openAdminIn(page, '/admin/status/monitors/new', locale)
            await expect(
              page.getByRole('heading', { level: 1, name: w['admin.status.monitors.new'] })
            ).toBeVisible()
            await expectReads(page, locale, allow, 'new monitor form')
            await snap(page, `uptime-${locale}-new-monitor`)
          } finally {
            await context.close()
            await admin.dispose()
            await dropComponents([monitorId, manualId, downId])
          }
        }
      )

      test(
        `LANG-ADMIN-UPTIME-2-${locale} incidents, maintenance and subscribers with a follow and an emailed request read in ${locale}, and withdrawing works`,
        { tag: '@core' },
        async ({ browser, newTeammate, marker, playwright, baseURL }) => {
          test.setTimeout(240_000)
          const w = catalogue(locale)
          const sql = supportDb()
          const api = await ticketApi(playwright, baseURL)
          const serviceId = await created(
            await api.post('/api/v1/status/services', { data: { name: `Manual ${marker}` } })
          )
          const incidentId = await created(
            await api.post('/api/v1/status/incidents', {
              data: {
                kind: 'incident',
                title: `Incident ${marker}`,
                status: 'investigating',
                affectedComponents: [{ componentId: serviceId, componentStatus: 'major_outage' }],
                body: `Checkout requests fail for some people ${marker}`,
                notifySubscribers: false,
              },
            })
          )
          await api.dispose()
          const requested = `pending-${marker}@example.com`
          const workspace = await workspaceName()
          const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
          const allow = [workspace, mate.name, mate.email, MADE_NAMES, requested, ...KEPT_TERMS]
          try {
            // Someone follows the incident, and someone else asked for every
            // update by email and has not opened the link yet.
            const [follower] =
              await sql`SELECT id FROM principal WHERE type = 'user' ORDER BY created_at LIMIT 1`
            await sql`INSERT INTO status_incident_subscriptions (id, principal_id, incident_id, source)
              VALUES (gen_random_uuid(), ${follower.id},
                ${toUuid(incidentId as `status_incident_${string}`)}, 'email')
              ON CONFLICT DO NOTHING`
            await sql`INSERT INTO status_subscription_requests (id, email, token_hash, scope, expires_at)
              VALUES (gen_random_uuid(), ${requested}, ${`hash-${marker}`}, 'page',
                NOW() + INTERVAL '1 day')`
            allow.push(...(await writtenByTests()))
            // A follower's name is the person's own, shown as written.
            const followers = await sql`SELECT DISTINCT p.display_name FROM principal p
              JOIN status_incident_subscriptions s ON s.principal_id = p.id
              WHERE p.display_name IS NOT NULL`
            allow.push(...followers.map((r) => r.display_name as string))

            for (const view of ['open', 'all', 'maintenance'] as const) {
              await openAdminIn(page, `/admin/status?view=${view}`, locale)
              if (view !== 'maintenance') {
                await expect(page.getByText(`Incident ${marker}`).first()).toBeVisible({
                  timeout: 20_000,
                })
              }
              await expectReads(page, locale, allow, `status ${view}`)
              await snap(page, `uptime-${locale}-${view}`)
            }
            await openAdminIn(page, '/admin/status/maintenance/new', locale)
            await expectReads(page, locale, allow, 'new maintenance window')
            await snap(page, `uptime-${locale}-maintenance-new`)

            await openAdminIn(page, '/admin/status?view=subscribers', locale)
            const tabs = page.getByRole('tablist')
            await expect(
              tabs.getByRole('tab', { name: w['admin.status.subscribersView.tabSubscribers'] })
            ).toBeVisible({ timeout: 20_000 })
            await expectReads(page, locale, allow, 'subscribers')
            await snap(page, `uptime-${locale}-subscribers`)

            await tabs
              .getByRole('tab', { name: w['admin.status.subscribersView.tabFollowing'] })
              .click()
            const follow = page.getByText(`Incident ${marker}`).first()
            await expect(follow).toBeVisible()
            // The incident's title and the follower's name are the
            // workspace's and the person's words, each on the page's side.
            await expect(follow).toHaveClass(/\bwritten\b/)
            await expect(
              follow.locator('xpath=preceding-sibling::*[1]').locator('.written').first()
            ).toHaveClass(/\bwritten\b/)
            await expectReads(page, locale, allow, 'following an incident')
            await snap(page, `uptime-${locale}-subscribers-following`)

            await tabs
              .getByRole('tab', { name: w['admin.status.subscribersView.awaitingConfirmation'] })
              .click()
            await expect(page.getByText(requested)).toBeVisible()
            await expect(page.getByText(requested)).toHaveClass(/\bwritten\b/)
            await expect(
              page.getByText(w['admin.status.subscribersView.allUpdates'], { exact: true })
            ).toBeVisible()
            await expectReads(page, locale, allow, 'awaiting confirmation')
            await snap(page, `uptime-${locale}-subscribers-awaiting`)

            await page
              .getByRole('button', {
                name: words(locale, 'admin.status.subscribersView.withdrawLink', {
                  email: requested,
                }),
              })
              .click()
            await expect(
              page.getByText(
                words(locale, 'admin.status.subscribersView.withdrew', { email: requested })
              )
            ).toBeVisible({ timeout: 15_000 })
            await expect(page.getByText(requested)).toHaveCount(0)
          } finally {
            await context.close()
            await sql`DELETE FROM status_subscription_requests WHERE email = ${requested}`
            await sql`DELETE FROM status_incident_subscriptions WHERE incident_id = ${toUuid(incidentId as `status_incident_${string}`)}`
            await sql`UPDATE status_incidents SET deleted_at = NOW() WHERE id = ${toUuid(incidentId as `status_incident_${string}`)}`
            await dropComponents([serviceId])
          }
        }
      )

      test(
        `LANG-ADMIN-UPTIME-5-${locale} a monitor that missed its ping, its Not posted incident, the open incidents and the overview read in ${locale}, with the cause worded`,
        { tag: '@core' },
        async ({ browser, newTeammate, marker, playwright, baseURL }) => {
          test.setTimeout(180_000)
          const w = catalogue(locale)
          const sql = supportDb()
          const admin = await personApi(playwright, 'admin')
          const monitorName = `Uptime ${marker}`
          const monitorId = await heartbeatMonitor(admin, monitorName)
          // A second monitor whose downtime was posted as an incident.
          const postedName = `Uptime ${marker}p`
          const postedMonitorId = await heartbeatMonitor(admin, postedName)
          await admin.dispose()
          const api = await ticketApi(playwright, baseURL)
          const incidentId = await created(
            await api.post('/api/v1/status/incidents', {
              data: {
                kind: 'incident',
                title: `Incident ${marker}`,
                status: 'investigating',
                affectedComponents: [
                  { componentId: postedMonitorId, componentStatus: 'major_outage' },
                ],
                body: `Checkout is down ${marker}.`,
                notifySubscribers: false,
              },
            })
          )
          await api.dispose()
          const [posted] = await sql`INSERT INTO status_monitor_downtimes
              (id, component_id, started_at, state, root_cause, incident_id, posted_at)
            VALUES (gen_random_uuid(), ${toUuid(postedMonitorId as `status_component_${string}`)},
              NOW() - INTERVAL '20 minutes', 'posted', ${HEARTBEAT_MISSED},
              ${toUuid(incidentId as `status_incident_${string}`)}, NOW() - INTERVAL '15 minutes')
            RETURNING id`
          const component = toUuid(monitorId as `status_component_${string}`)
          // Down for ten minutes on a missed ping, its post still waiting.
          const [row] = await sql`INSERT INTO status_monitor_downtimes
              (id, component_id, started_at, state, root_cause, post_at)
            VALUES (gen_random_uuid(), ${component}, NOW() - INTERVAL '10 minutes', 'not_posted',
              ${HEARTBEAT_MISSED}, NOW() + INTERVAL '5 minutes')
            RETURNING id`
          await sql`UPDATE status_components SET status = 'major_outage' WHERE id = ${component}`
          const downtimeId = fromUuid('status_downtime', row.id as string)
          const cause = w['admin.status.monitors.cause.heartbeatMissed']
          const workspace = await workspaceName()
          const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
          const allow = [
            workspace,
            mate.name,
            mate.email,
            // The post a monitor drafts is the workspace's content, in its
            // main language (English here), not the teammate's.
            words('en', 'status.monitor.public.isDown', { name: monitorName }),
            words('en', 'status.monitor.public.investigating', { name: monitorName }),
            // The posted incident's update, as the workspace wrote it.
            `Checkout is down ${marker}.`,
            // Who posted it: the API key the test posted with, by its name.
            /support e2e (personal|workspace) key \d+/,
            MADE_NAMES,
            ...KEPT_TERMS,
          ]
          try {
            for (const [path, where] of [
              [`/admin/status/monitors/${monitorId}`, 'down monitor page'],
              [`/admin/status/incidents/${downtimeId}`, 'not posted incident'],
              [`/admin/status/incidents/${incidentId}`, 'posted incident report'],
              ['/admin/status?view=open', 'open incidents'],
              ['/admin/status?view=overview', 'overview'],
            ] as const) {
              await openAdminIn(page, path, locale)
              await expect(page.getByText(cause, { exact: false }).first()).toBeVisible({
                timeout: 20_000,
              })
              await expect(page.getByText(HEARTBEAT_MISSED)).toHaveCount(0)
              if (where === 'not posted incident') {
                // The drafted post is the workspace's words, in its own direction.
                await expect(page.locator('#np-title')).toHaveAttribute('dir', 'auto')
                await expect(page.locator('#np-body')).toHaveAttribute('dir', 'auto')
              }
              if (where === 'posted incident report') {
                // The incident's title and its update are the workspace's
                // words, each in its own direction, so the update's full stop
                // stays at its end on a right-to-left page.
                await expect(page.locator('[data-page-header] h1')).toHaveAttribute('dir', 'auto')
                const update = page
                  .locator('[data-timeline="public"] p')
                  .filter({ hasText: `Checkout is down ${marker}.` })
                await expect(update).toBeVisible()
                expect(await bidiOf(update)).toBe('plaintext')
              }
              if (where === 'overview') {
                // So is its preview on the decision card, title and body.
                const after = page.locator('[data-after-post]').filter({ hasText: monitorName })
                await expect(after).toContainText(monitorName)
                for (const part of [after.locator('p').nth(0), after.locator('p').nth(1)]) {
                  expect(await bidiOf(part)).toBe('plaintext')
                }
              }
              await expectReads(page, locale, allow, where)
              await snap(page, `uptime-${locale}-${where.replace(/ /g, '-')}`)
            }
          } finally {
            await context.close()
            await sql`DELETE FROM status_monitor_downtimes WHERE id IN (${row.id as string}, ${posted.id as string})`
            await sql`UPDATE status_incidents SET deleted_at = NOW() WHERE id = ${toUuid(incidentId as `status_incident_${string}`)}`
            await dropComponents([monitorId, postedMonitorId])
          }
        }
      )

      test(`LANG-ADMIN-UPTIME-3-${locale} Settings > Status reads in ${locale}`, async ({
        browser,
        newTeammate,
      }) => {
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        try {
          await openAdminIn(page, '/admin/settings/status', locale)
          await expectReads(
            page,
            locale,
            // The badge snippet's query (?uptime=30d) is typed as it is.
            [workspace, mate.name, mate.email, '?uptime=30d', ...KEPT_TERMS],
            'status settings'
          )
          await snap(page, `uptime-${locale}-status-settings`)
        } finally {
          await context.close()
        }
      })

      test(
        `LANG-ADMIN-UPTIME-4-${locale} a visitor's status page with uptime bars, response times, a maintenance and the email Subscribe dialog reads in ${locale}`,
        { tag: '@core' },
        async ({ browser, marker, playwright, baseURL }) => {
          test.setTimeout(180_000)
          const w = catalogue(locale)
          const sql = supportDb()
          const api = await ticketApi(playwright, baseURL)
          const serviceName = `Uptime ${marker}`
          const serviceId = await created(
            await api.post('/api/v1/status/services', { data: { name: serviceName } })
          )
          const windowTitle = `Window ${marker} for the database upgrade.`
          const maintenanceId = await created(
            await api.post('/api/v1/status/incidents', {
              data: {
                kind: 'maintenance',
                title: windowTitle,
                status: 'scheduled',
                affectedComponents: [
                  { componentId: serviceId, componentStatus: 'under_maintenance' },
                ],
                body: `Database upgrade ${marker}.`,
                scheduledStartAt: new Date(Date.now() + 86_400_000).toISOString(),
                scheduledEndAt: new Date(Date.now() + 90_000_000).toISOString(),
                notifySubscribers: false,
              },
            })
          )
          await api.dispose()
          // A checked monitor, paused so no prober checks it, measured every
          // hour of the last day with a response time, its chart turned on.
          const id = toUuid(serviceId as `status_component_${string}`)
          const start = new Date(Date.now() - 26 * 3_600_000)
          start.setUTCMinutes(0, 0, 0)
          await sql`UPDATE status_components
          SET check_type = 'http', public_name = ${serviceName}, first_up_at = ${start},
              paused_at = NOW(), created_at = ${start}, show_response_time = true
          WHERE id = ${id}`
          for (let hour = 0; hour < 24; hour++) {
            await sql`INSERT INTO status_monitor_rollups
              (component_id, source_id, granularity, bucket_start, checks, failures,
               latency_count, latency_sum_ms, latency_max_ms, latency_buckets)
            VALUES (${id}, 'builtin', 'hour', ${new Date(start.getTime() + hour * 3_600_000)},
              60, 0, 60, ${60 * (120 + hour * 5)}, ${200 + hour},
              '{0,0,60,0,0,0,0,0,0,0,0,0,0}'::int[])`
          }

          // Each visitor asks from an address of its own, so earlier runs'
          // subscribe requests never hold this one back.
          const context = await browser.newContext({
            baseURL: supportEnv().baseUrl,
            locale,
            extraHTTPHeaders: {
              'Accept-Language': `${locale},${locale.split('-')[0]};q=0.9`,
              'x-e2e-client-ip': `10.${randomBytes(3).join('.')}`,
            },
          })
          const page = await context.newPage()
          const workspace = await workspaceName()
          const allow = [
            workspace,
            serviceName,
            ...(await writtenByTests()),
            MADE_NAMES,
            ...KEPT_TERMS,
          ]
          const email = `visitor-${marker}@example.com`
          try {
            await page.goto('/status')
            await expectDocIn(page, locale)
            await expect(page.getByText(serviceName).first()).toBeVisible({ timeout: 20_000 })
            await expect(page.getByText(windowTitle).first()).toBeVisible()
            // The title the workspace wrote reads in its own direction.
            expect(await bidiOf(page.getByText(windowTitle).first())).toBe('plaintext')
            // The service's response time chart, its figure worded in the language.
            const chart = page.locator('[data-response-time]')
            await expect(chart).toBeVisible()
            await expect(chart).toContainText(
              w['portal.status.responseTime.label'].replace('{ms}', '').trim()
            )
            await expectReads(page, locale, allow, 'status page', 'main')
            await snap(page, `uptime-${locale}-status-page`)

            // The visitor subscribes by email alone.
            await page.getByRole('button', { name: w['portal.status.subscribe.cta'] }).click()
            const dialog = page.getByRole('dialog')
            await expect(
              dialog.getByRole('heading', { name: w['portal.status.subscribeDialog.title'] })
            ).toBeVisible()
            await expectReads(page, locale, allow, 'subscribe dialog', '[role="dialog"]')
            await snap(page, `uptime-${locale}-subscribe-dialog`)
            await dialog.getByRole('textbox').fill(email)
            await dialog
              .getByRole('button', { name: w['portal.status.subscribeDialog.submit'] })
              .click()
            await expect(
              dialog.getByText(w['portal.status.subscribeEmail.sentTitle'])
            ).toBeVisible()
            await expectReads(page, locale, [...allow, email], 'subscribe sent', '[role="dialog"]')
            await snap(page, `uptime-${locale}-subscribe-sent`)
          } finally {
            await context.close()
            await sql`DELETE FROM status_subscription_requests WHERE email = ${email}`
            await sql`UPDATE status_incidents SET deleted_at = NOW() WHERE id = ${toUuid(maintenanceId as `status_incident_${string}`)}`
            await dropComponents([serviceId])
          }
        }
      )
    }
  }
)
