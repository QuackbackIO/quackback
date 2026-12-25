/**
 * The remaining ways a teammate changes a status follow the same rule as the
 * Change status dialog: followers are told once, with the teammate's words,
 * and the teammate can always choose quiet.
 *
 * - Roadmap drag: the move is instant and saved, followers are told 30
 *   seconds later; the toast offers Add comment, Don't notify and Undo.
 * - The comment form's status picker: one email carrying the comment, with a
 *   "Notify N followers" box.
 * - Portal team actions (post page sidebar, feed status dropdown): the same
 *   30-second hold, so Undo sends nothing.
 *
 * The hold is never waited out: runOutHold promotes this post's held notice
 * through the sweep runner. Every follower is a fresh customer on a board only
 * the test uses, so every email and bell found belongs to this test. Absences
 * are asserted only after the hold was run out and every event was handled.
 *
 * Journeys: EML-STATUS-DRAG-1 EML-STATUS-DRAG-2 EML-STATUS-DRAG-3
 * EML-STATUS-DRAG-4 EML-STATUS-DRAG-5 EML-STATUS-FORM-1 EML-STATUS-FORM-2 EML-STATUS-PORTAL-1
 * EML-STATUS-PORTAL-2 EML-STATUS-PORTAL-3
 */
import type { APIRequestContext, Browser, Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { bellsFor } from '../../support/bells'
import { emailLogFor } from '../../support/mailpit'
import type { SeededPeople } from '../../support/people'
import type { TestTeammate } from '../../support/teammates'
import { popover, changeStatusDialog } from '../../product/feedback-admin-posts'
import { statusIdBySlug } from '../../product/feedback-admin'
import {
  allEventsHandled,
  fn,
  followedPost,
  waitForMails,
  type FollowedPost,
} from '../../product/feedback-admin-notify'
import { writeComment } from '../../product/feedback-portal-notify'
import { toastWith, cardFor, clickUntil } from '../../product/feedback-portal'
import {
  adminCard,
  adminColumn,
  column,
  dragCard,
  retireRoadmaps,
  roadmapApi,
  type Status,
} from '../../product/roadmap'
import {
  expectHeld,
  heldNoticeDueAt,
  heldNotices,
  heldStatusToast,
  runOutHold,
  sweepHold,
} from '../../product/status-hold'

test.afterEach(async () => {
  await retireRoadmaps()
})

/** Subjects of the status email to a post's author and to everyone else who follows it. */
const AUTHOR_SUBJECT = 'Your feedback is now'
const FOLLOWER_SUBJECT = 'A post you follow is now'

function followersOf(fp: FollowedPost) {
  return [
    { who: fp.author, subject: AUTHOR_SUBJECT },
    { who: fp.voter, subject: FOLLOWER_SUBJECT },
  ] as const
}

async function logged(address: string, type: string) {
  return (await emailLogFor(address)).filter((r) => r.email_type === type)
}

/** Nobody following the post got a status or comment email, or a bell. */
async function expectNobodyTold(fp: FollowedPost) {
  await allEventsHandled(fp.postId)
  for (const { who } of followersOf(fp)) {
    expect(await logged(who.email, 'StatusChangeEmail')).toEqual([])
    expect(await logged(who.email, 'NewCommentEmail')).toEqual([])
    expect(await bellsFor(who.principalId, fp.postId)).toEqual([])
  }
}

/** Each follower got exactly one status email (and no comment email) for the move. */
async function expectOneStatusEmail(fp: FollowedPost, status: string, comment?: string) {
  for (const { who, subject } of followersOf(fp)) {
    const mails = await waitForMails(who.email, subject)
    expect(mails).toHaveLength(1)
    expect(mails[0].Subject).toContain(status)
    if (comment) expect(mails[0].Text).toContain(comment)
  }
  await allEventsHandled(fp.postId)
  for (const { who } of followersOf(fp)) {
    expect(await logged(who.email, 'StatusChangeEmail')).toHaveLength(1)
    expect(await logged(who.email, 'NewCommentEmail')).toEqual([])
    const bells = await bellsFor(who.principalId, fp.postId)
    expect(bells.map((b) => b.type)).toEqual(['post_status_changed'])
  }
}

interface Board {
  page: Page
  api: APIRequestContext
  fp: FollowedPost
  planned: Status
  building: Status
  close: () => Promise<void>
}

/**
 * A followed post on a team roadmap with two columns of the test's own
 * statuses, sitting in the first one (moved there quietly), and the admin
 * board open as a fresh teammate.
 */
async function roadmapWithFollowedPost(args: {
  playwright: Parameters<TestTeammate['api']>[0]
  browser: Browser
  people: SeededPeople
  marker: string
  actor: TestTeammate
}): Promise<Board> {
  const { playwright, browser, people, marker, actor } = args
  const rm = await roadmapApi(playwright, people)
  const planned = await rm.status(marker, { name: `${marker} planned` })
  const building = await rm.status(marker, { name: `${marker} building` })
  const roadmap = await rm.roadmap({
    name: `${marker} map`,
    visibility: 'team',
    columns: [column(planned, 0), column(building, 1)],
  })
  await rm.dispose()
  const api = await actor.api(playwright)
  const fp = await followedPost(api, browser, marker)
  await fn(api, 'changePostStatusFn', {
    id: fp.postId,
    statusId: planned.id,
    notifySubscribers: false,
  })
  const page = await actor.newPage(browser)
  await page.goto(`/admin/roadmap?roadmap=${roadmap.id}`)
  await expect(adminCard(adminColumn(page, planned.name), fp.title)).toBeVisible()
  return {
    page,
    api,
    fp,
    planned,
    building,
    close: async () => {
      await page.context().close()
      await fp.close()
      await api.dispose()
    },
  }
}

async function dragToBuilding(b: Board) {
  await dragCard(
    b.page,
    adminCard(adminColumn(b.page, b.planned.name), b.fp.title),
    adminColumn(b.page, b.building.name)
  )
  await expect(adminCard(adminColumn(b.page, b.building.name), b.fp.title)).toBeVisible()
}

test(
  'EML-STATUS-DRAG-1 a roadmap drag moves the card at once and tells each follower once, 30 seconds later',
  { tag: '@nightly' },
  async ({ playwright, browser, people, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Rhea ${marker}` })
    const b = await roadmapWithFollowedPost({ playwright, browser, people, marker, actor })
    try {
      await dragToBuilding(b)
      await expectHeld(b.page, b.fp.postId, b.building.name, 2)

      // Saved now, and webhooks heard of it, but no follower has been told yet.
      await allEventsHandled(b.fp.postId)
      for (const { who } of followersOf(b.fp)) {
        expect(await logged(who.email, 'StatusChangeEmail')).toEqual([])
      }

      expect(await runOutHold(b.api, b.fp.postId)).toBe(1)
      await expectOneStatusEmail(b.fp, b.building.name)
      expect(await logged(actor.email, 'StatusChangeEmail')).toEqual([])
    } finally {
      await b.close()
    }
  }
)

test(
  "EML-STATUS-DRAG-2 Don't notify on the drag's toast: the status stays moved and nobody is told",
  { tag: '@nightly' },
  async ({ playwright, browser, people, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Quinn ${marker}` })
    const b = await roadmapWithFollowedPost({ playwright, browser, people, marker, actor })
    try {
      await dragToBuilding(b)
      await expectHeld(b.page, b.fp.postId, b.building.name, 2)

      await heldStatusToast(b.page).getByRole('button', { name: "Don't notify" }).click()
      await expect(heldStatusToast(b.page)).toContainText("Followers won't be notified.")
      await expect.poll(async () => (await heldNotices(b.fp.postId)).length).toBe(0)

      expect(await runOutHold(b.api, b.fp.postId)).toBe(0)
      await expectNobodyTold(b.fp)
      await expect(adminCard(adminColumn(b.page, b.building.name), b.fp.title)).toBeVisible()
    } finally {
      await b.close()
    }
  }
)

