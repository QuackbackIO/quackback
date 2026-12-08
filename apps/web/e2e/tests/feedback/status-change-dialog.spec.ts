/**
 * The Change status dialog in the team's feedback inbox, driven through the
 * real admin UI: the post modal's status picker and the roadmap. Each
 * journey reads what followers really got (Mailpit and their bells) and checks
 * it against the "Notify N followers" count the dialog showed.
 *
 * Every follower is a fresh customer on a board only the test uses, so every
 * email and bell found by their address or principal belongs to this test.
 * Absences are asserted only after every event about the post was handled.
 *
 * Journeys: EML-STATUS-UI-1 EML-STATUS-UI-2 EML-STATUS-UI-4 EML-STATUS-UI-5
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { bellsFor } from '../../support/bells'
import { emailLogFor } from '../../support/mailpit'
import { makeBoard, makePost, openPost } from '../../product/feedback-admin'
import { changeStatusDialog, popover, sidebarRow } from '../../product/feedback-admin-posts'
import { allEventsHandled, followedPost, waitForMails } from '../../product/feedback-admin-notify'

/** Subjects of the status email to a post's author and to everyone else who follows it. */
const AUTHOR_SUBJECT = 'Your feedback is now'
const FOLLOWER_SUBJECT = 'A post you follow is now'

/** Status emails logged to an address. */
async function statusEmailsTo(address: string) {
  return (await emailLogFor(address)).filter((r) => r.email_type === 'StatusChangeEmail')
}

/** Pick a status in the open post modal's sidebar; returns the dialog it opens. */
async function pickInSidebar(page: Page, current: string, next: string) {
  await sidebarRow(page, 'Status').getByRole('button', { name: current }).click()
  await popover(page).getByRole('button', { name: next, exact: true }).click()
  const dialog = changeStatusDialog(page)
  await expect(dialog).toBeVisible()
  return dialog
}

/** The number in the dialog's "Notify N followers" label. */
async function shownFollowerCount(page: Page): Promise<number> {
  const label = changeStatusDialog(page).locator('label', { hasText: /^Notify \d+ followers?$/ })
  await expect(label).toBeVisible()
  return Number(/Notify (\d+)/.exec(await label.innerText())?.[1])
}

