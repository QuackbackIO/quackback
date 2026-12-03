/**
 * Settings > Email, Emails tab: every email the workspace sends with a switch
 * for each one it can turn off, and the Sender tab beside it.
 *
 * Journeys:
 * - EML-TAB-1 (@core, @isolated) an admin turns off New comment from the tab
 *   (confirmed), a customer's comment then sends no email though the bell
 *   arrives, and turning it back on restores the email.
 * - EML-TAB-2 (@core) a changelog manager sees the tab and can change only
 *   the changelog email; every other switch is disabled with its reason, and
 *   there is no Sender tab.
 * - EML-TAB-3 (@nightly) the Sender tab still works, and an old
 *   `#send-from` link opens it.
 * - EML-TAB-4 (@nightly) the search box filters the rows by name.
 * - EML-TAB-5 (@nightly, @isolated) a row opens in a sheet whose switch moves
 *   with the row's, a customer email asks first from the sheet too, and the
 *   group heading stays pinned while its rows scroll.
 * - EML-TAB-6 (@core) searching for a module (Changelog, Feedback, Tickets)
 *   shows that module's emails.
 *
 * A switch is workspace-wide, so the journeys that change one run in the
 * isolated job and put every switch back afterwards.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { newTeammate } from '../../support/api-client'
import { mintSession } from '../../support/teammates'
import { bellsFor, waitForBells } from '../../support/bells'
import { emailLogFor } from '../../support/mailpit'
import { waitForHydration } from '../../utils/helpers'
import { keyApi } from '../../product/api-rest'
import {
  allEventsHandled,
  fn,
  followedPost,
  mailsWith,
  waitForMails,
} from '../../product/feedback-admin-notify'
import { listSwitches, withEmailSwitchesRestored } from '../../product/email-switches'

test.describe.configure({ timeout: 90_000 })

/** Open the Emails tab and wait until its switches answer clicks. */
async function openEmailsTab(page: Page, path = '/admin/settings/email') {
  await page.goto(path)
  const search = page.getByRole('searchbox', { name: 'Search emails' })
  await waitForHydration(search)
  return search
}

const row = (page: Page, name: string) => page.getByRole('switch', { name, exact: true })

test(
  'EML-TAB-1 turning off New comment from the Emails tab asks first, stops the email while the bell arrives, and turning it on restores it',
  { tag: ['@core', '@isolated'] },
  async ({ playwright, baseURL, browser, marker, asPerson, newTeammate: newMate, people }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    const owner = await keyApi(playwright, baseURL, { creatorEmail: people.people.admin.email })
    const mate = await newMate({ roleKey: 'admin', name: `Team ${marker}` })
    const actor = await mate.api(playwright)
    const fp = await followedPost(actor, browser, marker)
    const subject = `New comment on "${fp.title}"`
    try {
      await withEmailSwitchesRestored(async () => {
        const admin = await asPerson('admin')
        await openEmailsTab(admin)
        const toggle = row(admin, 'New comment')
        await expect(toggle).toBeChecked()

        await toggle.click()
        const dialog = admin.getByRole('alertdialog')
        await expect(dialog.getByRole('heading', { name: 'Turn off New comment?' })).toBeVisible()
        await expect(dialog).toContainText(
          'Customers and your team both stop getting this email. New emails stop now; any already on their way may still arrive.'
        )
        await dialog.getByRole('button', { name: 'Turn off' }).click()
        await expect(dialog).toBeHidden()
        await expect(toggle).not.toBeChecked()
        await expect
          .poll(
            async () =>
              (await listSwitches(owner.api)).find((s) => s.id === 'feedback.new_comment')?.on
          )
          .toBe(false)

        await fn(fp.voter.api, 'createCommentFn', { postId: fp.postId, content: 'First reply' })
        await waitForBells(fp.author.principalId, fp.postId, (rows) =>
          rows.some((r) => r.type === 'comment_created' && r.body === 'First reply')
        )
        await allEventsHandled(fp.postId)
        expect(await mailsWith(fp.author.email, subject)).toEqual([])
        expect(
          (await emailLogFor(fp.author.email)).filter((r) => r.email_type === 'NewCommentEmail')
        ).toEqual([])

        // Turning it back on asks nothing.
        await admin.reload()
        await waitForHydration(admin.getByRole('searchbox', { name: 'Search emails' }))
        await expect(row(admin, 'New comment')).not.toBeChecked()
        await row(admin, 'New comment').click()
        await expect(admin.getByRole('alertdialog')).toHaveCount(0)
        await expect(row(admin, 'New comment')).toBeChecked()
        await expect
          .poll(
            async () =>
              (await listSwitches(owner.api)).find((s) => s.id === 'feedback.new_comment')?.on
          )
          .toBe(true)

        await fn(fp.voter.api, 'createCommentFn', { postId: fp.postId, content: 'Second reply' })
        const [mail] = await waitForMails(fp.author.email, subject)
        expect(mail.Text).toContain('Second reply')
        expect(mail.Text).not.toContain('First reply')
        expect(
          (await bellsFor(fp.author.principalId, fp.postId)).filter(
            (r) => r.type === 'comment_created'
          )
        ).toHaveLength(2)
      })
    } finally {
      await fp.close()
      await actor.dispose()
      await owner.api.dispose()
    }
  }
)

