/**
 * The Change status dialog in the team's feedback inbox, driven through the
 * real admin UI: the post modal's status picker and the inbox bulk bar. Each
 * journey reads what followers really got (Mailpit and their bells) and checks
 * it against the "Notify N followers" count the dialog showed.
 *
 * Every follower is a fresh customer on a board only the test uses, so every
 * email and bell found by their address or principal belongs to this test.
 * Absences are asserted only after every event about the post was handled.
 *
 * Journeys: EML-STATUS-UI-1 EML-STATUS-UI-2 EML-STATUS-UI-3 EML-STATUS-UI-4
 * EML-STATUS-UI-5 EML-STATUS-UI-6 EML-STATUS-UI-7
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { bellsFor } from '../../support/bells'
import { emailLogFor } from '../../support/mailpit'
import {
  customerPost,
  makeBoard,
  makePost,
  openInbox,
  type MadePost,
  openPost,
  portalCustomer,
  statusIdBySlug,
  type PortalCustomer,
} from '../../product/feedback-admin'
import {
  changeStatusDialog,
  popover,
  postsWithStatus,
  selectRow,
  selectRows,
  sidebarRow,
} from '../../product/feedback-admin-posts'
import {
  allEventsHandled,
  fn,
  followedPost,
  waitForMails,
} from '../../product/feedback-admin-notify'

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

      const comment = `Moving this quietly, thanks @Sam ${marker}`
      const field = dialog.getByLabel('Comment (optional)')
      await field.fill(comment)
      // Enter in the comment adds a line; it does not change the status.
      await field.press('Enter')
      await expect(dialog).toBeVisible()
      const mentionHint = dialog.getByText('People you mention still get an email.')
      await expect(mentionHint).toBeHidden()
      await box.click()
      // Unticked with a mention in the comment: one quiet line says so.
      await expect(mentionHint).toBeVisible()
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
  'EML-STATUS-UI-3 a bulk change of 3 posts with a comment sends each follower one email per post they follow',
  { tag: '@core' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(150_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Bulk ${marker}` })
    const api = await actor.api(playwright)
    const board = await makeBoard(api, marker)
    // Ann submits two posts, Ben one; Cat votes on Ann's first and on Ben's.
    // Followers: post 1 Ann + Cat, post 2 Ann, post 3 Ben + Cat: 3 people, 5 emails.
    const ann = await portalCustomer(browser, `${marker}-ann`, { name: `Ann ${marker}` })
    const ben = await portalCustomer(browser, `${marker}-ben`, { name: `Ben ${marker}` })
    const cat = await portalCustomer(browser, `${marker}-cat`, { name: `Cat ${marker}` })
    const customers: PortalCustomer[] = [ann, ben, cat]
    const page = await actor.newPage(browser)
    try {
      const titles = [`${marker} bulk one`, `${marker} bulk two`, `${marker} bulk three`]
      const p1 = await customerPost(ann, { boardId: board.id, title: titles[0] })
      const p2 = await customerPost(ann, { boardId: board.id, title: titles[1] })
      const p3 = await customerPost(ben, { boardId: board.id, title: titles[2] })
      await fn(cat.api, 'toggleVoteFn', { postId: p1.id })
      await fn(cat.api, 'toggleVoteFn', { postId: p3.id })
      // Post 2 starts Planned (quietly), so the selection's statuses are mixed.
      await fn(api, 'changePostStatusFn', {
        id: p2.id,
        statusId: await statusIdBySlug('planned'),
        notifySubscribers: false,
      })
      for (const p of [p1, p2, p3]) await allEventsHandled(p.id)

      await openInbox(page, { board: [board.id] })
      for (const title of titles) await selectRow(page, title)
      const bar = page.getByRole('toolbar', { name: 'Bulk actions' })
      await expect(bar.getByText('3 selected')).toBeVisible()
      await bar.getByRole('button', { name: 'Status' }).click()
      await page.getByRole('menuitem', { name: 'Complete' }).click()

      const dialog = changeStatusDialog(page)
      await expect(dialog.getByRole('heading', { name: 'Change status of 3 posts' })).toBeVisible()
      await expect(dialog.getByText('Mixed statuses')).toBeVisible()
      await expect(dialog.getByText('Complete', { exact: true })).toBeVisible()
      await expect(dialog.getByText(/per post they follow/)).toBeVisible()
      // Each person counts once; they get one email per post they follow.
      const box = dialog.getByRole('checkbox', { name: 'Notify 3 followers' })
      await expect(box).toBeChecked()
      const shown = await shownFollowerCount(page)

      const comment = `Shipped in this week's release ${marker}`
      await dialog.getByLabel('Comment (optional)').fill(comment)
      await dialog.getByRole('button', { name: 'Change 3 posts' }).click()
      await expect(dialog).toBeHidden()
      await expect(bar).toBeHidden()

      const expected = [
        { who: ann, subject: AUTHOR_SUBJECT, count: 2 },
        { who: ben, subject: AUTHOR_SUBJECT, count: 1 },
        { who: cat, subject: FOLLOWER_SUBJECT, count: 2 },
      ]
      for (const { who, subject, count } of expected) {
        const mails = await waitForMails(who.email, subject, count)
        expect(mails).toHaveLength(count)
        for (const mail of mails) {
          expect(mail.Text).toContain('→ Complete')
          expect(mail.Text).toContain(comment)
        }
      }
      for (const p of [p1, p2, p3]) await allEventsHandled(p.id)

      let delivered = 0
      let reached = 0
      for (const { who, count } of expected) {
        const logged = await statusEmailsTo(who.email)
        expect(logged).toHaveLength(count)
        delivered += logged.length
        if (logged.length > 0) reached++
      }
      expect(await statusEmailsTo(actor.email)).toEqual([])
      // The number shown is the people emailed; the emails are one per followed post.
      expect(reached).toBe(shown)
      expect(delivered).toBe(5)

      // One bell per followed post.
      expect(await bellsFor(ann.principalId, p1.id)).toHaveLength(1)
      expect(await bellsFor(ann.principalId, p2.id)).toHaveLength(1)
      expect(await bellsFor(ben.principalId, p3.id)).toHaveLength(1)
      expect(await bellsFor(cat.principalId, p1.id)).toHaveLength(1)
      expect(await bellsFor(cat.principalId, p3.id)).toHaveLength(1)
      // The one comment is on each post.
      for (const p of [p1, p2, p3]) {
        const post = await fn<{ comments: Array<{ content: string }> }>(
          api,
          'fetchPostWithDetails',
          { id: p.id },
          { method: 'GET' }
        )
        expect(post.comments.map((c) => c.content)).toContain(comment)
      }
    } finally {
      await page.context().close()
      for (const c of customers) await c.close()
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

/**
 * How long a 50-post bulk change with a comment may take, from the click to
 * the dialog closing. The change is one request the server works through
 * post by post (one request per post before).
 */
