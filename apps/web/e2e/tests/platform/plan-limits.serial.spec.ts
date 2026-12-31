/**
 * Plan limits, end to end: a workspace over its plan's limits, through the 7
 * days to fix, the deadline, an upgrade, and an install without plan billing.
 *
 * Journeys: INT-PL-01, INT-PL-02, INT-PL-04, INT-PL-06, INT-PL-07, INT-PL-10,
 * INT-PL-11, INT-PL-12, INT-PL-13, INT-PL-16, INT-PL-20, INT-PL-21, FBA-T-03.
 *
 * The billing projection and the clock are set from the database by
 * e2e/scripts/plan-limits-state.ts (the projection written the way the
 * projection write stores it; "the deadline passes" moves the stored deadline
 * into the past). Detection, the banner, the page, the choosers and every
 * guard are the running app's own. Over the limits means one throwaway board
 * and one throwaway teammate past caps taken from the live counts, plus
 * portal custom CSS (a Business feature).
 *
 * `@isolated` and serial: while it runs plan billing is on for the whole
 * workspace, so it runs in the isolated job (one worker, own database), in
 * order, and restores everything in afterAll.
 */
import { fromUuid } from '@quackback/ids'
import type { Browser, BrowserContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { callServerFn, personApi } from '../../support/server-fns'
import { createTeammate, type TestTeammate } from '../../support/teammates'
import { pollFor, supportDb } from '../../support/db'
import { withSettings } from '../../support/isolated-settings'
import { linksIn, mailTo, waitForMail } from '../../support/mailpit'
import { invitationFor, inviteByEmail, mustCall } from '../../product/people-team'
import { waitForHydration } from '../../utils/helpers'
import {
  apiCreatePost,
  banner,
  deadlineText,
  openAdmin,
  planLimits,
  portalServesCss,
  type Baseline,
  type ThrowawayBoard,
} from '../../utils/plan-limits'

const LIMITS_PATH = '/admin/settings/billing/limits'
const READ_ONLY_NOTE = "This board isn't taking new feedback right now."
const PAUSED_HEADING = 'Your admin access is paused'

test.describe.configure({ mode: 'serial', timeout: 90_000 })
test.skip(!ISOLATED, ISOLATED_SKIP)

let teammate: TestTeammate
let caps: Baseline
let kept: ThrowawayBoard
let closed: ThrowawayBoard
let deadline: string
let postsBefore: number
let apiKey: string

/** A signed-out portal visitor. */
function visitor(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ storageState: { cookies: [], origins: [] } })
}

/** The throwaway teammate, signed in with a dashboard session. */
function asTeammate(browser: Browser): Promise<BrowserContext> {
  return browser.newContext({ storageState: teammate.storageState })
}

test.beforeAll(async () => {
  teammate = await createTeammate({ marker: 'e2e-plan-limits', roleKey: 'support_lead' })
  const baseline = planLimits.begin(teammate.email)
  // Free allows one more board than the workspace has and every current seat.
  caps = { boards: baseline.boards + 1, seats: baseline.seats }
  apiKey = planLimits.apiKey()
})

test.afterAll(() => {
  if (ISOLATED) planLimits.end()
})

async function releaseInvites(jobId: string) {
  const sql = supportDb()
  await sql`INSERT INTO job_queue (job_id, queue, payload, run_at, max_attempts)
    VALUES (${jobId}, 'portal-invite-release', ${sql.json({})}, now(), 1)`
  const done = await pollFor(
    'portal invite release',
    async () => {
      const [job] = await sql`SELECT status, last_error FROM job_queue WHERE job_id = ${jobId}`
      return job && !['pending', 'running'].includes(job.status) ? job : null
    },
    { timeoutMs: 20_000 }
  )
  expect(done.status, String(done.last_error)).toBe('succeeded')
}

