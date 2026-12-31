/**
 * "Try it" in the launch plan: the owner tries a module the way a customer
 * meets it, through their own test customer, and the step finishes on the
 * part that matters, never on the click alone. A test idea is done once it
 * has a status (how customers hear back); the status page's test email
 * reaches the owner's own inbox; the help center link is copied. Trying never
 * counts as the module's first customer.
 *
 * Journeys: INT-ON-25, INT-ON-26, INT-ON-27. Messenger and the AI agent are
 * tried in the support suite (tests/support/launch-try-it.spec.ts), where
 * Support is on and an AI stand-in answers.
 *
 * `@isolated`: each test rewrites the setup state with `withSetupState`
 * (always put back) and removes the test data it made.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { supportDb } from '../../support/db'
import { SUPPORT_PEOPLE } from '../../support/people'
import { mailTo, getMail } from '../../support/mailpit'
import { pollFor } from '../../support/db'
import { withSetupState } from '../../product/platform'
import { waitForHydration } from '../../utils/helpers'

test.beforeEach(() => {
  test.skip(!ISOLATED, ISOLATED_SKIP)
})

/** Screens for a person to look over: TRY_IT_SHOTS=<dir> saves each one there. */
async function shot(page: Page, name: string) {
  const dir = process.env.TRY_IT_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: false })
}

/** A plan with these goals, nothing tried and no first customer yet. */
function freshPlan(goals: string[]) {
  return (state: Record<string, unknown>) => ({
    ...state,
    goals,
    useCase: goals[0],
    feedbackPrivate: false,
    taskResolutions: {},
    activationMilestones: {},
  })
}

/** Soft-delete everything the admin's test customer posted, so the next run starts clean. */
async function removeTestIdeas() {
  const sql = supportDb()
  await sql`
    UPDATE posts SET deleted_at = now()
    WHERE deleted_at IS NULL AND principal_id IN (
      SELECT p.id FROM principal p
      JOIN principal o ON o.id = p.test_owner_principal_id
      JOIN "user" u ON u.id = o.user_id
      WHERE u.email = ${SUPPORT_PEOPLE.admin.email})`
}

/**
 * Run `body` with the module's real customers out of sight, so the module
 * still waits on its first one, and put exactly those rows back afterwards.
 * The suite's workspace has ideas, votes and helpful votes from customers;
 * isolated tests run one at a time, so nothing else sees them gone.
 */
async function withoutCustomers<T>(module: 'feedback' | 'helpCenter', body: () => Promise<T>) {
  const sql = supportDb()
  const hidden =
    module === 'feedback'
      ? await sql<{ id: string }[]>`
          UPDATE posts SET deleted_at = now() WHERE deleted_at IS NULL RETURNING id`
      : await sql<{ id: string }[]>`
          UPDATE kb_article_feedback SET helpful = false WHERE helpful RETURNING id`
  const ids = hidden.map((row) => row.id)
  try {
    return await body()
  } finally {
    if (module === 'feedback') {
      await sql`UPDATE posts SET deleted_at = NULL WHERE id = ANY(${ids}::uuid[])`
    } else {
      await sql`UPDATE kb_article_feedback SET helpful = true WHERE id = ANY(${ids}::uuid[])`
    }
  }
}

const card = (page: Page) => page.getByTestId('launch-plan-card')
/** Open a step's row; the plan opens its next step on its own, and a click would close it. */
async function openRow(step: import('@playwright/test').Locator) {
  const header = step.locator('[data-slot="launch-step-header"]')
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click()
  await expect(header).toHaveAttribute('aria-expanded', 'true')
}
const tab = (page: Page, name: string) => card(page).getByRole('tab', { name: new RegExp(name) })
const row = (page: Page, step: string) => card(page).locator(`li[data-step="${step}"]`)

async function openHome(page: Page) {
  await page.goto('/admin')
  await expect(card(page)).toBeVisible()
  await waitForHydration(card(page).getByRole('tab').first())
}

