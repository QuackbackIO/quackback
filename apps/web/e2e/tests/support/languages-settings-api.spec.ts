/**
 * The languages settings area through MCP and the REST API end to end (area
 * LANG-API): reading it, a dry run, applying with a receipt and undoing it,
 * and what a visitor then sees; the help center fields asking for the help
 * center permission; refusals (a missing homepage title, the main language
 * listed as an extra one, a swap sent with an extra languages list); a new
 * main language that is an extra one swapping in, with no undo; and the
 * visitor's language on an MCP conversation read.
 *
 * Languages plan, phase 2 (P2.3, and the API rows of section 9). Existing
 * coverage beside it: tests/platform/rest-settings.spec.ts (API-R-173,
 * API-R-180) and languages-main-language.spec.ts (LANG-ML-4: REST refusals by
 * permission and scope).
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { apiFor, createKey, expectJson, mcpCall, newTeammate } from '../../support/api-client'
import { seedConversation, seedCustomer } from '../../support/email-journeys'
import { ALL_SCOPES, expectToolError, keyApi, oauthApi } from '../../product/mcp'
import {
  asVisitor,
  contentLanguageCounts,
  expectDocIn,
  hcLanguages,
  storedHelpCenterLanguages,
} from '../../support/languages'
import { setPersonLanguage } from '../../support/languages-people'

test.describe.configure({ timeout: 90_000 })

const AREA = '/api/v1/settings/languages'
const SETTINGS = ['read:settings', 'write:settings']

/** The refusal for a help center field without the help center permission. */
const HELP_CENTER_REFUSAL = /\(code: SETTINGS_PERMISSION_REQUIRED\)$/

const permissionError = (perm: string) =>
  `Error: This operation requires the '${perm}' permission. Ask a workspace owner or an admin to grant it.`

async function restRead(api: APIRequestContext) {
  return (await expectJson(await api.get(AREA), 200)).data
}

async function restPatch(api: APIRequestContext, body: Record<string, unknown>) {
  const { revision } = await restRead(api)
  return api.patch(AREA, { data: body, headers: { 'if-match': `"${revision}"` } })
}

