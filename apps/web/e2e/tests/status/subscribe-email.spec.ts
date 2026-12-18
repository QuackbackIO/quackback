/**
 * Subscribing to the status page with just an email address, and "Get
 * updates for this incident": double opt-in through the emailed link, then
 * the status emails the address receives and the way out of them.
 *
 * Journeys: STA-S-33, STA-S-34, STA-S-35, STA-S-36, STA-S-37.
 *
 * Every address is new (it carries the marker). The per-address and
 * per-visitor limits share one client address across this file, so its tests
 * run one after another and each starts with those limits cleared.
 */
import type { APIRequestContext, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { callServerFn, personApi } from '../../support/server-fns'
import { supportEnv } from '../../support/env'
import { pollFor, supportDb } from '../../support/db'
import { getMailHeaders, linksIn, mailTo, waitForMail } from '../../support/mailpit'
import {
  createIncident,
  createService,
  deleteMadeIncidents,
  mintPortalUser,
  must,
  openAdmin,
  postUpdate,
  searchList,
} from '../../product/status'

test.describe.configure({ mode: 'default', timeout: 90_000 })

let admin: APIRequestContext
const contacts: string[] = []

test.beforeEach(async ({ playwright }) => {
  admin = await personApi(playwright, 'admin')
  await supportDb()`DELETE FROM rate_bucket WHERE key LIKE 'status-subscribe:%'`
})
test.afterEach(async () => {
  // A page-wide contact would get every later test's publish email.
  for (const email of contacts.splice(0)) {
    await supportDb()`
      UPDATE status_subscriptions SET unsubscribed_at = now()
      WHERE unsubscribed_at IS NULL AND principal_id IN (
        SELECT id FROM principal WHERE contact_email = ${email})`
  }
  await deleteMadeIncidents(admin)
  await admin.dispose()
})

function address(marker: string, label: string): string {
  const email = `${marker}-${label}-${Math.random().toString(36).slice(2, 7)}@contacts.example`
  contacts.push(email)
  return email
}

/** The contact principal holding an address, once one exists. */
async function contactOf(email: string) {
  const [row] = await supportDb()<{ id: string; type: string; user_id: string | null }[]>`
    SELECT id, type, user_id FROM principal WHERE contact_email = ${email}`
  return row ?? null
}

/** The confirmation link in the email sent to `to`. */
async function confirmLink(to: string): Promise<string> {
  const mail = await waitForMail({ to, subject: 'Confirm your' })
  const link = linksIn(mail).find((l) => l.includes('/status/confirm?token='))
  expect(link, 'a confirmation link').toBeTruthy()
  return link!
}

async function confirmFromEmail(page: Page, to: string): Promise<void> {
  await page.goto(await confirmLink(to))
  await expect(page.getByRole('heading', { name: 'Confirm your subscription' })).toBeVisible()
  // Opening the link subscribed nobody.
  expect(await contactOf(to)).toBeNull()
  await page.getByRole('button', { name: 'Confirm subscription' }).click()
  await expect(page.getByRole('heading', { name: "You're subscribed" })).toBeVisible()
}

test(
  'STA-S-33 a visitor subscribes with just an email, confirms it, and gets status emails',
  { tag: '@core' },
  async ({ page, asPerson, marker }) => {
    const svc = await createService(admin, `${marker} Email-only`)
    const email = address(marker, 'page')

    await page.goto('/status')
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: 'Subscribe', exact: true }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Subscribe to updates' })
    await dialog.getByLabel('Email').fill(email)
    await dialog.getByRole('button', { name: 'Subscribe', exact: true }).click()
    await expect(dialog.getByText('Check your email')).toBeVisible()
    await expect(dialog.getByText(`We sent a link to ${email}.`, { exact: false })).toBeVisible()

    await confirmFromEmail(page, email)
    const contact = await contactOf(email)
    expect(contact).toMatchObject({ type: 'anonymous', user_id: null })
    const [sub] = await supportDb()<{ scope: string; source: string }[]>`
      SELECT scope, source FROM status_subscriptions WHERE principal_id = ${contact!.id}`
    expect(sub).toEqual({ scope: 'page', source: 'email' })

    // The link works once.
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Already confirmed' })).toBeVisible()

    // The admin sees the address and how it subscribed.
    const ui = await asPerson('admin')
    await openAdmin(ui, '/admin/status?view=subscribers')
    const row = ui.locator('[data-subscriber-row]', { hasText: email })
    await searchList(ui, email, row, 'Search subscribers…')
    await expect(row.getByText('Confirmed by email')).toBeVisible()

    await createIncident(admin, {
      title: `${marker} email-only outage`,
      services: [[svc.id, 'major_outage']],
      notifySubscribers: true,
    })
    const mail = await waitForMail({ to: email, subject: `Incident: ${marker} email-only outage` })
    const unsubscribe = linksIn(mail).find((l) => /\/unsubscribe\?token=/.test(l))
    expect(unsubscribe).toBeTruthy()
    // An address without an account has no preferences to open.
    expect(linksIn(mail).some((l) => l.includes('/settings/preferences'))).toBe(false)
    const headers = await getMailHeaders(mail.ID)
    expect(headers['List-Unsubscribe']?.[0]).toMatch(/unsubscribe\?token=/)

    await page.goto(unsubscribe!)
    await page.getByRole('button', { name: /unsubscribe/i }).click()
    await pollFor('the opt-out', async () => {
      const [row] = await supportDb()<{ unsubscribed_at: Date | null }[]>`
        SELECT unsubscribed_at FROM status_subscriptions WHERE principal_id = ${contact!.id}`
      return row?.unsubscribed_at ? true : null
    })
  }
)