test(
  'INT-PL-20 a held portal invitation goes out once when the daily limit allows',
  { tag: ['@core', '@isolated'] },
  async ({ asPerson, customerEmail, marker }) => {
    const page = await asPerson('admin')
    const sql = supportDb()
    const first = `${marker}-first@customers.example`
    const message = `Join the discussion ${marker}`
    const row = page.getByRole('listitem').filter({ hasText: customerEmail })
    const invites = () => sql`SELECT id, email, status, last_sent_at, magic_link_tokens
      FROM invitation WHERE kind = 'portal' AND email IN (${first}, ${customerEmail})
      ORDER BY email = ${first} DESC`
    const [{ used }] = await sql`SELECT count(*)::int AS used FROM portal_invite_sends
      WHERE sent_at > now() - interval '24 hours'`
    try {
      await withSettings({ tier_limits: { portalInvitesPerDay: used + 1 } }, async () => {
        await page.goto('/admin/users?invites=pending')
        const invite = page.getByRole('button', { name: 'Invite users' })
        await waitForHydration(invite)
        await invite.click()
        await page.getByLabel('Email addresses to invite').fill(`${first}, ${customerEmail}`)
        await page.getByLabel('Optional personal message').fill(message)
        await page.getByRole('button', { name: 'Send invites' }).click()
        await expect(row.getByText('Held', { exact: true })).toBeVisible()
        await expect(row).toContainText("Over today's invitation limit.")
        await expect(row.getByRole('button', { name: 'Resend' })).toHaveCount(0)
        await releaseInvites(marker + '-full')
        expect(await invites()).toMatchObject([
          { email: first, status: 'pending', last_sent_at: expect.any(Date) },
          { email: customerEmail, status: 'held', last_sent_at: null, magic_link_tokens: [] },
        ])
        expect(await mailTo(first)).toHaveLength(1)
        expect(await mailTo(customerEmail)).toEqual([])
      })
      await releaseInvites(marker + '-available')
      await releaseInvites(marker + '-again')
      const sent = await invites()
      expect(sent).toMatchObject([
        { email: first, status: 'pending' },
        { email: customerEmail, status: 'pending', last_sent_at: expect.any(Date) },
      ])
      expect(sent[1].magic_link_tokens).toHaveLength(1)
      const mail = await waitForMail({ to: customerEmail })
      expect(mail.Text).toContain(message)
      const link = linksIn(mail).find((l) => l.includes('/verify-magic-link?token='))
      expect(new URL(link!).searchParams.get('callbackURL')).toBe(
        new URL(`/portal-invite/${fromUuid('invite', sent[1].id)}`, page.url()).href
      )
      expect(await mailTo(first)).toHaveLength(1)
      expect(await mailTo(customerEmail)).toHaveLength(1)
      await page.reload()
      await expect(row.getByText('Pending', { exact: true })).toBeVisible()
    } finally {
      for (const invite of await invites()) {
        await mustCall(page.request, 'cancelPortalInviteFn', {
          inviteId: fromUuid('invite', invite.id),
        })
        await sql`DELETE FROM portal_invite_sends WHERE invitation_id = ${invite.id}`
      }
    }
  }
)

test(
  'INT-PL-21 the team invitation over the daily limit is refused without reserving a seat',
  { tag: ['@core', '@isolated'] },
  async ({ asPerson, marker }) => {
    const sql = supportDb()
    const page = await asPerson('admin')
    const first = `${marker}-one@invitees.example`
    const next = `${marker}-two@invitees.example`
    const [{ sent }] = await sql`SELECT count(*)::int AS sent FROM team_invite_sends
      WHERE sent_at > now() - interval '24 hours'`
    try {
      await withSettings({ tier_limits: { teamInvitesPerDay: sent + 1 } }, async () => {
        await inviteByEmail(page.request, first)
        await waitForMail({ to: first, subject: 'invited you to' })
        await page.goto('/admin/settings/members')
        const add = page.getByRole('button', { name: 'Add people' })
        await waitForHydration(add)
        await add.click()
        const dialog = page.getByRole('dialog')
        await dialog.getByRole('combobox').first().fill(next)
        await page.getByText(`Invite ${next}`).click()
        await dialog.getByRole('button', { name: 'Invite 1 person' }).click()
        await expect(
          page.getByText("Today's invitation limit is reached. Try again later.")
        ).toBeVisible()
        expect(await invitationFor(next)).toBeNull()
        expect(await mailTo(next)).toEqual([])
        expect(await mailTo(first)).toHaveLength(1)
      })
    } finally {
      for (const email of [first, next]) {
        const invite = await invitationFor(email)
        if (invite) {
          await mustCall(page.request, 'cancelInvitationFn', { invitationId: invite.typeId })
          await sql`DELETE FROM team_invite_sends WHERE invitation_id = ${invite.id}`
        }
      }
    }
  }
)

