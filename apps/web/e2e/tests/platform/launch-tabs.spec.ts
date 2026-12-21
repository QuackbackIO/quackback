/**
 * The tabbed launch plan: a Workspace tab, then one tab per module that is
 * on, each ending in that module's first customer; the step accordion; Skip
 * and Bring it back; a first-win card per module, the plan ending once every
 * module is won and each card dismissed; the sidebar dock's count and the
 * Ctrl+K entry following the plan; the tour offer waiting until the owner
 * has left Home.
 *
 * Journeys: INT-ON-20, INT-ON-21, INT-ON-22, INT-ON-23, INT-ON-24.
 *
 * `@isolated`: first wins live in the workspace setup state, and any post,
 * vote or subscription elsewhere is a module's first customer. Each test
 * rewrites the setup state with `withSetupState` (always put back) and
 * clears the admin's own launch markers (put back too). Help center's first
 * customer is made for real, with a helpful vote on the public help center;
 * the other modules' wins are stamped in the setup state, as detection
 * stamps them.
 *
 * The signup wizard's module wording is not covered here: the suite's
 * workspace is already set up (see onboarding-wizard.spec.ts).
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { supportDb } from '../../support/db'
import { SUPPORT_PEOPLE } from '../../support/people'
import { withSetupState } from '../../product/platform'
import { articlePath, hcApi, hcArticle, hcCategory } from '../../product/help-center'
import { waitForHydration } from '../../utils/helpers'

test.beforeEach(() => {
  test.skip(!ISOLATED, ISOLATED_SKIP)
})

type Module = 'feedback' | 'support' | 'helpCenter' | 'status'

/**
 * Run `body` with the admin's onboarding markers (tour seen, win cards
 * dismissed) cleared, and put them back afterwards.
 */
async function withFreshMarkers<T>(body: () => Promise<T>): Promise<T> {
  const sql = supportDb()
  const email = SUPPORT_PEOPLE.admin.email
  const [row] = await sql<{ metadata: string | null }[]>`
    SELECT metadata FROM "user" WHERE email = ${email}`
  const original = row?.metadata ?? null
  const parsed = original ? (JSON.parse(original) as Record<string, unknown>) : {}
  const { _onboarding: _cleared, ...rest } = parsed
  await sql`UPDATE "user" SET metadata = ${JSON.stringify(rest)} WHERE email = ${email}`
  try {
    return await body()
  } finally {
    await sql`UPDATE "user" SET metadata = ${original} WHERE email = ${email}`
  }
}

/**
 * The setup state with these modules' first customers stamped and the rest
 * left to detection. Help center is picked at signup, so its tab comes first
 * among the modules. The suite turns Feedback, Help center and Status on;
 * Support stays off, so it has no tab.
 */
function withWins(stamped: Partial<Record<Module, string>>) {
  return (state: Record<string, unknown>) => {
    const milestones = (state.activationMilestones ?? {}) as Record<string, unknown>
    return {
      ...state,
      goals: ['help_center', 'product_feedback'],
      useCase: 'help_center',
      feedbackPrivate: false,
      taskResolutions: {},
      activationMilestones: { ...milestones, firstWins: stamped },
    }
  }
}

const card = (page: Page) => page.getByTestId('launch-plan-card')
const tab = (page: Page, name: string) => card(page).getByRole('tab', { name: new RegExp(name) })
/** The selected tab's panel. */
async function panel(page: Page) {
  const selected = card(page).locator('[role="tab"][aria-selected="true"]')
  const id = await selected.getAttribute('aria-controls')
  return page.locator(`[id="${id}"]`)
}

/** The sidebar's Search row, once the page has hydrated. */
async function openSearch(page: Page) {
  const button = page.getByRole('button', { name: /^Search/ })
  await waitForHydration(button)
  await button.click()
}

async function openHome(page: Page) {
  await page.goto('/admin')
  await expect(card(page)).toBeVisible()
  await waitForHydration(card(page).getByRole('tab').first())
}