const BULK_50_BUDGET_MS = 20_000

/** `count` posts on `board`, created in order, so the inbox lists the last one first. */
async function manyPosts(
  api: Parameters<typeof makePost>[0],
  boardId: string,
  marker: string,
  count: number
): Promise<MadePost[]> {
  const made: MadePost[] = []
  for (let i = 0; i < count; i += 10) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(10, count - i) }, (_, k) =>
        makePost(api, { boardId, title: `${marker} many ${String(i + k).padStart(2, '0')}` })
      )
    )
    made.push(...batch)
  }
  return made
}

test(
  'EML-STATUS-UI-6 a bulk change of 50 followed posts with a comment is one request, finishes in budget, and emails each follower once per post',
  { tag: '@core' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(300_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Fifty ${marker}` })
    const api = await actor.api(playwright)
    const board = await makeBoard(api, marker)
    // Two customers vote on every post, so each follows all 50.
    const ann = await portalCustomer(browser, `${marker}-ann`, { name: `Ann ${marker}` })
    const ben = await portalCustomer(browser, `${marker}-ben`, { name: `Ben ${marker}` })
    const page = await actor.newPage(browser)
    try {
      const posts = await manyPosts(api, board.id, marker, 50)
      for (let i = 0; i < posts.length; i += 10) {
        await Promise.all(
          posts
            .slice(i, i + 10)
            .flatMap((p) => [
              fn(ann.api, 'toggleVoteFn', { postId: p.id }),
              fn(ben.api, 'toggleVoteFn', { postId: p.id }),
            ])
        )
      }
      const complete = await statusIdBySlug('complete')

      await openInbox(page, { board: [board.id] })
      await selectRows(page, posts.map((p) => p.title).reverse())
      const bar = page.getByRole('toolbar', { name: 'Bulk actions' })
      await expect(bar.getByText('50 selected')).toBeVisible()
      await bar.getByRole('button', { name: 'Status' }).click()
      await page.getByRole('menuitem', { name: 'Complete' }).click()

      const dialog = changeStatusDialog(page)
      await expect(dialog.getByRole('checkbox', { name: 'Notify 2 followers' })).toBeChecked()
      const comment = `All fifty shipped ${marker}`
      await dialog.getByLabel('Comment (optional)').fill(comment)

      // Count the requests the change sends: the whole selection in one.
      const changeRequests: string[] = []
      page.on('request', (r) => {
        const body = r.method() === 'POST' ? (r.postData() ?? '') : ''
        if (r.url().includes('/_serverFn/') && body.includes(comment)) changeRequests.push(body)
      })
      const started = Date.now()
      await dialog.getByRole('button', { name: 'Change 50 posts' }).click()
      // While it runs the dialog says so and cannot be dismissed.
      await expect(dialog.getByRole('button', { name: 'Changing 50 posts…' })).toBeDisabled()
      await expect(dialog).toBeHidden({ timeout: BULK_50_BUDGET_MS * 3 })
      const took = Date.now() - started
      test.info().annotations.push({ type: 'bulk-50-ms', description: String(took) })
      expect(changeRequests).toHaveLength(1)
      expect(took).toBeLessThan(BULK_50_BUDGET_MS)
      await expect(bar).toBeHidden()

      const ids = posts.map((p) => p.id)
      expect((await postsWithStatus(ids, complete)).sort()).toEqual([...ids].sort())
      for (const id of ids) await allEventsHandled(id)
      // One status email per post each follows, carrying the comment.
      for (const who of [ann, ben]) {
        expect(await statusEmailsTo(who.email)).toHaveLength(50)
      }
      const mails = await waitForMails(ann.email, FOLLOWER_SUBJECT, 50)
      expect(mails).toHaveLength(50)
      expect(mails.every((m) => m.Text.includes(comment))).toBe(true)
      expect(await statusEmailsTo(actor.email)).toEqual([])
    } finally {
      await page.context().close()
      await ann.close()
      await ben.close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-UI-7 closing the tab while a bulk change runs still changes every post, each once',
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(180_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Closer ${marker}` })
    const api = await actor.api(playwright)
    const board = await makeBoard(api, marker)
    const posts = await manyPosts(api, board.id, marker, 30)
    const ids = posts.map((p) => p.id)
    const complete = await statusIdBySlug('complete')
    const page = await actor.newPage(browser)

    await openInbox(page, { board: [board.id] })
    await selectRows(page, posts.map((p) => p.title).reverse())
    const bar = page.getByRole('toolbar', { name: 'Bulk actions' })
    await bar.getByRole('button', { name: 'Status' }).click()
    await page.getByRole('menuitem', { name: 'Complete' }).click()
    const dialog = changeStatusDialog(page)
    const comment = `Closed the tab ${marker}`
    await dialog.getByLabel('Comment (optional)').fill(comment)

    // The tab closes as soon as the change leaves the browser.
    const sent = page.waitForRequest(
      (r) => r.url().includes('/_serverFn/') && (r.postData() ?? '').includes(comment)
    )
    await dialog.getByRole('button', { name: 'Change 30 posts' }).click()
    await sent
    await page.context().close()

    // Every post still changes, with the comment posted once on each.
    await expect
      .poll(async () => (await postsWithStatus(ids, complete)).length, { timeout: 60_000 })
      .toBe(ids.length)
    for (const id of ids) {
      const post = await fn<{ comments: Array<{ content: string }> }>(
        api,
        'fetchPostWithDetails',
        { id },
        { method: 'GET' }
      )
      expect(post.comments.filter((c) => c.content === comment)).toHaveLength(1)
    }
    await api.dispose()
  }
)