test(
  'EML-TAB-2 a changelog manager can change only the changelog email, sees why the others are locked, and has no Sender tab',
  { tag: '@core' },
  async ({ browser, marker }) => {
    const writer = newTeammate(`Changelog writer ${marker}`, ['changelog.manage'])
    const context = await browser.newContext({ storageState: await mintSession(writer.userId) })
    try {
      const page = await context.newPage()
      await openEmailsTab(page)
      await expect(page).toHaveURL(/\/admin\/settings\/email/)
      await expect(page.getByRole('heading', { level: 1, name: 'Email' })).toBeVisible()
      await expect(page.getByRole('tab', { name: 'Sender' })).toHaveCount(0)

      await expect(row(page, 'New changelog entry')).toBeEnabled()
      for (const [name, reason] of [
        ['New comment', 'Needs Boards access'],
        ['Moderation decision', 'Needs Moderation access'],
        ['Incident or maintenance', 'Needs Status page access'],
      ] as const) {
        const locked = row(page, name)
        await expect(locked, name).toBeDisabled()
        await expect(locked, name).toHaveAccessibleDescription(reason)
      }
      // The sign-in emails are listed, never switchable.
      await page.getByRole('button', { name: /Sign-in and security/ }).click()
      await expect(page.getByText('Password reset', { exact: true })).toBeVisible()
    } finally {
      await context.close()
    }
  }
)