test(
  'FBA-T-03 at the plan board cap New board is disabled and the server refuses a create',
  { tag: ['@nightly', '@isolated'] },
  async ({ playwright, asPerson, marker }) => {
    // begin measured the live count. No board has been added since.
    const count = caps.boards - 1
    planLimits.lapse({ ...caps, boards: count })
    const admin = await asPerson('admin')
    const api = await personApi(playwright, 'admin')
    try {
      await admin.goto('/admin/settings/boards')
      const action = admin.getByRole('button', { name: 'New board' })
      await waitForHydration(action)
      await expect(action).toBeDisabled()
      await expect(action).toHaveAttribute('title', new RegExp('\\b' + count + ' boards?\\b'))
      const refused = await callServerFn(api, 'createBoardFn', {
        name: 'Over limit ' + marker,
        preset: 'public',
      })
      expect(refused.ok).toBe(false)
      expect(refused.code).toBe('TIER_LIMIT_EXCEEDED')
      planLimits.upgrade()
      await admin.reload()
      await waitForHydration(action)
      await expect(action).toBeEnabled()
    } finally {
      await api.dispose()
    }
  }
)

test(
  'INT-PL-02 INT-PL-04 INT-PL-07 a lapsed trial over its limits: banner, page, chooser, fixes',
  { tag: ['@core', '@isolated'] },
  async ({ asPerson, playwright }) => {
    const page = await asPerson('admin')
    planLimits.lapse(caps)
    const spare = planLimits.board('E2E Plan limits spare')
    kept = planLimits.board('E2E Plan limits kept')
    planLimits.role(teammate.email, 'member')
    planLimits.css(true)

    // The first admin page load detects the drop and starts 7 days from now.
    await openAdmin(page)
    const grace = banner(page)
    await expect(grace).toHaveAttribute('data-plan-limits-banner', 'grace')
    const stored = planLimits.state().state
    expect(stored).not.toBeNull()
    expect(Date.parse(stored!.graceEndsAt) - Date.now()).toBeGreaterThan(6.9 * 86_400_000)
    deadline = deadlineText(stored!.graceEndsAt)
    await expect(grace).toContainText("Your workspace is over the Free plan's limits.")
    // The shared admin does not manage billing, so the banner points at who does.
    await expect(grace).toContainText(
      `Fix 2 issues by ${deadline}. Ask someone who manages billing to upgrade.`
    )

    // Through the 7 days the custom CSS keeps working.
    expect(await portalServesCss(page.request)).toBe(true)

    await grace.getByRole('link', { name: 'Review issues' }).click()
    await expect(page).toHaveURL(new RegExp(`${LIMITS_PATH}$`))
    const deadlineCard = page.locator('[data-plan-limits-deadline="grace"]')
    await expect(deadlineCard.getByRole('heading', { level: 2 })).toContainText('Fix by')
    await expect(deadlineCard).toContainText('0 of 2 fixed')
    const boardsRow = page.locator('[data-plan-limit-row="maxBoards"]')
    await expect(boardsRow).toHaveAttribute('data-status', 'over')
    await expect(boardsRow).toContainText(`${caps.boards + 1} of ${caps.boards}`)
    const seatsRow = page.locator('[data-plan-limit-row="maxTeamSeats"]')
    await expect(seatsRow).toContainText(`${caps.seats + 1} of ${caps.seats}`)
    await expect(page.getByRole('heading', { name: `Pauses after ${deadline}` })).toBeVisible()
    await expect(page.locator('[data-plan-limit-feature="customCss"]')).toContainText('Custom CSS')
    await expect(page.locator('[data-plan-limits-keep="business"]')).toBeVisible()

    // The chooser refuses a board it does not know, and a Contributor.
    const admin = await personApi(playwright, 'admin')
    const unknown = await callServerFn<{ ok: boolean; reason?: string }>(admin, 'setKeptBoardFn', {
      boardId: 'board_01kaaaaaaaaaaaaaaaaaaaaaaa',
    })
    expect(unknown.data).toEqual({ ok: false, reason: 'unknown' })
    await admin.dispose()
    const contributor = await personApi(playwright, 'contributor')
    const refused = await callServerFn(contributor, 'setKeptBoardFn', { boardId: kept.id })
    expect(refused.ok).toBe(false)
    expect(refused.error).toMatch(/billing\.manage|settings\.manage|permission/i)
    await contributor.dispose()
    expect(planLimits.state().state?.keptBoardId).toBeUndefined()

    // By default the spare board (older, as empty) would stay open; keep the other one.
    const choose = boardsRow.getByRole('button', { name: 'Choose which board stays open' })
    await waitForHydration(choose)
    await choose.click()
    const dialog = page.getByRole('dialog', { name: 'Choose which board stays open' })
    await dialog.getByRole('radio', { name: kept.name }).click()
    await dialog.getByRole('button', { name: `Keep ${kept.name} open` }).click()
    await expect(dialog).toBeHidden({ timeout: 10_000 })
    expect(planLimits.state().state?.keptBoardId).toBe(kept.id)

    // Fix the boards in the app: delete the spare board.
    await page.goto(`/admin/settings/boards/${spare.slug}`)
    const remove = page.getByRole('button', { name: 'Delete board', exact: true })
    await waitForHydration(remove)
    await remove.click()
    const confirm = page.getByRole('alertdialog')
    await confirm.getByPlaceholder(spare.name).fill(spare.name)
    await confirm.getByRole('button', { name: 'Delete board', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/settings\/boards\/?(\?|$)/, { timeout: 10_000 })

    await page.goto(LIMITS_PATH)
    await expect(page.locator('[data-plan-limit-row="maxBoards"]')).toHaveAttribute(
      'data-status',
      'fixed'
    )
    await expect(page.locator('[data-plan-limits-deadline="grace"]')).toContainText('1 of 2 fixed')

    // Fix the rest: the teammate leaves the team, the custom CSS goes, and the
    // AI assistant stops replying.
    planLimits.role(teammate.email, 'user')
    planLimits.css(false)
    planLimits.assistantOff()
    await page.goto(LIMITS_PATH)
    await expect(page.getByText('Your workspace fits the Free plan.')).toBeVisible()
    await openAdmin(page)
    await expect(banner(page)).toHaveCount(0)
  }
)

test(
  'INT-PL-06 INT-PL-10 INT-PL-11 INT-PL-12 INT-PL-16 after the deadline: read-only board, paused teammate, paused feature',
  { tag: ['@core', '@isolated'] },
  async ({ asPerson, browser }) => {
    const page = await asPerson('admin')
    // Over the same limits again: the 7 days already started are the ones that count.
    closed = planLimits.board('E2E Plan limits closed', true)
    planLimits.role(teammate.email, 'member')
    planLimits.css(true)
    await openAdmin(page)
    await expect(banner(page)).toHaveAttribute('data-plan-limits-banner', 'grace')
    await expect(banner(page)).toContainText(`by ${deadline}.`)
    const firstSince = planLimits.state().state as unknown as { since: string }

    // New limits start new 7 days, and the board chosen to stay open carries over.
    planLimits.lapse({ boards: planLimits.busyBoards() + 1, seats: caps.seats })
    await openAdmin(page)
    await expect(banner(page)).toHaveAttribute('data-plan-limits-banner', 'grace')
    const second = planLimits.state().state as unknown as { since: string; keptBoardId: string }
    expect(second.keptBoardId).toBe(kept.id)
    expect(second.since).not.toBe(firstSince.since)

    planLimits.overdue(teammate.email)
    postsBefore = planLimits.state().posts
    await openAdmin(page)
    await expect(banner(page)).toHaveAttribute('data-plan-limits-banner', 'enforced')
    await expect(banner(page)).toContainText("Your workspace is over the Free plan's limits.")

    // The board chosen to stay open takes feedback; the other is read-only.
    const refused = await apiCreatePost(page.request, apiKey, closed.id)
    expect(refused.status).toBe(403)
    expect(refused.body).toContain(READ_ONLY_NOTE)
    expect((await apiCreatePost(page.request, apiKey, kept.id)).status).toBe(201)

    const portal = await visitor(browser)
    const visit = await portal.newPage()
    await visit.goto(`/?board=${closed.slug}`)
    await expect(visit.getByText(READ_ONLY_NOTE)).toBeVisible({ timeout: 15_000 })
    const vote = visit.getByTestId('vote-button').first()
    await expect(vote).toHaveAttribute('aria-disabled', 'true')
    await expect(vote).toHaveAccessibleName(/voting closed/)
    await visit.goto(`/?board=${kept.slug}`)
    await expect(visit.getByTestId('vote-button').first()).toBeVisible({ timeout: 15_000 })
    await expect(visit.getByTestId('vote-button').first()).not.toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await expect(visit.getByText(READ_ONLY_NOTE)).toHaveCount(0)
    await portal.close()

    // Paused features stop: the portal drops the custom CSS, settings say so.
    expect(await portalServesCss(page.request)).toBe(false)
    await page.goto('/admin/settings/portal?tab=design')
    await expect(page.getByText('Custom CSS is paused on the Free plan.')).toBeVisible({
      timeout: 15_000,
    })

    // The teammate past the seats keeps the portal but loses the admin.
    const member = await asTeammate(browser)
    const memberPage = await member.newPage()
    await memberPage.goto('/admin')
    await expect(memberPage.getByRole('heading', { name: PAUSED_HEADING })).toBeVisible({
      timeout: 15_000,
    })
    await member.close()
  }
)

test(
  'INT-PL-13 an upgrade brings everything back, posts intact',
  { tag: ['@core', '@isolated'] },
  async ({ asPerson, browser, playwright }) => {
    const page = await asPerson('admin')
    planLimits.upgrade()
    await openAdmin(page)
    await expect(banner(page)).toHaveCount(0)
    await page.goto(LIMITS_PATH)
    await expect(page.getByText('Your workspace fits the Business plan.')).toBeVisible()
    // The state is cleared, so a later drop starts 7 days of its own.
    expect(planLimits.state().state).toBeNull()

    // Nothing is over, so the chooser has nothing to choose.
    const admin = await personApi(playwright, 'admin')
    const notOver = await callServerFn(admin, 'setKeptBoardFn', { boardId: kept.id })
    expect(notOver.data).toEqual({ ok: false, reason: 'not_over' })
    await admin.dispose()

    const after = planLimits.state()
    // One post more than before the upgrade: the one the kept board took.
    expect(after.posts).toBe(postsBefore + 1)
    expect(after.boards[closed.slug]).toBe(1)

    const portal = await visitor(browser)
    const visit = await portal.newPage()
    await visit.goto(`/?board=${closed.slug}`)
    await expect(visit.getByText(`${closed.name} post`)).toBeVisible({ timeout: 15_000 })
    await expect(visit.getByText(READ_ONLY_NOTE)).toHaveCount(0)
    await expect(visit.getByTestId('vote-button').first()).not.toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await portal.close()
    expect((await apiCreatePost(page.request, apiKey, closed.id)).status).toBe(201)
    expect(await portalServesCss(page.request)).toBe(true)

    const member = await asTeammate(browser)
    const memberPage = await member.newPage()
    await memberPage.goto('/admin')
    await expect(memberPage.getByRole('navigation').first()).toBeVisible({ timeout: 15_000 })
    await expect(memberPage.getByRole('heading', { name: PAUSED_HEADING })).toHaveCount(0)
    await member.close()
  }
)

test(
  'INT-PL-01 without plan billing, tier limits cap creation only',
  { tag: ['@core', '@isolated'] },
  async ({ asPerson, browser }) => {
    const page = await asPerson('admin')
    // The same data and an overdue state, with only plan billing turned off.
    planLimits.lapse(caps)
    await openAdmin(page)
    await expect(banner(page)).toHaveAttribute('data-plan-limits-banner', 'grace')
    // Disable billing first. An admin read after the deadline would otherwise
    // freeze the seat order before this test starts checking the stored state.
    planLimits.noPlanBilling(caps)
    const overdue = planLimits.overdue(teammate.email)

    // The tier cap is in force: a new board is refused.
    await expect(async () => {
      const response = await page.request.post('/api/v1/boards', {
        headers: { Authorization: `Bearer ${apiKey}` },
        data: { name: `E2E Plan limits refused ${Date.now()}` },
      })
      expect(response.status()).toBeGreaterThanOrEqual(400)
    }).toPass({ timeout: 15_000 })

    await openAdmin(page)
    await expect(page.getByRole('navigation').first()).toBeVisible()
    await expect(banner(page)).toHaveCount(0)

    const portal = await visitor(browser)
    const visit = await portal.newPage()
    await visit.goto(`/?board=${closed.slug}`)
    await expect(visit.getByText(`${closed.name} post`)).toBeVisible({ timeout: 15_000 })
    await expect(visit.getByText(READ_ONLY_NOTE)).toHaveCount(0)
    await expect(visit.getByTestId('vote-button').first()).not.toHaveAttribute(
      'aria-disabled',
      'true'
    )
    await portal.close()
    expect((await apiCreatePost(page.request, apiKey, closed.id)).status).toBe(201)
    expect(await portalServesCss(page.request)).toBe(true)

    const member = await asTeammate(browser)
    const memberPage = await member.newPage()
    await memberPage.goto('/admin')
    await expect(memberPage.getByRole('navigation').first()).toBeVisible({ timeout: 15_000 })
    await expect(memberPage.getByRole('heading', { name: PAUSED_HEADING })).toHaveCount(0)
    await member.close()

    // Every read above left the stored state as it was: no new grace, nothing cleared.
    expect(planLimits.state().state).toEqual(overdue)
  }
)