test(
  "EML-STATUS-DRAG-3 Add comment on the drag's toast sends one email carrying the comment",
  { tag: '@nightly' },
  async ({ playwright, browser, people, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Ada ${marker}` })
    const b = await roadmapWithFollowedPost({ playwright, browser, people, marker, actor })
    try {
      await dragToBuilding(b)
      await expectHeld(b.page, b.fp.postId, b.building.name, 2)

      await heldStatusToast(b.page).getByRole('button', { name: 'Add comment' }).click()
      const dialog = changeStatusDialog(b.page)
      await expect(dialog).toBeVisible()
      await expect(dialog.getByText(b.building.name, { exact: true })).toBeVisible()
      await expect(dialog.getByRole('checkbox')).toBeChecked()
      // The hold's clock stops while the comment is written: 30 seconds pass
      // and nothing goes out.
      await expect
        .poll(async () => (await heldNoticeDueAt(b.fp.postId)) ?? 0)
        .toBeGreaterThan(Date.now() + 5 * 60_000)
      expect(await sweepHold(b.api, b.fp.postId)).toBe(0)
      const comment = `Building this now ${marker}.`
      await dialog.getByLabel('Comment (optional)').fill(comment)
      await dialog.getByRole('button', { name: 'Change status', exact: true }).click()
      await expect(dialog).toBeHidden()

      // The held notice was replaced, not kept as a second email.
      expect(await heldNotices(b.fp.postId)).toEqual([])
      await expectOneStatusEmail(b.fp, b.building.name, comment)
      expect(await runOutHold(b.api, b.fp.postId)).toBe(0)
      for (const { who } of followersOf(b.fp)) {
        expect(await logged(who.email, 'StatusChangeEmail')).toHaveLength(1)
        const [bell] = await bellsFor(who.principalId, b.fp.postId)
        expect(bell.body).toBe(`${actor.name}: ${comment}`)
      }
    } finally {
      await b.close()
    }
  }
)

test(
  "EML-STATUS-DRAG-4 Undo on the drag's toast puts the card back quietly: nobody is told anything",
  { tag: '@nightly' },
  async ({ playwright, browser, people, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Uma ${marker}` })
    const b = await roadmapWithFollowedPost({ playwright, browser, people, marker, actor })
    try {
      await dragToBuilding(b)
      await expectHeld(b.page, b.fp.postId, b.building.name, 2)

      await heldStatusToast(b.page).getByRole('button', { name: 'Undo' }).click()
      await expect(adminCard(adminColumn(b.page, b.planned.name), b.fp.title)).toBeVisible()
      await expect(adminCard(adminColumn(b.page, b.building.name), b.fp.title)).toHaveCount(0)
      await expect.poll(async () => (await heldNotices(b.fp.postId)).length).toBe(0)

      expect(await runOutHold(b.api, b.fp.postId)).toBe(0)
      await expectNobodyTold(b.fp)
    } finally {
      await b.close()
    }
  }
)

