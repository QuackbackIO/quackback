/**
 * More of the workspace settings in the teammate's language (area
 * LANG-ADMIN-WORKSPACE): an existing identity provider's page (connection,
 * roles, the claims table and the outcome preview), the New team and Edit
 * team dialogs with their assignment methods, the Change role dialog, Add
 * people refusing an address that already has a pending invitation, and
 * Labs. Each reads in German and Arabic with the checks of
 * languages-admin-workspace.spec.ts.
 *
 * The identity provider is seeded directly, disabled and on a domain only
 * this test uses, and removed when the test ends, as is the invitation.
 */
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, expectAdminIn, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { personApi } from '../../support/server-fns'
import { createProvider, removeProvider, type TestProvider } from '../../product/auth'
import { inviteByEmail } from '../../product/people-team'
import { supportDb } from '../../support/db'

const LOCALES = sampleLocales('de', 'ar')

/** A message's words with each {placeholder} as "anything", for a name pattern. */
function wordsPattern(message: string): RegExp {
  const escaped = message.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
  return new RegExp(escaped.replace(/\\?\{[a-z]+\\?\}/gi, '.+'))
}

/** The provider and invitations a test seeded, removed after it even when the test times out. */
let provider: TestProvider | null = null
let invited: string[] = []
test.afterEach(async () => {
  await removeProvider(provider)
  provider = null
  if (invited.length > 0) {
    await supportDb()`DELETE FROM invitation WHERE lower(email) IN ${supportDb()(invited)}`
  }
  invited = []
})

test.describe('workspace settings dialogs in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-WORKSPACE-5-${locale} an identity provider's page, the team dialogs, Change role and Labs read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate, marker, playwright }) => {
        test.setTimeout(180_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        // The viewer needs the Admin tier as well as the owner permissions
        // to see both translated presets in the role menu.
        const { context, page, mate } = await adminPage(
          browser,
          (opts) => newTeammate({ ...opts, principalRole: 'admin' }),
          { chosen: locale, roleKey: 'owner' }
        )
        try {
          const admin = await personApi(playwright, 'admin')
          provider = await createProvider(admin, marker, { enabled: false })
          // Short addresses, so the chips and the refusal fit the dialog.
          const tag = marker.slice(-12).toLowerCase()
          const pending = `pending-${tag}@example.com`
          const fresh = `fresh-${tag}@example.com`
          invited = [pending, fresh]
          await inviteByEmail(admin, pending)
          await admin.dispose()
          // The provider's name, client id, endpoints and domain are what the
          // test wrote; the claim paths the table lists are the protocol's.
          const allow = [
            workspace,
            mate.name,
            mate.email,
            MADE_NAMES,
            `IdP ${marker}`.slice(0, 120),
            `client-${marker}`,
            provider.domain,
            pending,
            fresh,
            /https:\/\/idp\.e2e-sso\.com\/\w+/g,
            /\b(sub|email|name|picture|preferred_username|email_verified|given_name|family_name|id_token|access_token)\b/g,
          ]

          await openAdminIn(page, `/admin/settings/security/sso/${provider.id}`, locale)
          await expect(
            page.getByText(words['admin.settings.workspace.connectionCard.connection']).first()
          ).toBeVisible({ timeout: 20_000 })
          await expect(
            page.getByText(words['admin.settings.workspace.rolesCard.roles']).first()
          ).toBeVisible()
          await expectReads(page, locale, allow, 'identity provider page')
          await snap(page, `workspace-${locale}-sso-provider`)

          await openAdminIn(page, '/admin/settings/members?tab=teams', locale)
          await page
            .getByRole('button', { name: words['admin.settings.workspace.teamDialog.newTeam'] })
            .first()
            .click()
          const dialog = page.getByRole('dialog')
          await expect(dialog).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'new team dialog')
          // The assignment methods read in the language, with what each does.
          const method = dialog.locator('#team-method')
          if (await method.count()) {
            await method.click()
            await expect(
              page.getByRole('option', {
                name: words['admin.settings.workspace.teamDialog.methodRoundRobin'],
              })
            ).toBeVisible()
            await expectReads(page, locale, allow, 'assignment methods')
            await snap(page, `workspace-${locale}-new-team-methods`)
            await page.keyboard.press('Escape')
          }
          await snap(page, `workspace-${locale}-new-team`)
          await page.keyboard.press('Escape')
          await expect(dialog).toHaveCount(0)

          // A team's menu opens its Edit team dialog.
          await page
            .getByRole('button', {
              name: wordsPattern(words['admin.shell.settingsList.actionsFor']),
            })
            .first()
            .click()
          await page
            .getByRole('menuitem', { name: words['admin.settings.workspace.teamsTab.edit'] })
            .click()
          await expect(
            page
              .getByRole('dialog')
              .getByText(words['admin.settings.workspace.teamDialog.editTeam'])
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'edit team dialog')
          await snap(page, `workspace-${locale}-edit-team`)
          await page.keyboard.press('Escape')

          // Change role: another member's menu lists the roles, and picking
          // one asks first.
          await openAdminIn(page, '/admin/settings/members', locale)
          await page
            .getByRole('button', {
              name: wordsPattern(words['admin.settings.workspace.memberActions.actionsFor']),
            })
            .first()
            .click()
          const menu = page.getByRole('menu')
          await expect(
            menu.getByText(words['admin.settings.workspace.memberActions.changeRole'])
          ).toBeVisible()
          // Custom role names are user content. Exercise a translated preset
          // even when another test has created roles with English names.
          const preset = menu
            .getByRole('menuitem', {
              name: words['admin.settings.workspace.roleOutcome.admin'],
              exact: true,
            })
            .or(
              menu.getByRole('menuitem', {
                name: words['admin.settings.workspace.roleOutcome.member'],
                exact: true,
              })
            )
            .and(menu.locator(':not([aria-disabled="true"]):not([data-disabled])'))
            .first()
          await preset.click({ timeout: 20_000 })
          const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog'))
          await expect(
            confirm.getByText(
              wordsPattern(words['admin.settings.workspace.memberActions.changeRoleTitle'])
            )
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'change role dialog')
          await snap(page, `workspace-${locale}-change-role`)
          await page.keyboard.press('Escape')

          // Add people: an address with a pending invitation, pasted with
          // another, is refused in the language, naming the address.
          await page
            .getByRole('button', { name: words['admin.settings.workspace.membersTab.addPeople'] })
            .first()
            .click()
          const add = page.getByRole('dialog')
          await expect(add).toBeVisible({ timeout: 20_000 })
          await add
            .locator('input')
            .first()
            .evaluate((input, text) => {
              const data = new DataTransfer()
              data.setData('text', text)
              input.dispatchEvent(
                new ClipboardEvent('paste', {
                  clipboardData: data,
                  bubbles: true,
                  cancelable: true,
                })
              )
            }, `${pending}, ${fresh}`)
          await add.locator('button[type="submit"]').click()
          await expect(
            add.getByText(
              words['admin.settings.workspace.addPeopleDialog.refusal.invitePending'].replace(
                '{who}',
                pending
              )
            )
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'add people refusal')
          await snap(page, `workspace-${locale}-add-people-refusal`)
          await page.keyboard.press('Escape')

          await openAdminIn(page, '/admin/settings/labs', locale)
          await expectAdminIn(page, locale, true)
          await expectReads(page, locale, allow, 'labs')
          await snap(page, `workspace-${locale}-labs`)
        } finally {
          await context.close()
        }
      }
    )
  }
})