test(
  'EML-TAB-3 the Sender tab keeps the sending settings, and an old #send-from link opens it',
  { tag: '@nightly' },
  async ({ asPerson }) => {
    const admin = await asPerson('admin')
    await openEmailsTab(admin)
    await admin.getByRole('tab', { name: 'Sender' }).click()
    await expect(admin).toHaveURL(/[?&]tab=sender/)
    await expect(admin.getByText('Sending addresses').first()).toBeVisible()
    await expect(admin.getByRole('searchbox', { name: 'Search emails' })).toHaveCount(0)

    // An old link to the Send from card, from before the tabs.
    await admin.goto('/admin/settings/email#send-from')
    await expect(admin).toHaveURL(/[?&]tab=sender#send-from$/)
    await expect(admin.getByRole('tab', { name: 'Sender' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await expect(admin.getByText('Sending addresses').first()).toBeVisible()
  }
)

test(
  'EML-TAB-4 the search box filters the emails by name',
  { tag: '@nightly' },
  async ({ asPerson }) => {
    const admin = await asPerson('admin')
    const search = await openEmailsTab(admin)
    await expect(row(admin, 'New comment')).toBeVisible()
    await search.fill('ticket re')
    await expect(row(admin, 'Ticket resolved')).toBeVisible()
    await expect(row(admin, 'Ticket received')).toBeVisible()
    await expect(row(admin, 'New comment')).toHaveCount(0)
    await expect(admin.getByRole('heading', { level: 2, name: 'Feedback & Roadmaps' })).toHaveCount(
      0
    )
    await search.fill('password')
    await expect(admin.getByText('Password reset', { exact: true })).toBeVisible()
    await search.fill('nothing like this')
    await expect(admin.getByText('No emails match "nothing like this"')).toBeVisible()
    await search.fill('')
    await expect(row(admin, 'New comment')).toBeVisible()
  }
)

test(
  "EML-TAB-6 searching for a module by name shows that module's emails",
  { tag: '@core' },
  async ({ asPerson }) => {
    const admin = await asPerson('admin')
    const search = await openEmailsTab(admin)
    const heading = (name: string) => admin.getByRole('heading', { level: 2, name })

    await search.fill('Changelog')
    await expect(row(admin, 'New changelog entry')).toBeVisible()
    await expect(row(admin, 'New comment')).toHaveCount(0)
    await expect(heading('Support')).toHaveCount(0)

    await search.fill('feedback')
    for (const name of ['Status update', 'New comment', 'Mention', 'Moderation decision'])
      await expect(row(admin, name)).toBeVisible()
    await expect(row(admin, 'New changelog entry')).toHaveCount(0)

    await search.fill('Tickets')
    await expect(row(admin, 'Ticket resolved')).toBeVisible()
    await expect(row(admin, 'Ticket reply')).toBeVisible()
    await expect(row(admin, 'SLA warning')).toHaveCount(0)
    await expect(heading('Feedback & Roadmaps')).toHaveCount(0)
  }
)

test(
  'EML-TAB-5 a row opens in a sheet whose switch moves with the row',
  { tag: ['@nightly', '@isolated'] },
  async ({ asPerson, playwright, baseURL, people }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    const owner = await keyApi(playwright, baseURL, { creatorEmail: people.people.admin.email })
    try {
      await withEmailSwitchesRestored(async () => {
        const admin = await asPerson('admin')
        await openEmailsTab(admin)
        await admin.getByRole('button', { name: 'Note mention', exact: true }).click()
        const sheet = admin.getByRole('dialog')
        await expect(sheet.getByRole('heading', { name: 'Note mention' })).toBeVisible()
        await expect(sheet.getByText('Only this email')).toBeVisible()
        await expect(sheet.getByText('Your team', { exact: true })).toBeVisible()
        const inSheet = sheet.getByRole('switch', { name: 'Note mention' })
        await expect(inSheet).toBeChecked()

        // A team-only email turns off with no dialog, in the sheet and the row.
        await inSheet.click()
        await expect(inSheet).not.toBeChecked()
        await expect(admin.getByRole('alertdialog')).toHaveCount(0)
        await expect
          .poll(
            async () =>
              (await listSwitches(owner.api)).find((s) => s.id === 'support.note_mention')?.on
          )
          .toBe(false)
        await admin.keyboard.press('Escape')
        await expect(sheet).toBeHidden()
        await expect(row(admin, 'Note mention')).not.toBeChecked()

        // A customer email asks first, from inside the sheet too; the sheet stays.
        await admin.getByRole('button', { name: 'Closing message', exact: true }).click()
        const closing = admin.getByRole('dialog').getByRole('switch', { name: 'Closing message' })
        await expect(closing).toBeChecked()
        await closing.click()
        const confirm = admin.getByRole('alertdialog')
        await expect(
          confirm.getByRole('heading', { name: 'Turn off Closing message?' })
        ).toBeVisible()
        await expect(confirm).toContainText('the rating links it carries stop too')
        await confirm.getByRole('button', { name: 'Turn off' }).click()
        await expect(confirm).toBeHidden()
        await expect(admin.getByRole('dialog')).toBeVisible()
        await expect(closing).not.toBeChecked()
        await expect
          .poll(
            async () =>
              (await listSwitches(owner.api)).find((s) => s.id === 'support.closing_message')?.on
          )
          .toBe(false)
        await admin.keyboard.press('Escape')
        await expect(admin.getByRole('dialog')).toBeHidden()
        await expect(row(admin, 'Closing message')).not.toBeChecked()

        // The group heading stays pinned while its rows scroll past.
        await admin.setViewportSize({ width: 1600, height: 500 })
        await row(admin, 'Assigned ticket').scrollIntoViewIfNeeded()
        await admin.mouse.wheel(0, 200)
        await expect(admin.getByRole('heading', { level: 2, name: 'Support' })).toBeInViewport()
        await expect(row(admin, 'New message')).not.toBeInViewport()

        // Sent from, with the way to the Sender tab.
        await admin.getByRole('button', { name: 'New changelog entry', exact: true }).click()
        const change = admin.getByRole('dialog').getByRole('link', { name: 'Change' })
        await expect(admin.getByRole('dialog')).toContainText('Sent from')
        await change.click()
        await expect(admin).toHaveURL(/[?&]tab=sender#send-from$/)
      })
    } finally {
      await owner.api.dispose()
    }
  }
)