test(
  'INT-ON-20 the plan has a Workspace tab, then a tab per module, each step an accordion row',
  { tag: ['@isolated', '@core'] },
  async ({ asPerson }) => {
    await withSetupState(withWins({}), () =>
      withFreshMarkers(async () => {
        const admin = await asPerson('admin')
        await openHome(admin)
        const names = await card(admin).getByRole('tab').allTextContents()
        expect(names[0]).toMatch(/^Workspace/)
        // Modules in goal order, then the others that are on; Support is off.
        const modules = names.slice(1).map((name) => name.replace(/\d+\/\d+$/, ''))
        expect(modules).toEqual(['Help center', 'Feedback', 'Status'])

        // Every module tab ends in its own first customer, which cannot be skipped.
        await tab(admin, 'Status').click()
        const status = await panel(admin)
        const steps = status.locator('li[data-step]')
        await expect(steps.last()).toHaveAttribute('data-step', 'first-win')

        // One step open at a time.
        const headers = status.locator('[data-slot="launch-step-header"]')
        const first = headers.first()
        await first.click()
        await expect(first).toHaveAttribute('aria-expanded', 'true')
        await expect(status.locator('[aria-expanded="true"]')).toHaveCount(1)
        await headers.last().click()
        await expect(headers.last()).toHaveAttribute('aria-expanded', 'true')
        await expect(first).toHaveAttribute('aria-expanded', 'false')
        await expect(status.getByRole('button', { name: /^Skip/ })).toHaveCount(0)

        // The sidebar dock counts the same steps as the card.
        const count = (await card(admin).getByTestId('launch-plan-count').textContent()) ?? ''
        const [, done, total] = /^(\d+) of (\d+) done/.exec(count) ?? []
        expect(Number(total)).toBeGreaterThan(Number(done))
        await expect(admin.getByTestId('launch-plan-dock')).toContainText(`${done} of ${total}`)

        // The Launch plan page shows the same card.
        await admin.goto('/admin/getting-started')
        await expect(admin.getByRole('heading', { level: 1, name: 'Launch plan' })).toBeVisible()
        await expect(card(admin).getByTestId('launch-plan-count')).toHaveText(count)
      })
    )
  }
)

test(
  'INT-ON-21 a step is skipped from its row and brought back',
  { tag: ['@isolated', '@core'] },
  async ({ asPerson }) => {
    await withSetupState(withWins({}), () =>
      withFreshMarkers(async () => {
        const admin = await asPerson('admin')
        await openHome(admin)
        // The first tab with a step that can be skipped.
        let row: ReturnType<Page['locator']> | null = null
        for (const name of await card(admin).getByRole('tab').allTextContents()) {
          await tab(admin, name.replace(/\d+\/\d+$/, '')).click()
          const skip = (await panel(admin)).getByRole('button', { name: /^Skip / }).first()
          if ((await skip.count()) === 0) continue
          const label = ((await skip.getAttribute('aria-label')) ?? '').replace(/^Skip /, '')
          const step = await skip.evaluate((el) => el.closest('li')?.getAttribute('data-step'))
          await skip.click()
          row = (await panel(admin)).locator(`li[data-step="${step}"]`)
          // The tab and the row stay in view, now Skipped, with Bring it back.
          await expect(row).toHaveAttribute('data-state', 'skipped')
          await row.getByRole('button', { name: `Bring back ${label}` }).click()
          await expect(row).not.toHaveAttribute('data-state', 'skipped')
          break
        }
        expect(row, 'some tab has a step to skip').not.toBeNull()
      })
    )
  }
)

test(
  "INT-ON-22 a module's first customer ticks its tab and brings its own win card",
  { tag: ['@isolated', '@core'] },
  async ({ asPerson, marker, page: visitor, playwright }) => {
    // A freshly seeded workspace may be less than a minute old. A win
    // stamped before setup is correctly ineligible for its card.
    const recent = new Date().toISOString()
    // Every module but Help center already has its first customer.
    await withSetupState(withWins({ feedback: recent, support: recent, status: recent }), () =>
      withFreshMarkers(async () => {
        const sql = supportDb()
        const hc = await hcApi(playwright)
        const category = await hcCategory(hc, `Launch ${marker}`)
        const article = await hcArticle(hc, {
          categoryId: category.id,
          title: `First customer ${marker}`,
          publish: true,
        })
        const [{ before }] = await sql<{ before: boolean }[]>`
          SELECT exists(SELECT 1 FROM kb_article_feedback f
            JOIN kb_articles a ON a.id = f.article_id
            WHERE f.helpful AND a.deleted_at IS NULL) AS before`

        const admin = await asPerson('admin')
        await openHome(admin)
        if (!before) {
          await expect(tab(admin, 'Help center')).not.toHaveText('Help center')
        }

        // A signed-out visitor finds the article helpful: Help center's first customer.
        await visitor.goto(articlePath(article))
        const yes = visitor.getByRole('button', { name: 'Yes', exact: true })
        await waitForHydration(yes)
        await yes.click()
        await expect(visitor.getByText('Thanks, glad it landed.')).toBeVisible()

        await openHome(admin)
        // Its tab shows a tick in place of a count.
        await expect(tab(admin, 'Help center')).toHaveText('Help center')
        // Newest first: Help center's card leads, the plan below it.
        const win = admin.getByTestId('first-win-card')
        await expect(win).toHaveAttribute('data-module', before ? /.+/ : 'helpCenter')
        await expect(card(admin)).toBeVisible()
      })
    )
  }
)

