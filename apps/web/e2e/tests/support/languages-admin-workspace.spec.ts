/**
 * The workspace settings in the teammate's language (area
 * LANG-ADMIN-WORKSPACE), Languages plan phase 4, area A7: General, Domains,
 * Members & Teams with roles, Plan & billing, and Access & Security with
 * single sign-on read in German, Arabic (right to left) and French, with no
 * English from the catalogue, no raw message ids, no unfilled placeholders
 * and, in Arabic, no stray Latin words; each page carries the teammate's lang
 * and dir, never scrolls sideways, and its tab, menu and column labels stay
 * within two lines. The key actions still work in another language: adding a
 * domain opens its page and removing it returns to the list, the Add people
 * and member menus open, the role editor opens, and the security tabs switch.
 *
 * Workspace, teammate, role and team names, domains and emails are data, and
 * so are product and protocol names (SSO, DNS, OAuth and the like), which the
 * pages keep as written in every language.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and dialog.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import {
  adminLeftovers,
  adminPage,
  expectAdminIn,
  expectNoSidewaysScroll,
  lineCounts,
  openAdminIn,
} from '../../support/languages-admin'

const LOCALES = ['de', 'ar', 'fr'] as const

/** Other teammates the suite makes, named in the members list. */
const MADE_NAMES = /(Teammate|Customer) [0-9a-z]{6,12}/

/**
 * Names the pages keep as written in every language: products, protocols,
 * plan names, built-in role names stored with the workspace, and example
 * values such as claim paths.
 */
const KEPT_AS_WRITTEN = [
  /\b(SSO|DNS|OAuth|OIDC|OpenID Connect|IdP|URL|URI|SMTP|SES|CSS|API|MCP|TXT|CNAME|JWKS|JWT|REST|2FA)\b/g,
  /\b(Quackback|Stripe|Google Workspace|Google|GitHub|GitLab|Microsoft|Entra|Okta|Auth0|Keycloak|Amazon|Resend|Apple|Discord|Slack|Copilot|Facebook|LinkedIn|Reddit|Twitter \/ X)\b/g,
  /\b(Free|Pro|Business|Enterprise|Owner|Admin|Member|Manager|Support lead|Contributor)\b/g,
  /\b(UserInfo|groups|Realm|openid email profile)\b/g,
]

/**
 * The audit log lists event codes (company.created), record ids, sign-in
 * method codes (api_key) and API key names as recorded, in a fixed-width face.
 */
const AUDIT_RECORDS = [
  /\b[a-z]+(?:[._][a-z]+)+\b/g,
  /\b[a-z_]+_[0-9a-z]{26}\b/g,
  /support e2e personal key \d+/g,
]

/**
 * Written by the workspace or by other tests: the seeded teammates' names, a
 * team other suites make ("support e2e"), and the DNS record values a domain
 * is proven with.
 */
const WORKSPACE_DATA = [
  /\b(Ada Admin|Ben Agent|Cora Contributor|Demo User|Emily Davis|Jordan Moore|Morgan Taylor|Nico Noaccess|Sam Scoped)\b/g,
  /support e2e/g,
  /_quackback|quackback-domain-verification=[0-9a-f]+/g,
]

/** Labels that must not wrap past two lines (tabs, menu items, table headers). */
const LABELS = '[role="tab"], [role="menuitem"], th, [role="columnheader"]'

async function expectReads(
  page: Page,
  locale: string,
  allow: (string | RegExp)[],
  where: string
): Promise<void> {
  // Lists and counts fill in after the first paint.
  await page.waitForLoadState('networkidle')
  const found = await adminLeftovers(page, locale, {
    allow: [...allow, ...WORKSPACE_DATA, ...KEPT_AS_WRITTEN],
  })
  expect(found, `${locale} ${where}`).toEqual([])
  await expectNoSidewaysScroll(page)
  for (const { text, lines } of await lineCounts(page, LABELS)) {
    expect(lines, `${locale} ${where}: "${text}" wraps`).toBeLessThanOrEqual(2)
  }
}