test(
  'INT-ON-25 a test idea is posted as the test customer and finished by giving it a status',
  { tag: ['@isolated', '@core'] },
  async ({ asPerson }) => {
    await withSetupState(freshPlan(['product_feedback']), () =>
      withoutCustomers('feedback', async () => {
        try {
          const admin = await asPerson('admin')
          await openHome(admin)
          await tab(admin, 'Feedback').click()
          // The first thing to do on the Feedback tab is to try it.
          const tryRow = row(admin, 'try-feedback')
          await expect(tryRow).toContainText('Try it as a customer')
          await expect(tryRow).toContainText('Tests never count as a real customer')
          await shot(admin, '01-feedback-try')

          await tryRow.getByRole('button', { name: 'Post a test idea' }).click()
          // The idea opens where the team works on feedback, from the test customer.
          await expect(admin).toHaveURL(/\/admin\/feedback\?.*post=post_/)
          const modal = admin.getByRole('dialog')
          await expect(modal).toContainText('Test idea: let me export my data')
          await expect(modal).toContainText('Test customer')
          await shot(admin, '02-feedback-idea')

          // Back home, the step now asks for the part that matters.
          await openHome(admin)
          await tab(admin, 'Feedback').click()
          await expect(row(admin, 'try-feedback')).toContainText('Give your test idea a status')
          await shot(admin, '03-feedback-posted')
          // Opening it again finds the same idea, not a second one.
          await row(admin, 'try-feedback').getByRole('button', { name: 'Open test idea' }).click()
          await expect(admin).toHaveURL(/post=post_/)
          const sidebar = admin.getByRole('dialog').locator('aside')
          await sidebar
            .locator('div:has(> span:text-is("Status"))')
            .getByRole('button')
            .first()
            .click()
          await admin
            .locator('[data-slot="popover-content"]')
            .getByRole('button', { name: 'Planned' })
            .click()
          const confirm = admin.getByRole('dialog', { name: 'Change status' })
          await shot(admin, '04-feedback-status-dialog')
          await confirm.getByRole('button', { name: 'Change status' }).click()
          await expect(confirm).toBeHidden()

          await pollFor('the status stamp', async () => {
            const [setup] = await supportDb()<{ setup_state: string }[]>`
            SELECT setup_state FROM settings LIMIT 1`
            const state = JSON.parse(setup?.setup_state ?? '{}')
            return state.activationMilestones?.tried?.feedbackStatused ?? null
          })
          await openHome(admin)
          await tab(admin, 'Feedback').click()
          await expect(row(admin, 'try-feedback')).toHaveAttribute('data-state', 'done')
          // Done, it reads as what was done, not as the follow-up it asked for.
          await expect(row(admin, 'try-feedback')).toContainText('Try it as a customer')
          // A test idea is never the first customer.
          await expect(row(admin, 'first-win')).not.toHaveAttribute('data-state', 'done')
          await shot(admin, '05-feedback-done')
          const [{ count }] = await supportDb()<{ count: number }[]>`
          SELECT count(*)::int AS count FROM posts p
          JOIN principal c ON c.id = p.principal_id
          JOIN principal o ON o.id = c.test_owner_principal_id
          JOIN "user" u ON u.id = o.user_id
          WHERE u.email = ${SUPPORT_PEOPLE.admin.email} AND p.deleted_at IS NULL`
          expect(count).toBe(1)
        } finally {
          await removeTestIdeas()
        }
      })
    )
  }
)

test(
  'INT-ON-26 the help center is shared by copying its link',
  { tag: ['@isolated', '@core'] },
  async ({ asPerson }) => {
    await withSetupState(freshPlan(['help_center']), () =>
      withoutCustomers('helpCenter', async () => {
        const admin = await asPerson('admin')
        await admin.context().grantPermissions(['clipboard-read', 'clipboard-write'])
        await openHome(admin)
        await tab(admin, 'Help center').click()
        const share = row(admin, 'share-help-center')
        await openRow(share)
        await expect(share).toContainText('so customers find answers before they write in')
        await shot(admin, '06-help-center-share')
        await share.getByRole('button', { name: 'Copy help center link' }).click()
        await expect(admin.getByText('Help center link copied')).toBeVisible()
        const copied = await admin.evaluate(() => navigator.clipboard.readText())
        expect(copied).toMatch(/\/hc$/)
        await expect(row(admin, 'share-help-center')).toHaveAttribute('data-state', 'done')
        await shot(admin, '07-help-center-shared')
      })
    )
  }
)

test(
  'INT-ON-27 the owner gets the email subscribers get, and no one else does',
  { tag: ['@isolated', '@core'] },
  async ({ asPerson }) => {
    await withSetupState(freshPlan(['status_page']), async () => {
      // The email shows the workspace's first service; this one is the test's own.
      const sql = supportDb()
      const [service] = await sql<{ id: string }[]>`
        INSERT INTO status_components (id, name, position) VALUES (gen_random_uuid(), 'Payments API', -1) RETURNING id`
      try {
        const admin = await asPerson('admin')
        const before = new Set((await mailTo(SUPPORT_PEOPLE.admin.email)).map((m) => m.ID))
        const [{ sent: sentBefore }] = await supportDb()<{ sent: number }[]>`
        SELECT count(*)::int AS sent FROM email_log WHERE email_type = 'StatusIncidentPublishedEmail'`
        await openHome(admin)
        await tab(admin, 'Status').click()
        const tryRow = row(admin, 'try-status-email')
        await openRow(tryRow)
        await expect(tryRow).toContainText('No one else gets it')
        await shot(admin, '08-status-try')
        await tryRow.getByRole('button', { name: 'Send me a test email' }).click()
        await expect(admin.getByText(`Sent to ${SUPPORT_PEOPLE.admin.email}`)).toBeVisible()
        await expect(row(admin, 'try-status-email')).toHaveAttribute('data-state', 'done')
        await shot(admin, '09-status-sent')

        const summary = await pollFor('the test status email', async () => {
          const mail = await mailTo(SUPPORT_PEOPLE.admin.email)
          return (
            mail.find(
              (m) =>
                !before.has(m.ID) && m.Subject.includes('Test: slower responses on Payments API')
            ) ?? null
          )
        })
        const mail = await getMail(summary.ID)
        expect(mail.Text).toContain('This is a test')
        const dir = process.env.TRY_IT_SHOTS
        if (dir) {
          const fs = await import('node:fs')
          fs.writeFileSync(`${dir}/10-status-email.html`, mail.HTML)
        }
        // One email, to the owner: the send is not a broadcast to subscribers.
        const [{ sent }] = await supportDb()<{ sent: number }[]>`
        SELECT count(*)::int AS sent FROM email_log WHERE email_type = 'StatusIncidentPublishedEmail'`
        expect(sent - sentBefore).toBeLessThanOrEqual(1)
        expect(mail.Text).toContain('Payments API')
      } finally {
        await sql`DELETE FROM status_components WHERE id = ${service!.id}`
      }
    })
  }
)