test.describe('the languages area over MCP and REST', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-API-1 MCP reads the area, previews and applies a French homepage title; the REST receipt undoes it; a French visitor sees each step',
    { tag: '@core' },
    async ({ playwright, baseURL, browser, people, marker }) => {
      await withSettings(hcLanguages({ main: 'en', extra: ['fr'] }), async () => {
        const mcp = await keyApi(playwright, baseURL, { creatorEmail: people.people.admin.email })
        const { key } = createKey({
          creatorEmail: people.people.admin.email,
          kind: 'workspace',
          scopes: SETTINGS,
        })
        const rest = await apiFor(playwright, baseURL, key)
        const title = `Aide ${marker}`
        try {
          const read = await mcpCall(mcp.api, 'get_settings', { area: 'languages' })
          expect(read.isError, read.text).toBe(false)
          expect(read.json.settings).toMatchObject({
            mainLanguage: 'en',
            extraLanguages: ['fr'],
            pageLabels: [expect.objectContaining({ language: 'fr', homepageTitle: 'Help fr' })],
          })

          const patch = {
            pageLabels: [
              {
                language: 'fr',
                homepageTitle: title,
                homepageDescription: '',
                searchPlaceholder: '',
              },
            ],
          }
          const dry = await mcpCall(mcp.api, 'update_settings', {
            area: 'languages',
            patch,
            dry_run: true,
          })
          expect(dry.json).toMatchObject({ status: 'dry_run', area: 'languages' })
          expect((await storedHelpCenterLanguages()).chrome.fr?.homepageTitle).toBe('Help fr')

          const applied = await mcpCall(mcp.api, 'update_settings', {
            area: 'languages',
            patch,
            expected_revision: read.json.revision,
          })
          expect(applied.isError, applied.text).toBe(false)
          expect(applied.json).toMatchObject({
            status: 'applied',
            receipt: { area: 'languages', undoable: true },
          })
          await asVisitor(browser, 'fr-FR', async (page) => {
            await page.goto('/hc/fr')
            await expectDocIn(page, 'fr')
            await expect(page.getByRole('heading', { name: title })).toBeVisible({
              timeout: 20_000,
            })
          })

          const undone = await expectJson(
            await rest.post(`/api/v1/settings/receipts/${applied.json.receipt.id}/undo`),
            200
          )
          expect(undone.data).toMatchObject({ area: 'languages', undone: true })
          expect((await restRead(rest)).value.pageLabels).toEqual([
            expect.objectContaining({ language: 'fr', homepageTitle: 'Help fr' }),
          ])
          await asVisitor(browser, 'fr-FR', async (page) => {
            await page.goto('/hc/fr')
            await expectDocIn(page, 'fr')
            await expect(page.getByRole('heading', { name: 'Help fr' })).toBeVisible({
              timeout: 20_000,
            })
            await expect(page.getByRole('heading', { name: title })).toHaveCount(0)
          })
        } finally {
          await mcp.api.dispose()
          await rest.dispose()
        }
      })
    }
  )

  test(
    'LANG-API-2 over MCP the help center fields need the help center permission, and the area needs settings.manage',
    { tag: '@nightly' },
    async ({ playwright, baseURL, marker }) => {
      await withSettings(hcLanguages({ main: 'en', extra: ['fr'] }), async () => {
        const settingsOnly = newTeammate(`${marker} settings`, ['settings.manage', 'member.view'])
        const helpOnly = newTeammate(`${marker} help`, ['help_center.manage', 'member.view'])
        const st = await oauthApi(playwright, baseURL, settingsOnly.email, ALL_SCOPES)
        const hc = await oauthApi(playwright, baseURL, helpOnly.email, ALL_SCOPES)
        try {
          const { revision } = (await mcpCall(st, 'get_settings', { area: 'languages' })).json
          for (const patch of [
            { extraLanguages: [] },
            { glossary: ['Acme Corp'] },
            { autoTranslate: true },
          ]) {
            // A preview says what applying would say.
            expectToolError(
              await mcpCall(st, 'update_settings', { area: 'languages', patch, dry_run: true }),
              HELP_CENTER_REFUSAL
            )
            expectToolError(
              await mcpCall(st, 'update_settings', {
                area: 'languages',
                patch,
                expected_revision: revision,
              }),
              HELP_CENTER_REFUSAL
            )
          }
          // The main language is no help center field: settings.manage is enough.
          const main = await mcpCall(st, 'update_settings', {
            area: 'languages',
            patch: { mainLanguage: 'de' },
            dry_run: true,
          })
          expect(main.isError, main.text).toBe(false)

          expectToolError(
            await mcpCall(hc, 'get_settings', { area: 'languages' }),
            permissionError('settings.manage')
          )
          expect((await storedHelpCenterLanguages()).extra).toEqual(['fr'])
        } finally {
          await st.dispose()
          await hc.dispose()
        }
      })
    }
  )

  test(
    'LANG-API-3 REST refuses a language with no homepage title, the main language as an extra one, and a swap with an extra list; an added language opens with its title and undoes',
    { tag: '@nightly' },
    async ({ playwright, baseURL, browser, people }) => {
      await withSettings(hcLanguages({ main: 'en', extra: ['fr'] }), async () => {
        const { key } = createKey({
          creatorEmail: people.people.admin.email,
          kind: 'workspace',
          scopes: SETTINGS,
        })
        const api = await apiFor(playwright, baseURL, key)
        try {
          const refused = async (body: Record<string, unknown>, code: string) => {
            const res = await restPatch(api, body)
            const text = await res.text()
            expect(res.status(), text).toBeGreaterThanOrEqual(400)
            expect(text).toContain(code)
          }
          await refused(
            { extraLanguages: ['fr', 'es'] },
            'Adding es needs its page labels, with a homepage title'
          )
          await refused(
            { extraLanguages: ['fr', 'en'] },
            'The main language is always on; it cannot also be an extra language'
          )
          await refused(
            { mainLanguage: 'fr', extraLanguages: ['en'] },
            'Change the main language on its own, then change the extra languages'
          )
          expect((await storedHelpCenterLanguages()).extra).toEqual(['fr'])

          const added = await expectJson(
            await restPatch(api, {
              extraLanguages: ['fr', 'es'],
              pageLabels: [
                {
                  language: 'es',
                  homepageTitle: 'Centro de ayuda de Acme Corp',
                  homepageDescription: '',
                  searchPlaceholder: '',
                },
              ],
            }),
            200
          )
          expect(added.data.receipt.undoable).toBe(true)
          await asVisitor(browser, 'es-ES', async (page) => {
            await page.goto('/hc/es')
            await expectDocIn(page, 'es')
            await expect(
              page.getByRole('heading', { name: 'Centro de ayuda de Acme Corp' })
            ).toBeVisible({ timeout: 20_000 })
          })
          await expectJson(
            await api.post(`/api/v1/settings/receipts/${added.data.receipt.id}/undo`),
            200
          )
          expect((await storedHelpCenterLanguages()).extra).toEqual(['fr'])
        } finally {
          await api.dispose()
        }
      })
    }
  )

  test(
    'LANG-API-4 a REST main language that is an extra one swaps in with no undo, and the reverse swap puts every article back',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people }) => {
      await withSettings(hcLanguages({ main: 'en', extra: ['nl'] }), async () => {
        const { key } = createKey({
          creatorEmail: people.people.admin.email,
          kind: 'workspace',
          scopes: SETTINGS,
        })
        const api = await apiFor(playwright, baseURL, key)
        const start = await contentLanguageCounts()
        try {
          const swapped = await expectJson(await restPatch(api, { mainLanguage: 'nl' }), 200)
          expect(swapped.data.receipt.undoable).toBe(false)
          expect(await storedHelpCenterLanguages()).toMatchObject({ main: 'nl', extra: ['en'] })
          const undo = await api.post(`/api/v1/settings/receipts/${swapped.data.receipt.id}/undo`)
          const text = await undo.text()
          expect(undo.status(), text).toBeGreaterThanOrEqual(400)
          expect(text).toContain('This change cannot be undone.')
          expect((await storedHelpCenterLanguages()).main).toBe('nl')
        } finally {
          await expectJson(await restPatch(api, { mainLanguage: 'en' }), 200)
          await api.dispose()
        }
        expect(await storedHelpCenterLanguages()).toMatchObject({ main: 'en', extra: ['nl'] })
        expect(await contentLanguageCounts()).toEqual(start)
      })
    }
  )
})

test.describe('the visitor language an agent reads', () => {
  test(
    "LANG-API-5 MCP get_conversation carries the visitor's chosen and detected language",
    { tag: '@core' },
    async ({ playwright, baseURL, people, customerEmail, marker }) => {
      const customer = await seedCustomer(customerEmail, 'Demo User')
      await setPersonLanguage(customer.userUuid, { chosen: 'ar', detected: 'pt-br' })
      const conversation = await seedConversation({
        visitorPrincipalUuid: customer.principalUuid,
        subject: `Order ${marker}`,
      })
      const mcp = await keyApi(playwright, baseURL, { creatorEmail: people.people.admin.email })
      try {
        const read = await mcpCall(mcp.api, 'get_conversation', {
          conversationId: conversation.id,
        })
        expect(read.isError, read.text).toBe(false)
        expect(read.json.conversation.visitorLanguage).toEqual({
          language: 'ar',
          source: 'chosen',
          chosen: 'ar',
          detected: 'pt-br',
        })
      } finally {
        await mcp.api.dispose()
      }
    }
  )
})