test(
  'INT-ON-23 the plan ends once every module is won and each win card dismissed',
  { tag: ['@isolated', '@core'] },
  async ({ asPerson }) => {
    // A freshly seeded workspace may be less than a minute old. A win
    // stamped before setup is correctly ineligible for its card.
    const recent = new Date().toISOString()
    const all = { feedback: recent, support: recent, helpCenter: recent, status: recent }
    await withSetupState(withWins(all), () =>
      withFreshMarkers(async () => {
        const admin = await asPerson('admin')
        await openHome(admin)
        // Every module tab is ticked, and the plan stays while a card waits.
        for (const name of ['Help center', 'Feedback', 'Status']) {
          await expect(tab(admin, name)).toHaveText(name)
        }
        await expect(admin.getByTestId('launch-plan-dock')).toBeVisible()

        // Search (Ctrl+K) offers the Launch plan while it shows.
        await openSearch(admin)
        const search = admin.getByRole('combobox', { name: 'Search Quackback' })
        await search.fill('launch plan')
        await expect(admin.getByRole('option', { name: /Launch plan/ })).toBeVisible()
        await admin.keyboard.press('Escape')

        const win = admin.getByTestId('first-win-card')
        const seen = new Set<string>()
        for (let i = 0; i < 3; i++) {
          await expect(win).toBeVisible()
          const module = (await win.getAttribute('data-module'))!
          expect(seen.has(module)).toBe(false)
          seen.add(module)
          if (i < 2) await expect(card(admin)).toBeVisible()
          await win.getByRole('button', { name: 'Dismiss' }).click()
          await expect(win.and(admin.locator(`[data-module="${module}"]`))).toHaveCount(0)
        }
        // Support is off, so its stamp brings no card.
        expect(seen).toEqual(new Set(['feedback', 'helpCenter', 'status']))

        // The plan, the dock and the Ctrl+K entry are gone, and stay gone.
        await expect(card(admin)).toHaveCount(0)
        await expect(admin.getByTestId('launch-plan-dock')).toHaveCount(0)
        await admin.reload()
        await expect(admin.getByRole('heading', { level: 1 })).toBeVisible()
        await expect(card(admin)).toHaveCount(0)
        await expect(admin.getByTestId('first-win-card')).toHaveCount(0)
        await admin.goto('/admin/feedback')
        await expect(admin.getByTestId('launch-plan-dock')).toHaveCount(0)
        await openSearch(admin)
        await admin.getByRole('combobox', { name: 'Search Quackback' }).fill('launch plan')
        await expect(admin.getByRole('option', { name: /Launch plan/ })).toHaveCount(0)
      })
    )
  }
)

test(
  "INT-ON-24 the owner's tour offer waits until they have left Home",
  { tag: ['@isolated', '@core'] },
  async ({ asPerson }) => {
    await withSetupState(withWins({}), () =>
      withFreshMarkers(async () => {
        const admin = await asPerson('admin')
        await openHome(admin)
        await expect(admin.getByText('New here? Take the 60-second tour')).toHaveCount(0)
        await admin.goto('/admin/feedback')
        await expect(admin.getByTestId('launch-plan-dock')).toBeVisible()
        await openHome(admin)
        await expect(admin.getByText('New here? Take the 60-second tour')).toBeVisible()
      })
    )
  }
)