test(
  'EML-STATUS-UI-1 a status change with a comment from the post modal sends each follower one email carrying it',
  { tag: '@core' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Dana ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    const page = await actor.newPage(browser)
    try {
      await openPost(page, fp.postId, fp.title)
      const dialog = await pickInSidebar(page, 'Open', 'Planned')

      await expect(dialog.getByRole('heading', { name: 'Change status' })).toBeVisible()
      await expect(dialog.getByText('Open', { exact: true })).toBeVisible()
      await expect(dialog.getByText('Planned', { exact: true })).toBeVisible()
      const box = dialog.getByRole('checkbox', { name: 'Notify 2 followers' })
      await expect(box).toBeChecked()
      const shown = await shownFollowerCount(page)

      const comment = `Planned for the spring release ${marker}.`
      await dialog.getByLabel('Comment (optional)').fill(comment)
      await dialog.getByRole('button', { name: 'Change status' }).click()
      await expect(dialog).toBeHidden()
      await expect(
        sidebarRow(page, 'Status').getByRole('button', { name: 'Planned' })
      ).toBeVisible()

      for (const { who, subject } of [
        { who: fp.author, subject: AUTHOR_SUBJECT },
        { who: fp.voter, subject: FOLLOWER_SUBJECT },
      ]) {
        const mails = await waitForMails(who.email, subject)
        expect(mails).toHaveLength(1)
        expect(mails[0].Text).toContain('→ Planned')
        expect(mails[0].Text).toContain(comment)
      }
      await allEventsHandled(fp.postId)

      // The count the dialog showed is the number of emails that went out.
      const delivered = [
        ...(await statusEmailsTo(fp.author.email)),
        ...(await statusEmailsTo(fp.voter.email)),
        ...(await statusEmailsTo(actor.email)),
      ]
      expect(delivered).toHaveLength(shown)
      for (const who of [fp.author, fp.voter]) {
        const bells = await bellsFor(who.principalId, fp.postId)
        expect(bells.map((b) => b.type)).toEqual(['post_status_changed'])
        expect(bells[0].body).toContain(comment)
      }
      // The comment is on the post, as the teammate's.
      await expect(
        page.getByRole('dialog', { name: 'Edit post' }).getByText(comment).first()
      ).toBeVisible()
    } finally {
      await page.context().close()
      await fp.close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-UI-2 unticking "Notify" changes the status quietly, the comment still posts, and the box is ticked again next time',
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Sam ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    const page = await actor.newPage(browser)
    try {
      await openPost(page, fp.postId, fp.title)

      // Unticked, then Escape: nothing changes and the post modal stays open.
      let dialog = await pickInSidebar(page, 'Open', 'Planned')
      await dialog.getByRole('checkbox', { name: 'Notify 2 followers' }).click()
      await expect(dialog.getByRole('checkbox', { name: 'Notify 2 followers' })).not.toBeChecked()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(page.getByRole('dialog', { name: 'Edit post' })).toBeVisible()
      await expect(sidebarRow(page, 'Status').getByRole('button', { name: 'Open' })).toBeVisible()

      // Opening again starts ticked.
      dialog = await pickInSidebar(page, 'Open', 'Planned')
      const box = dialog.getByRole('checkbox', { name: 'Notify 2 followers' })
      await expect(box).toBeChecked()

      const comment = `Moving this quietly ${marker}`
      const field = dialog.getByLabel('Comment (optional)')
      await field.fill(comment)
      // Enter in the comment adds a line; it does not change the status.
      await field.press('Enter')
      await expect(dialog).toBeVisible()
      await box.click()
      await dialog.getByRole('button', { name: 'Change status' }).click()
      await expect(dialog).toBeHidden()
      await expect(
        sidebarRow(page, 'Status').getByRole('button', { name: 'Planned' })
      ).toBeVisible()
      await expect(
        page.getByRole('dialog', { name: 'Edit post' }).getByText(comment).first()
      ).toBeVisible()

      await allEventsHandled(fp.postId)
      for (const who of [fp.author, fp.voter]) {
        expect(await statusEmailsTo(who.email)).toEqual([])
        expect(
          (await emailLogFor(who.email)).filter((r) => r.email_type === 'NewCommentEmail')
        ).toEqual([])
        expect(await bellsFor(who.principalId, fp.postId)).toEqual([])
      }
    } finally {
      await page.context().close()
      await fp.close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-UI-4 a post nobody follows shows "No followers to notify" and no checkbox',
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    const actor = await newTeammate({ roleKey: 'admin', name: `Solo ${marker}` })
    const api = await actor.api(playwright)
    const board = await makeBoard(api, marker)
    // The teammate's own post: they are its only follower and never told of their own change.
    const post = await makePost(api, { boardId: board.id, title: `${marker} nobody follows` })
    const page = await actor.newPage(browser)
    try {
      await openPost(page, post.id, post.title)
      const dialog = await pickInSidebar(page, 'Open', 'Planned')
      await expect(dialog.getByText('No followers to notify')).toBeVisible()
      await expect(dialog.getByRole('checkbox')).toHaveCount(0)
      await dialog.getByRole('button', { name: 'Change status' }).click()
      await expect(dialog).toBeHidden()
      await expect(
        sidebarRow(page, 'Status').getByRole('button', { name: 'Planned' })
      ).toBeVisible()
    } finally {
      await page.context().close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-UI-5 the roadmap post modal opens the same dialog; Escape leaves the post open',
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Road ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    const page = await actor.newPage(browser)
    try {
      await page.goto(`/admin/roadmap?post=${encodeURIComponent(fp.postId)}`)
      await expect(page.getByRole('dialog').getByText(fp.title).first()).toBeVisible({
        timeout: 15_000,
      })

      let dialog = await pickInSidebar(page, 'Open', 'Planned')
      await expect(dialog.getByRole('checkbox', { name: 'Notify 2 followers' })).toBeChecked()
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(page.getByRole('dialog').getByText(fp.title).first()).toBeVisible()

      dialog = await pickInSidebar(page, 'Open', 'Planned')
      const comment = `On the roadmap now ${marker}`
      await dialog.getByLabel('Comment (optional)').fill(comment)
      await dialog.getByRole('button', { name: 'Change status' }).click()
      await expect(dialog).toBeHidden()

      for (const { who, subject } of [
        { who: fp.author, subject: AUTHOR_SUBJECT },
        { who: fp.voter, subject: FOLLOWER_SUBJECT },
      ]) {
        const mails = await waitForMails(who.email, subject)
        expect(mails).toHaveLength(1)
        expect(mails[0].Text).toContain(comment)
      }
    } finally {
      await page.context().close()
      await fp.close()
      await api.dispose()
    }
  }
)