test(
  'STA-S-34 "Get updates for this incident" follows that incident only',
  { tag: '@core' },
  async ({ page, marker }) => {
    const svc = await createService(admin, `${marker} Follow`)
    const inc = await createIncident(admin, {
      title: `${marker} followed`,
      services: [[svc.id, 'partial_outage']],
    })
    const email = address(marker, 'follow')

    await page.goto(`/status/${inc.id}`)
    await page.waitForLoadState('networkidle')
    await page.getByRole('button', { name: 'Get updates for this incident' }).click()
    const dialog = page.getByRole('dialog', { name: 'Get updates for this incident' })
    await dialog.getByLabel('Email').fill(email)
    await dialog.getByRole('button', { name: 'Get updates' }).click()
    await expect(dialog.getByText('Check your email')).toBeVisible()

    await page.goto(await confirmLink(email))
    await expect(page.getByText(`${marker} followed`)).toBeVisible()
    await page.getByRole('button', { name: 'Confirm subscription' }).click()
    await expect(page.getByRole('heading', { name: "You're subscribed" })).toBeVisible()

    const contact = await contactOf(email)
    const follows = await supportDb()<{ incident_id: string }[]>`
      SELECT incident_id FROM status_incident_subscriptions
      WHERE principal_id = ${contact!.id} AND unsubscribed_at IS NULL`
    expect(follows).toHaveLength(1)
    expect(
      await supportDb()`SELECT 1 FROM status_subscriptions WHERE principal_id = ${contact!.id}`
    ).toHaveLength(0)

    // Another incident's publish is nothing they asked for; this one's update is.
    await createIncident(admin, {
      title: `${marker} unrelated`,
      services: [[svc.id, 'degraded_performance']],
      notifySubscribers: true,
    })
    await postUpdate(admin, inc.id, 'resolved', `${marker} all fixed`, { notifySubscribers: true })
    const resolved = await waitForMail({ to: email, subject: `${marker} followed` })
    expect(resolved.Subject).toContain('Resolved')
    expect((await mailTo(email)).some((m) => m.Subject.includes(`${marker} unrelated`))).toBe(false)

    // Once resolved, the incident page offers no follow.
    await page.goto(`/status/${inc.id}`)
    await expect(page.getByRole('heading', { name: `${marker} followed` })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Get updates for this incident' })).toHaveCount(0)
  }
)

test(
  'STA-S-35 asking never tells whether an address is known',
  { tag: '@core' },
  async ({ playwright, marker }) => {
    const known = await mintPortalUser(playwright, marker, 'known')
    const visitor = await playwright.request.newContext({ baseURL: supportEnv().baseUrl })
    try {
      const unknown = address(marker, 'unknown')
      const a = await callServerFn(visitor, 'requestStatusEmailSubscriptionFn', {
        email: known.email,
        scope: 'page',
      })
      const b = await callServerFn(visitor, 'requestStatusEmailSubscriptionFn', {
        email: unknown,
        scope: 'page',
      })
      expect(a).toEqual(b)
      expect(a.ok).toBe(true)
      // Both get a link; nothing is subscribed before it is used.
      await confirmLink(known.email)
      await confirmLink(unknown)
      const waiting = await must<{ email: string }[]>(
        admin,
        'listStatusSubscriptionRequestsAdminFn',
        undefined,
        { method: 'GET' }
      )
      expect(waiting.map((r) => r.email)).toEqual(
        expect.arrayContaining([known.email.toLowerCase(), unknown])
      )
      expect(
        await supportDb()`SELECT 1 FROM status_subscriptions WHERE principal_id = ${known.principalUuid}`
      ).toHaveLength(0)
    } finally {
      await visitor.dispose()
      await known.api.dispose()
    }
  }
)

test(
  'STA-S-36 an expired link subscribes nobody',
  { tag: '@nightly' },
  async ({ page, playwright, marker }) => {
    const visitor = await playwright.request.newContext({ baseURL: supportEnv().baseUrl })
    const email = address(marker, 'late')
    try {
      await callServerFn(visitor, 'requestStatusEmailSubscriptionFn', { email, scope: 'page' })
      const link = await confirmLink(email)
      await supportDb()`
        UPDATE status_subscription_requests SET expires_at = now() - interval '1 minute'
        WHERE email = ${email}`
      await page.goto(link)
      await expect(page.getByRole('heading', { name: 'This link has expired' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Confirm subscription' })).toHaveCount(0)
      expect(await contactOf(email)).toBeNull()
    } finally {
      await visitor.dispose()
    }
  }
)

test(
  'STA-S-37 one address is mailed a few times an hour, and one visitor is refused past its limit',
  { tag: '@nightly' },
  async ({ playwright, marker }) => {
    const visitor = await playwright.request.newContext({ baseURL: supportEnv().baseUrl })
    try {
      const flooded = address(marker, 'flood')
      for (let i = 0; i < 5; i++) {
        const res = await callServerFn(visitor, 'requestStatusEmailSubscriptionFn', {
          email: flooded,
          scope: 'page',
        })
        expect(res.ok).toBe(true)
      }
      await waitForMail({ to: flooded, subject: 'Confirm your' })
      await pollFor('three links only', async () =>
        (await mailTo(flooded)).length === 3 ? true : null
      )

      // Five requests so far from this address; the tenth is the last allowed.
      for (let i = 0; i < 5; i++) {
        const res = await callServerFn(visitor, 'requestStatusEmailSubscriptionFn', {
          email: address(marker, `n${i}`),
          scope: 'page',
        })
        expect(res.ok).toBe(true)
      }
      const refused = await callServerFn(visitor, 'requestStatusEmailSubscriptionFn', {
        email: address(marker, 'over'),
        scope: 'page',
      })
      expect(refused.ok).toBe(false)
      expect(refused.code).toBe('RATE_LIMITED')
    } finally {
      await visitor.dispose()
    }
  }
)
