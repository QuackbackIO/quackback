/**
 * Plan & billing in the teammate's language (area LANG-ADMIN-WORKSPACE): the
 * plan card of a running trial, then a trial that lapsed to Free over its
 * board cap, with the plan limits strip over the page and its sidebar line,
 * the plan limits page, the free downgrade dialog and checkout, in German and
 * Arabic (right to left).
 *
 * Plan billing is switched on by writing a billing projection the way the
 * projection write stores it (as e2e/scripts/plan-limits-state.ts does for
 * the plan limits spec). That changes every page of the workspace, so the
 * spec runs only in the support-isolated job, and puts the settings row back
 * when it ends.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'
import { ISOLATED } from '../../support/automation'
import { FREE_PLAN_CAPS } from '../../../src/lib/shared/billing/plan-downgrade'

const LOCALES = sampleLocales('de', 'ar')

const DAY = 86_400_000

const LIMIT_KEYS = [
  'maxBoards',
  'maxPosts',
  'maxTeamSeats',
  'maxStatusComponents',
  'maxCustomRoles',
  'maxSendingDomains',
  'aiTokensPerMonth',
  'emailsPerMonth',
  'apiRequestsPerMonth',
  'apiRequestsPerMinute',
  'maxInboundEmailAddresses',
  'maxHelpCenterLocales',
  'maxStatusSubscribers',
]
const BUSINESS = [
  'customDomain',
  'aiArticleTranslation',
  'aiAssistant',
  'aiDrafts',
  'aiInsights',
  'apiAccess',
  'mcpServer',
  'webhooks',
  'workflows',
]

function limits(caps: Record<string, number | null> = {}): Record<string, number | null> {
  return Object.fromEntries(LIMIT_KEYS.map((key) => [key, caps[key] ?? null]))
}

/** A Business projection as the projection write stores it. */
function projection(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    effectivePlan: 'business',
    trialStartedAt: null,
    trialExpiresAt: null,
    subscriptionStatus: null,
    entitlements: Object.fromEntries(BUSINESS.map((key) => [key, true])),
    freeLimits: limits(),
    planLimits: limits(),
    planLimitsExpireAt: null,
    canUpgrade: true,
    canManageBilling: true,
    renewalAt: null,
    cancellationAt: null,
    ...fields,
  }
}

interface SettingsBefore {
  cloud: unknown
  plan_limits_state: unknown
}

/**
 * Write `cloud` (and any stored plan limits state) and drop the cached
 * settings and plan limits inputs, holding kv_store so a fill that read the
 * old row cannot land after the delete.
 */
async function writeCloud(cloud: unknown, planLimitsState: unknown = undefined): Promise<void> {
  await supportDb().begin(async (sql) => {
    await sql`LOCK TABLE kv_store IN EXCLUSIVE MODE`
    await sql`UPDATE settings SET
      cloud = ${cloud === null ? null : sql.json(cloud as never)},
      cloud_revision = cloud_revision + 1,
      auth_config_version = auth_config_version + 1`
    if (planLimitsState !== undefined) {
      await sql`UPDATE settings SET plan_limits_state = ${
        planLimitsState === null ? null : sql.json(planLimitsState as never)
      }`
    }
    await sql`DELETE FROM kv_store
      WHERE key LIKE '%settings%' OR key LIKE '%plan-limits%' OR key LIKE '%auth:%'`
  })
}

async function trial(fields: Record<string, unknown>): Promise<void> {
  const [row] = await supportDb()`SELECT cloud FROM settings LIMIT 1`
  const version = Number(row?.cloud?.projection?.version ?? 0) + 1
  await writeCloud({ enabled: true, projection: { version, ...projection(fields) } })
}

test.describe('plan and billing in the teammate language', () => {
  test.skip(!ISOLATED, 'switches plan billing on for the workspace; runs in support-isolated')

  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-WORKSPACE-6-${locale} a running trial, then a lapsed one over its limits, read in ${locale}`,
      { tag: ['@core', '@isolated'] },
      async ({ browser, newTeammate }) => {
        test.setTimeout(180_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const [before] = await supportDb()<SettingsBefore[]>`
          SELECT cloud, plan_limits_state FROM settings LIMIT 1`
        const { context, page, mate } = await adminPage(browser, newTeammate, {
          chosen: locale,
          roleKey: 'owner',
        })
        // Plan billing also loads our own help widget from the live site. Keep the
        // test off it: when that site is slow the page never goes quiet in time.
        await context.route('https://feedback.quackback.io/**', (route) => route.abort())
        // Board names on the limits page are the workspace's.
        const boards = await supportDb()<{ name: string }[]>`
          SELECT name FROM boards WHERE deleted_at IS NULL`
        const allow = [workspace, mate.name, mate.email, MADE_NAMES, ...boards.map((b) => b.name)]
        try {
          const now = Date.now()
          await trial({
            trialStartedAt: new Date(now - 9 * DAY).toISOString(),
            trialExpiresAt: new Date(now + 5 * DAY + 3_600_000).toISOString(),
          })
          await openAdminIn(page, '/admin/settings/billing', locale)
          await expect(page.locator('[data-settings-card]').first()).toBeVisible({
            timeout: 20_000,
          })
          await expectReads(page, locale, allow, 'billing, running trial')
          await snap(page, `workspace-${locale}-billing-trial`)

          // The lapsed trial and its downgrade dialog use the same Free caps.
          const lapsed = new Date(now - 2 * DAY).toISOString()
          await trial({
            trialStartedAt: new Date(now - 16 * DAY).toISOString(),
            trialExpiresAt: lapsed,
            planLimitsExpireAt: lapsed,
            freeLimits: limits(FREE_PLAN_CAPS),
          })
          await openAdminIn(page, '/admin/settings/billing', locale)
          // Over the board cap: the strip over the page and its sidebar line
          // show, and the scan reads them too.
          await expect(page.locator('[data-plan-limits-banner]')).toBeVisible({ timeout: 20_000 })
          await expect(page.locator('[data-plan-limits-quiet]:visible')).toHaveCount(1)
          await expectReads(page, locale, allow, 'billing, lapsed trial')
          await snap(page, `workspace-${locale}-billing-lapsed`)

          const downgrade = page
            .getByRole('button', {
              name: words['admin.settings.workspace.trialExpiredBilling.downgradeToFree'],
            })
            .first()
          await downgrade.click()
          const dialog = page.getByRole('dialog')
          await expect(dialog).toBeVisible({ timeout: 20_000 })
          // A lapsed trial can show local limits even without a Cloud catalogue.
          await expect(dialog.locator('[data-plan-limit-row="maxBoards"]')).toBeVisible({
            timeout: 20_000,
          })
          await expect(dialog.locator('form[action="/api/billing/session"]')).toHaveCount(0)
          await expectReads(page, locale, allow, 'free downgrade dialog')
          await snap(page, `workspace-${locale}-billing-downgrade`)
          await page.keyboard.press('Escape')

          await openAdminIn(page, '/admin/settings/billing/limits', locale)
          await expect(page.locator('[data-plan-limit-row="maxBoards"]').first()).toBeVisible({
            timeout: 20_000,
          })
          await expectReads(page, locale, allow, 'plan limits')
          await snap(page, `workspace-${locale}-billing-limits`)

          await openAdminIn(page, '/admin/settings/billing/checkout', locale)
          await expectReads(page, locale, allow, 'checkout')
          await snap(page, `workspace-${locale}-billing-checkout`)
        } finally {
          await context.close()
          await writeCloud(before?.cloud ?? null, before?.plan_limits_state ?? null)
        }
      }
    )
  }
})