test(
  'EML-STATUS-DRAG-5 Add comment closed without a comment tells each follower once, without one',
  { tag: '@nightly' },
  async ({ playwright, browser, people, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Bea ${marker}` })
    const b = await roadmapWithFollowedPost({ playwright, browser, people, marker, actor })
    try {
      await dragToBuilding(b)
      await expectHeld(b.page, b.fp.postId, b.building.name, 2)

      await heldStatusToast(b.page).getByRole('button', { name: 'Add comment' }).click()
      const dialog = changeStatusDialog(b.page)
      await expect(dialog).toBeVisible()
      await expect
        .poll(async () => (await heldNoticeDueAt(b.fp.postId)) ?? 0)
        .toBeGreaterThan(Date.now() + 5 * 60_000)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(dialog).toBeHidden()

      // The notice goes out now, plain.
      await expectOneStatusEmail(b.fp, b.building.name)
      for (const { who } of followersOf(b.fp)) {
        const [bell] = await bellsFor(who.principalId, b.fp.postId)
        expect(bell.body).toBe(`"${b.fp.title}" moved from ${b.planned.name} to ${b.building.name}`)
      }
    } finally {
      await b.close()
    }
  }
)

/** Open a status picker (clicking until the page has hydrated) and pick `next`. */
async function pickStatus(page: Page, trigger: Locator, next: string) {
  const item = popover(page).getByRole('button', { name: next, exact: true })
  await clickUntil(trigger, async () => {
    await expect(item).toBeVisible({ timeout: 1_500 })
  })
  await item.click()
}

/** The comment form's status picker on the portal post page, as a teammate. */
async function pickStatusInCommentForm(page: Page, current: string, next: string) {
  const form = page
    .locator('form')
    .filter({ has: page.getByTestId('comment-form-editor') })
    .first()
  await pickStatus(page, form.getByRole('button', { name: current, exact: true }), next)
  return form
}

test(
  'EML-STATUS-FORM-1 a teammate comment that changes the status sends each follower one email carrying the comment',
  { tag: '@core' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Fern ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    const page = await actor.newPage(browser)
    try {
      await page.goto(`/b/${fp.board.slug}/posts/${fp.postId}`)
      const form = await pickStatusInCommentForm(page, 'Open', 'Planned')
      const notify = form.getByRole('checkbox', { name: 'Notify 2 followers' })
      await expect(notify).toBeChecked()

      const comment = `Planned for spring ${marker}`
      await writeComment(page, comment, { button: 'Comment & mark Planned' })

      await expectOneStatusEmail(fp, 'Planned', comment)
    } finally {
      await page.context().close()
      await fp.close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-FORM-2 with "Notify followers" unticked the comment posts and the status changes quietly',
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Gil ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    const page = await actor.newPage(browser)
    try {
      await page.goto(`/b/${fp.board.slug}/posts/${fp.postId}`)
      const form = await pickStatusInCommentForm(page, 'Open', 'Planned')
      const notify = form.getByRole('checkbox', { name: 'Notify 2 followers' })
      await notify.click()
      await expect(notify).not.toBeChecked()

      const comment = `Quiet planning ${marker}`
      await writeComment(page, comment, { button: 'Comment & mark Planned' })
      await expect(page.getByText(comment).first()).toBeVisible()
      const planned = await statusIdBySlug('planned')
      await expect.poll(() => statusOf(api, fp.postId)).toBe(planned)

      await expectNobodyTold(fp)
    } finally {
      await page.context().close()
      await fp.close()
      await api.dispose()
    }
  }
)

/** The post's status id, as the admin post detail loads it. */
async function statusOf(api: APIRequestContext, postId: string): Promise<string | null> {
  const post = await fn<{ statusId: string | null }>(
    api,
    'fetchPostWithDetails',
    { id: postId },
    { method: 'GET' }
  )
  return post.statusId
}

/** The post page sidebar's Status row. */
function sidebarStatus(page: Page) {
  return page.getByText('Status', { exact: true }).locator('xpath=..')
}

test(
  'EML-STATUS-PORTAL-1 a portal team status change undone from its toast sends nothing',
  { tag: '@core' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Hal ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    const page = await actor.newPage(browser)
    try {
      await page.goto(`/b/${fp.board.slug}/posts/${fp.postId}`)
      await pickStatus(page, sidebarStatus(page).getByRole('button', { name: 'Open' }), 'Planned')

      const toast = toastWith(page, 'Status updated')
      await expect(toast).toContainText(
        /2 followers will be notified in (?:[1-9]|[12]\d|30) seconds?\./
      )
      await expect.poll(async () => (await heldNotices(fp.postId)).length).toBe(1)
      await toast.getByRole('button', { name: 'Undo' }).click()
      await expect(sidebarStatus(page).getByRole('button', { name: 'Open' })).toBeVisible()
      await expect.poll(async () => (await heldNotices(fp.postId)).length).toBe(0)

      expect(await runOutHold(api, fp.postId)).toBe(0)
      await expectNobodyTold(fp)
    } finally {
      await page.context().close()
      await fp.close()
      await api.dispose()
    }
  }
)

test(
  "EML-STATUS-PORTAL-2 a portal team status change with Don't notify sends nothing",
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Ivy ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    const page = await actor.newPage(browser)
    try {
      await page.goto(`/b/${fp.board.slug}/posts/${fp.postId}`)
      await pickStatus(page, sidebarStatus(page).getByRole('button', { name: 'Open' }), 'Planned')

      const toast = toastWith(page, 'Status updated')
      await expect(toast).toBeVisible()
      await toast.getByRole('button', { name: "Don't notify" }).click()
      await expect(toastWith(page, "Followers won't be notified.")).toBeVisible()
      await expect.poll(async () => (await heldNotices(fp.postId)).length).toBe(0)

      expect(await runOutHold(api, fp.postId)).toBe(0)
      await expectNobodyTold(fp)
    } finally {
      await page.context().close()
      await fp.close()
      await api.dispose()
    }
  }
)

test(
  'EML-STATUS-PORTAL-3 the feed status dropdown holds the notice, then tells each follower once',
  { tag: '@nightly' },
  async ({ playwright, browser, marker, newTeammate }) => {
    test.setTimeout(120_000)
    const actor = await newTeammate({ roleKey: 'admin', name: `Jo ${marker}` })
    const api = await actor.api(playwright)
    const fp = await followedPost(api, browser, marker)
    const page = await actor.newPage(browser)
    try {
      await page.goto(`/?board=${fp.board.slug}`)
      const card = cardFor(page, fp.title)
      await pickStatus(page, card.getByRole('button', { name: 'Open' }), 'Planned')

      const toast = toastWith(page, 'Status updated to Planned')
      await expect(toast).toContainText(
        /2 followers will be notified in (?:[1-9]|[12]\d|30) seconds?\./
      )
      await expect.poll(async () => (await heldNotices(fp.postId)).length).toBe(1)
      await allEventsHandled(fp.postId)
      for (const { who } of followersOf(fp)) {
        expect(await logged(who.email, 'StatusChangeEmail')).toEqual([])
      }

      expect(await runOutHold(api, fp.postId)).toBe(1)
      await expectOneStatusEmail(fp, 'Planned')
    } finally {
      await page.context().close()
      await fp.close()
      await api.dispose()
    }
  }
)
