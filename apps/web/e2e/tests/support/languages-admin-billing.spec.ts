/**
 * Plan & billing in the teammate's language (area LANG-ADMIN-WORKSPACE): the
 * plan card of a running trial, then a trial that lapsed to Free over its
 * board cap, with the plan limits page, the free downgrade dialog and
 * checkout, in German, Arabic (right to left) and French.
 *
 * Plan billing is switched on by writing a billing projection the way the
 * projection write stores it (as e2e/scripts/plan-limits-state.ts does for
 * the plan limits spec). That changes every page of the workspace, so the
 * spec runs only in the support-isolated job, and puts the settings row back
 * when it ends.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'
import { ISOLATED } from '../../support/automation'

const LOCALES = ['de', 'ar', 'fr'] as const

/**
 * The plan limits strip over every admin page and its sidebar line are shell
 * parts whose words are still English (lib/shared/billing/plan-limits-copy);
 * they are left to a follow-up and skipped here, so the scan reads only the
 * billing pages themselves.
 */
const SHELL_PLAN_LIMITS = '[data-plan-limits-banner], [data-plan-limits-quiet]'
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

function limits(caps: Record<string, number> = {}): Record<string, number | null> {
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
          await expectReads(page, locale, allow, 'billing, running trial', SHELL_PLAN_LIMITS)
          await snap(page, `workspace-${locale}-billing-trial`)

          // Lapsed two days ago to Free, with one board fewer than the workspace has.
          const lapsed = new Date(now - 2 * DAY).toISOString()
          await trial({
            trialStartedAt: new Date(now - 16 * DAY).toISOString(),
            trialExpiresAt: lapsed,
            planLimitsExpireAt: lapsed,
            freeLimits: limits({ maxBoards: Math.max(boards.length - 1, 0) }),
          })
          await openAdminIn(page, '/admin/settings/billing', locale)
          await expectReads(page, locale, allow, 'billing, lapsed trial', SHELL_PLAN_LIMITS)
          await snap(page, `workspace-${locale}-billing-lapsed`)

          const downgrade = page
            .getByRole('button', {
              name: words['admin.settings.workspace.trialExpiredBilling.downgradeToFree'],
            })
            .first()
          if (await downgrade.count()) {
            await downgrade.click()
            const dialog = page.getByRole('dialog')
            await expect(dialog).toBeVisible({ timeout: 20_000 })
            // Over the board cap, so the dialog lists what to fix first.
            await expect(dialog.locator('[data-plan-limit-row="maxBoards"]')).toBeVisible({
              timeout: 20_000,
            })
            await expectReads(page, locale, allow, 'free downgrade dialog', SHELL_PLAN_LIMITS)
            await snap(page, `workspace-${locale}-billing-downgrade`)
            await page.keyboard.press('Escape')
          }

          await openAdminIn(page, '/admin/settings/billing/limits', locale)
          await expect(page.locator('[data-plan-limit-row="maxBoards"]').first()).toBeVisible({
            timeout: 20_000,
          })
          await expectReads(page, locale, allow, 'plan limits', SHELL_PLAN_LIMITS)
          await snap(page, `workspace-${locale}-billing-limits`)

          await openAdminIn(page, '/admin/settings/billing/checkout', locale)
          await expectReads(page, locale, allow, 'checkout', SHELL_PLAN_LIMITS)
          await snap(page, `workspace-${locale}-billing-checkout`)
        } finally {
          await context.close()
          await writeCloud(before?.cloud ?? null, before?.plan_limits_state ?? null)
        }
      }
    )
  }
})
