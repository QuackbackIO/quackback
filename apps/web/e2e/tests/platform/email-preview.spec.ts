/**
 * Settings > Email, an email's sheet: a preview of the email on sample
 * content in the workspace brand, and "Send test to me".
 *
 * Journeys:
 * - EML-PREVIEW-1 (@core) an admin opens a row: the sheet shows the subject
 *   and sender, and the email in a sandboxed frame.
 * - EML-PREVIEW-2 (@core) "Send test to me" arrives in the mailbox of the
 *   signed-in teammate only, with the subject the preview showed, and is
 *   logged as a test, not as the email it tests.
 * - EML-PREVIEW-3 (@core) the eleventh test in an hour is refused, and
 *   no eleventh message arrives.
 * - EML-PREVIEW-4 (@nightly) a changelog manager can preview the changelog
 *   email and send themselves a test of it; a support email previews with no
 *   From and offers no test.
 * - EML-PREVIEW-5 (@nightly) a row with several emails picks between them, the
 *   arrows step to the emails beside it, and an always-sent email has a
 *   preview too.
 *
 * Previews and tests change nothing workspace-wide, so nothing here is
 * isolated. Each journey that sends uses a teammate of its own, so every
 * message and rate count found is the journey's.
 */
import type { Browser, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { newTeammate, type Teammate } from '../../support/api-client'
import { mintSession } from '../../support/teammates'
import { emailLogFor, mailTo, waitForMail } from '../../support/mailpit'
import { callServerFn } from '../../support/server-fns'
import { waitForHydration } from '../../utils/helpers'

test.describe.configure({ timeout: 90_000 })

const NEW_COMMENT_SUBJECT = 'New comment on "Export reports as CSV"'

async function openEmailsTab(page: Page) {
  await page.goto('/admin/settings/email')
  await waitForHydration(page.getByRole('button', { name: /^Always sent/ }))
}

async function signedIn(browser: Browser, mate: Teammate) {
  const context = await browser.newContext({ storageState: await mintSession(mate.userId) })
  return { context, page: await context.newPage() }
}

async function openRow(page: Page, name: string) {
  await page.getByRole('button', { name: `Preview of ${name}`, exact: true }).click()
  const sheet = page.getByRole('dialog')
  await expect(sheet.getByTestId('email-preview-subject')).toBeVisible()
  return sheet
}

test(
  'EML-PREVIEW-1 a row previews its email in a sandboxed frame, under its subject and sender',
  { tag: '@core' },
  async ({ asPerson }) => {
    const admin = await asPerson('admin')
    await openEmailsTab(admin)
    const sheet = await openRow(admin, 'New comment')
    await expect(sheet.getByTestId('email-preview-subject')).toHaveText(NEW_COMMENT_SUBJECT)

    const frame = sheet.getByTitle('Preview of New comment')
    await expect(frame).toHaveAttribute('sandbox', '')
    const body = admin.frameLocator('iframe[title="Preview of New comment"]').locator('body')
    await expect(body).toContainText('CSV export is in testing now')
    await expect(sheet.getByTestId('email-preview-from')).toBeVisible()

    // The email alone scrolls: the sheet's own buttons stay in view.
    await admin.setViewportSize({ width: 390, height: 600 })
    await expect(sheet.getByRole('button', { name: 'Send test to me' })).toBeInViewport()
  }
)

test(
  'EML-PREVIEW-2 Send test to me arrives only at the signed-in teammate, with the previewed subject, logged as a test',
  { tag: '@core' },
  async ({ browser, marker }) => {
    const mate = newTeammate(`Preview admin ${marker}`, ['settings.manage'])
    const { context, page } = await signedIn(browser, mate)
    try {
      await openEmailsTab(page)
      const sheet = await openRow(page, 'New comment')
      const subject = (await sheet.getByTestId('email-preview-subject').textContent()) ?? ''
      expect(subject).toBe(NEW_COMMENT_SUBJECT)

      await sheet.getByRole('button', { name: 'Send test to me' }).click()
      await expect(page.getByText(`Sent to ${mate.email}`)).toBeVisible()

      const mail = await waitForMail({ to: mate.email, subject })
      expect(mail.Subject).toBe(subject)
      expect(mail.To.map((t) => t.Address)).toEqual([mate.email])
      expect(mail.HTML).toContain('CSV export is in testing now')

      await expect
        .poll(async () =>
          (await emailLogFor(mate.email)).map((r) => [r.email_type, r.status, r.purpose])
        )
        .toEqual([['TemplateTest', 'sent', null]])
    } finally {
      await context.close()
    }
  }
)

test(
  'EML-PREVIEW-3 the eleventh test in an hour is refused',
  { tag: '@core' },
  async ({ browser, playwright, baseURL, marker }) => {
    const mate = newTeammate(`Preview limit ${marker}`, ['settings.manage'])
    const api = await playwright.request.newContext({
      baseURL,
      storageState: await mintSession(mate.userId),
    })
    const { context, page } = await signedIn(browser, mate)
    try {
      for (let i = 0; i < 10; i++) {
        const res = await callServerFn<{ ok: boolean }>(api, 'sendEmailTestFn', {
          purposeId: 'feedback.mention',
        })
        expect(res.data, `send ${i + 1}`).toMatchObject({ ok: true })
      }
      await expect.poll(async () => (await mailTo(mate.email)).length).toBe(10)

      await openEmailsTab(page)
      const sheet = await openRow(page, 'Mention')
      await sheet.getByRole('button', { name: 'Send test to me' }).click()
      await expect(page.getByText('You can send 10 tests an hour. Try again later.')).toBeVisible()
      // Give a stray eleventh message time to land before counting.
      await page.waitForTimeout(1500)
      expect(await mailTo(mate.email)).toHaveLength(10)
    } finally {
      await api.dispose()
      await context.close()
    }
  }
)

test(
  'EML-PREVIEW-4 a changelog manager can preview the changelog email and test it',
  { tag: '@nightly' },
  async ({ browser, marker }) => {
    const writer = newTeammate(`Preview changelog ${marker}`, ['changelog.manage'])
    const { context, page } = await signedIn(browser, writer)
    try {
      await openEmailsTab(page)
      const sheet = await openRow(page, 'New changelog entry')
      await expect(sheet.getByTestId('email-preview-subject')).toContainText(
        'CSV export and faster search'
      )
      await sheet.getByRole('button', { name: 'Send test to me' }).click()
      await expect(page.getByText(`Sent to ${writer.email}`)).toBeVisible()
      await waitForMail({ to: writer.email, subject: 'CSV export and faster search' })

      // A support email: previewed, but its sender is not theirs to read or test.
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      const support = await openRow(page, 'Closing message')
      await expect(support.getByTestId('email-preview-from')).toHaveCount(0)
      await expect(support.getByRole('button', { name: 'Send test to me' })).toHaveCount(0)
    } finally {
      await context.close()
    }
  }
)

test(
  'EML-PREVIEW-5 a row with several emails picks between them, the arrows step on, and an always-sent email previews too',
  { tag: '@nightly' },
  async ({ asPerson }) => {
    const admin = await asPerson('admin')
    await openEmailsTab(admin)
    const sheet = await openRow(admin, 'Incident or maintenance')
    const subject = sheet.getByTestId('email-preview-subject')
    await expect(subject).toContainText('Slow page loads in Europe')
    await sheet.getByRole('button', { name: 'Maintenance', exact: true }).click()
    await expect(subject).toContainText('Database upgrade')

    await sheet.getByRole('button', { name: 'Previous' }).click()
    await expect(sheet.getByRole('heading', { name: 'New changelog entry' })).toBeVisible()
    await expect(subject).toContainText('CSV export and faster search')
    await sheet.getByRole('button', { name: 'Next' }).click()
    await expect(sheet.getByRole('heading', { name: 'Incident or maintenance' })).toBeVisible()
    await admin.keyboard.press('Escape')
    await expect(sheet).toBeHidden()

    await admin.getByRole('button', { name: /^Always sent/ }).click()
    await openRow(admin, 'Password reset')
    await expect(subject).toContainText('Reset your')
  }
)