test.describe('workspace settings in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-WORKSPACE-1-${locale} General and Domains read in ${locale}, and a domain is added and removed`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker }) => {
        test.setTimeout(150_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        // A public-looking name: the server refuses reserved names such as .example.
        const domain = `lang${marker.slice(-12).replace(/[^a-z0-9]/g, '')}-${locale}.com`
        // The French "Always on" badge, "Toujours active", also fits the scan's
        // English pattern "{name} active", so it is listed as read.
        const allow = [
          workspace,
          mate.name,
          mate.email,
          MADE_NAMES,
          domain,
          words['admin.settings.workspace.general.alwaysOn'],
          // The language picker names each language in its own words too.
          /\(English\)/,
        ]
        try {
          await openAdminIn(page, '/admin/settings/general', locale)
          await expect(
            page
              .getByText(words['admin.settings.workspace.workspaceIdentityCard.workspaceName'])
              .first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'general')
          await snap(page, `workspace-${locale}-general`)

          await openAdminIn(page, '/admin/settings/domains', locale)
          await expect(
            page.getByText(words['admin.settings.domains.overview.verifiedDomains']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'domains')
          await snap(page, `workspace-${locale}-domains`)

          // Add domain opens its dialog, and saving opens the domain's page.
          await page
            .getByRole('button', {
              name: words['admin.settings.domains.addDomainDialog.addDomain'],
            })
            .first()
            .click()
          const dialog = page.getByRole('dialog')
          await expect(dialog).toBeVisible()
          await expectReads(page, locale, allow, 'add domain dialog')
          await snap(page, `workspace-${locale}-add-domain`)
          // A name that is not a public domain is refused in the page language.
          await dialog.getByRole('textbox').fill('intranet')
          await dialog
            .getByRole('button', { name: words['admin.settings.domains.addDomainDialog.add'] })
            .click()
          await expect(
            dialog.getByText(words['admin.settings.domains.addDomainDialog.notPublicDomain'])
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, [...allow, /acme\.com/], 'add domain refusal')
          await dialog.getByRole('textbox').fill(domain)
          await dialog
            .getByRole('button', { name: words['admin.settings.domains.addDomainDialog.add'] })
            .click()
          await expect(page).toHaveURL(new RegExp(`/admin/settings/domains/${domain}`), {
            timeout: 20_000,
          })
          await expectAdminIn(page, locale, true)
          await expect(
            page.getByText(words['admin.settings.domains.domainView.domainVerification']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'domain page')
          await snap(page, `workspace-${locale}-domain-page`)

          // Remove domain asks first, then returns to the list without it.
          await page
            .getByRole('button', { name: words['admin.settings.domains.domainView.removeDomain'] })
            .click()
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'))
          await expect(
            confirm.getByText(
              words['admin.settings.domains.domainView.removeTitle'].replace('{name}', domain)
            )
          ).toBeVisible()
          await expectReads(page, locale, allow, 'remove domain confirm')
          await confirm
            .getByRole('button', { name: words['admin.settings.domains.domainView.removeDomain2'] })
            .click()
          await expect(page).toHaveURL(/\/admin\/settings\/domains(\?|$)/, { timeout: 20_000 })
          await expect(page.getByText(domain)).toHaveCount(0)
        } finally {
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-WORKSPACE-2-${locale} Members, Teams and Roles read in ${locale}, with the Add people dialog, a member's menu and the role editor`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        const allow = [workspace, mate.name, mate.email, MADE_NAMES]
        try {
          await openAdminIn(page, '/admin/settings/members', locale)
          await expect(
            page.getByPlaceholder(words['admin.settings.workspace.membersTab.searchByNameEmail'])
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'members')
          await snap(page, `workspace-${locale}-members`)

          // Add people opens and reads in the language.
          await page
            .getByRole('button', { name: words['admin.settings.workspace.membersTab.addPeople'] })
            .first()
            .click()
          await expect(page.getByRole('dialog')).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'add people dialog')
          await snap(page, `workspace-${locale}-add-people`)
          await page.keyboard.press('Escape')
          await expect(page.getByRole('dialog')).toHaveCount(0)

          // Another member's menu lists the role and account actions.
          await page
            .getByRole('button', {
              name: new RegExp(
                words['admin.settings.workspace.memberActions.actionsFor'].replace('{name}', '.+')
              ),
            })
            .first()
            .click()
          await expect(page.getByRole('menu')).toBeVisible()
          await expectReads(page, locale, allow, 'member menu')
          await snap(page, `workspace-${locale}-member-menu`)
          await page.keyboard.press('Escape')

          await page
            .getByRole('tab', { name: words['admin.settings.workspace.members.teams'] })
            .click()
          await expect(page).toHaveURL(/tab=teams/)
          await expectReads(page, locale, allow, 'teams')
          await snap(page, `workspace-${locale}-teams`)

          await page
            .getByRole('tab', { name: words['admin.settings.workspace.members.roles'] })
            .click()
          await expect(page).toHaveURL(/tab=roles/)
          await expectReads(page, locale, allow, 'roles')
          await snap(page, `workspace-${locale}-roles`)

          await openAdminIn(page, '/admin/settings/members/roles/new', locale)
          await expect(
            page.getByText(words['admin.settings.workspace.roleEditor.newRole']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'role editor')
          await snap(page, `workspace-${locale}-role-editor`)
        } finally {
          await context.close()
        }
      }
    )

    test(
      `LANG-ADMIN-WORKSPACE-3-${locale} Access & Security, single sign-on and Plan & billing read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(150_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, {
          chosen: locale,
          roleKey: 'owner',
        })
        const allow = [workspace, mate.name, mate.email, MADE_NAMES, ...AUDIT_RECORDS]
        try {
          await openAdminIn(page, '/admin/settings/security/authentication?tab=sign-in', locale)
          await expect(
            page
              .getByText(words['admin.settings.workspace.signInProvidersTab.emailMagicLink'])
              .first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'sign-in tab')
          await snap(page, `workspace-${locale}-security-sign-in`)

          await openAdminIn(
            page,
            '/admin/settings/security/authentication?tab=portal-access',
            locale
          )
          await expect(
            page.getByText(words['admin.settings.workspace.portalAuthTab.everyone']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'portal access tab')
          await snap(page, `workspace-${locale}-security-portal`)

          await openAdminIn(page, '/admin/settings/security/authentication?tab=audit-log', locale)
          await expect(
            page.getByText(words['admin.settings.workspace.auditLogPage.event.all']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'audit log')
          // The event filter lists its groups and events in the language.
          await page.getByRole('combobox').first().click()
          await expect(
            page.getByText(words['admin.settings.workspace.auditLogPage.group.portal']).first()
          ).toBeVisible()
          await expectReads(page, locale, allow, 'audit event filter')
          await snap(page, `workspace-${locale}-security-audit`)
          await page.keyboard.press('Escape')

          await openAdminIn(page, '/admin/settings/security/sso/new', locale)
          await expect(
            page
              .getByText(words['admin.settings.workspace.providerCreatePage.connectSingleSignOn'])
              .first()
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'new identity provider')
          await snap(page, `workspace-${locale}-sso-new`)

          await openAdminIn(page, '/admin/settings/billing', locale)
          await expectReads(page, locale, allow, 'billing')
          await snap(page, `workspace-${locale}-billing`)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-WORKSPACE-4 an English teammate sees the workspace settings as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto('/admin/settings/members')
        await expect(page.getByPlaceholder('Search by name, email or role…')).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
        await page.goto('/admin/settings/domains')
        await expect(page.getByText('Verified domains').first()).toBeVisible({ timeout: 20_000 })
        await page.goto('/admin/settings/security/authentication?tab=sign-in')
        await expect(page.getByText('Email magic link').first()).toBeVisible({ timeout: 20_000 })
      } finally {
        await context.close()
      }
    }
  )
})
