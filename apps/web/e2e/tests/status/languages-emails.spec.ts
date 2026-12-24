/**
 * Status page emails in each subscriber's language (area LANG-EMS): the
 * incident email in a chosen German and the scheduled maintenance email in a
 * chosen Arabic (right to left), with the incident's status, each service's
 * status and the window's month worded in that language. The incident title,
 * its update and the service names stay as written.
 *
 * Languages plan, phase 2 (P2.2).
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { mailText } from '../../support/email-journeys'
import { waitForMail } from '../../support/mailpit'
import { personApi } from '../../support/server-fns'
import {
  emailWords,
  expectMailIn,
  setPersonLanguage,
  workspaceName,
} from '../../support/languages-people'
import {
  createIncident,
  createService,
  deleteMadeIncidents,
  mintPortalUser,
  subscribeAs,
  unsubscribeAs,
  type PortalUser,
} from '../../product/status'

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
  await deleteMadeIncidents(admin)
  await admin.dispose()
})

async function subscriberIn(
  playwright: Parameters<typeof mintPortalUser>[0],
  marker: string,
  locale: string
): Promise<PortalUser> {
  const u = await mintPortalUser(playwright, marker, locale)
  users.push(u)
  await setPersonLanguage(u.userUuid, { chosen: locale })
  await subscribeAs(u, 'page')
  return u
}

test(
  'LANG-EMS-1 an incident email in a chosen German: subject, heading, status and service status worded; title, update and service name as written',
  { tag: '@nightly' },
  async ({ playwright, marker }) => {
    const workspace = await workspaceName()
    const svc = await createService(admin, `${marker} Web`)
    const sub = await subscriberIn(playwright, marker, 'de')
    const title = `${marker} outage`
    await createIncident(admin, {
      title,
      body: `${marker} line one`,
      services: [[svc.id, 'major_outage']],
      notifySubscribers: true,
    })
    const subject = emailWords('de', 'email.status.incidentSubject', { title })
    const mail = await waitForMail({ to: sub.email, subject })
    expect(mail.Subject).toBe(subject)
    const text = mailText(mail)
    expect(text).toContain(emailWords('de', 'email.status.incidentHeading'))
    expect(text).toContain(emailWords('de', 'email.status.incidentBody', { workspace }))
    expect(text).toContain(emailWords('de', 'portal.status.lifecycle.investigating'))
    expect(text).toContain(
      `${marker} Web: ${emailWords('de', 'portal.status.componentStatus.majorOutage')}`
    )
    expect(text).toContain(emailWords('de', 'email.status.affected'))
    expect(text).toContain(emailWords('de', 'email.status.viewLive'))
    expect(text).toContain(`${marker} line one`)
    expect(text).not.toContain(emailWords('en', 'email.status.viewLive'))
    expectMailIn(mail, 'de')
  }
)

test(
  "LANG-EMS-2 a scheduled maintenance email in a chosen Arabic, right to left, the window's month in Arabic",
  { tag: '@nightly' },
  async ({ playwright, marker }) => {
    const workspace = await workspaceName()
    const svc = await createService(admin, `${marker} Db`)
    const sub = await subscriberIn(playwright, marker, 'ar')
    const day = new Date(Date.now() + 2 * 86_400_000)
    const start = new Date(
      Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 2, 0)
    )
    const title = `${marker} upgrade`
    await createIncident(admin, {
      kind: 'maintenance',
      title,
      body: `${marker} planned work`,
      services: [[svc.id, 'under_maintenance']],
      scheduledStartAt: start,
      scheduledEndAt: new Date(start.getTime() + 2 * 3_600_000),
      notifySubscribers: true,
    })
    const subject = emailWords('ar', 'email.status.maintenanceSubject', { title })
    const mail = await waitForMail({ to: sub.email, subject })
    expect(mail.Subject).toBe(subject)
    const text = mailText(mail)
    expect(text).toContain(emailWords('ar', 'email.status.maintenanceBody', { workspace }))
    expect(text).toContain(emailWords('ar', 'email.status.window'))
    expect(text).toContain(emailWords('ar', 'email.status.viewPage'))
    expect(text).toContain(`${marker} planned work`)
    const month = start.toLocaleString('ar', { month: 'long', timeZone: 'UTC' })
    expect(text).toContain(month)
    expect(text).not.toContain(start.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' }))
    expectMailIn(mail, 'ar')
  }
)
