/**
 * Settings > Portal in the teammate's language (area LANG-ADMIN-PORTAL),
 * Languages plan phase 4, area A8: the design summary, the Custom domains
 * tab and the Customise editor (Import your brand, colours, font and shape,
 * header and tabs, Advanced CSS and the page's own section) read in German and
 * Arabic (right to left) with the checks of the workspace
 * settings specs: no English, no raw ids or placeholders, no Latin leftovers
 * in Arabic, no sideways scroll, labels within two lines, and the teammate's
 * lang and dir.
 *
 * Key actions still work in the language: a request to the chat changes the
 * draft and the reply says what changed in that language, the change counter
 * counts it, leaving asks first, and Discard puts the draft back. Nothing is
 * published.
 *
 * The preview frame shows the portal itself, in the portal's own language,
 * so the checks read the editor around it. What the workspace wrote (names,
 * tab labels, the welcome message, Help Center texts), font names, colour
 * codes and the CSS stay as written.
 *
 * Set E2E_GALLERY_DIR to save a screenshot of each page and state.
 */
import type { Locator } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { catalogue, snap, sampleLocales } from '../../support/languages'
import { workspaceName } from '../../support/languages-people'
import { adminPage, openAdminIn } from '../../support/languages-admin'
import { MADE_NAMES, expectReads } from '../../support/languages-admin-workspace'
import { supportDb } from '../../support/db'
import { waitForHydration } from '../../utils/helpers'

const LOCALES = sampleLocales('de', 'ar')

/** Is a hex code's leading '#' drawn to the left of its last character? */
async function hashDrawnFirst(locator: Locator): Promise<boolean> {
  return locator.evaluate((node) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
    let text: Text | null = null
    for (let n = walker.nextNode(); n && !text; n = walker.nextNode()) {
      if ((n.textContent ?? '').trim().startsWith('#')) text = n as Text
    }
    if (!text) return false
    const value = text.textContent ?? ''
    const at = (offset: number) => {
      const range = document.createRange()
      range.setStart(text, offset)
      range.setEnd(text, offset + 1)
      return range.getBoundingClientRect().left
    }
    return value.startsWith('#') && at(0) < at(value.length - 1)
  })
}

/** A plain request the chat answers on the page, with no model. */
const REQUEST = 'make the cards flat'

/** Values the editor shows as they are: colour codes, sizes, font names, hosts and CSS. */
const AS_WRITTEN = [
  /#[0-9a-fA-F]{3,8}\b/g,
  /--[a-z-]+/g,
  /\b(WOFF2|WOFF|TTF|OTF|SVG|PNG|WebP|JPEG|KB|MB|px|rem|Hex|https?:\/\/\S*)\b/g,
  /\btweakcn\.com\b|\bexample\.com\b|\bPowered by\b/g,
  /\b(Inter|System|Roboto|Open Sans|Lato|Montserrat|Poppins|Nunito|Source Sans 3|Raleway|Work Sans|DM Sans|Manrope|Plus Jakarta Sans|IBM Plex Sans|Figtree|Outfit|Lora|Merriweather|Playfair Display|Source Serif 4|Fraunces|Libre Baskerville|JetBrains Mono|Fira Code|Space Grotesk|Geist|Instrument Sans|Onest|Rubik|Sora|Urbanist|Albert Sans|Archivo|Be Vietnam Pro|Public Sans|Red Hat Display|Lexend|Mulish|Karla|Josefin Sans|Quicksand|Crimson Pro|EB Garamond|Cormorant Garamond|Bricolage Grotesque|Hanken Grotesk|Schibsted Grotesk)\b/g,
  /\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|io|dev|app|test|localhost)\b(?::\d+)?/g,
  /\blocalhost(?::\d+)?\b/g,
]

/** What the workspace wrote that the portal pages show. */
async function writtenTexts(): Promise<string[]> {
  const sql = supportDb()
  const [settings] = await sql<{ portal: string | null; hc: string | null }[]>`
    SELECT portal_config AS portal, help_center_config AS hc FROM settings LIMIT 1`
  const portal = JSON.parse(settings?.portal ?? '{}') as {
    nav?: { items?: { label?: string; url?: string }[] }
    headerDisplayName?: string
  }
  const hc = JSON.parse(settings?.hc ?? '{}') as {
    homepageTitle?: string
    homepageDescription?: string
    headerLinks?: { label?: string; url?: string }[]
  }
  return [
    ...(portal.nav?.items ?? []).flatMap((item) => [item.label ?? '', item.url ?? '']),
    portal.headerDisplayName ?? '',
    hc.homepageTitle ?? '',
    hc.homepageDescription ?? '',
    ...(hc.headerLinks ?? []).flatMap((link) => [link.label ?? '', link.url ?? '']),
  ].filter(Boolean)
}

test.describe('portal settings in the teammate language', () => {
  for (const locale of LOCALES) {
    test(
      `LANG-ADMIN-PORTAL-1-${locale} the portal settings and Customise read in ${locale}`,
      { tag: '@core' },
      async ({ browser, newTeammate }) => {
        test.setTimeout(180_000)
        const words = catalogue(locale)
        const workspace = await workspaceName()
        const { context, page, mate } = await adminPage(browser, newTeammate, { chosen: locale })
        // This area's own words, longest first so a short one ("Name") cannot cut
        // a longer one apart: a few happen to fit an English pattern elsewhere
        // in the catalogue ("Name in {language}" reads "Name in der
        // Kopfzeile"), which is not English on this page.
        const ownWords = Object.entries(words)
          .filter(
            ([key, value]) =>
              (key.startsWith('admin.settings.portal.') ||
                key.startsWith('admin.settings.domains.')) &&
              !value.includes('{')
          )
          .map(([, value]) => value)
          .sort((a, b) => b.length - a.length)
        const allow = [
          ...ownWords,
          workspace,
          mate.name,
          mate.email,
          MADE_NAMES,
          ...(await writtenTexts()),
          ...AS_WRITTEN,
          // The request the teammate types into the chat, as typed.
          REQUEST,
        ]
        const w = (key: string) => {
          const value = words[key]
          if (!value) throw new Error(`missing ${key}`)
          return value
        }
        try {
          await openAdminIn(page, '/admin/settings/portal', locale)
          const customise = page.getByRole('link', {
            name: w('admin.settings.portal.customiseEditor.customise'),
          })
          await expect(customise.first()).toBeVisible({ timeout: 20_000 })
          await expect(
            page.getByText(w('admin.settings.portal.summaryCard.lookAndNavigation'), {
              exact: true,
            })
          ).toBeVisible()
          await expectReads(page, locale, allow, 'portal design summary')
          await snap(page, `portal-settings-${locale}`)

          // The Custom domains tab, with the domain settings' own words.
          await openAdminIn(page, '/admin/settings/portal?tab=custom-domains', locale)
          // The card heading, not the tab trigger that carries the same words.
          await expect(
            page.getByRole('heading', {
              name: w('admin.settings.domains.sectionDomainsCard.title'),
              exact: true,
            })
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'portal custom domains tab')
          await snap(page, `portal-settings-${locale}-custom-domains`)

          // Customise is a full-page editor with no admin rail: its own lang and dir.
          await page.goto('/admin/settings/portal/customise')
          const editor = page.locator('[data-section="colours"]')
          await expect(editor).toBeVisible({ timeout: 30_000 })
          await waitForHydration(editor.locator('button').first())
          await expect(page.locator('html')).toHaveAttribute('lang', locale)
          await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr')
          await expectReads(page, locale, allow, 'customise editor')
          await snap(page, `portal-customise-${locale}`)

          // Each section of the panel, opened in turn.
          for (const section of ['import', 'colours', 'font', 'header', 'css', 'welcome']) {
            const row = page.locator(`[data-section="${section}"] > button`)
            if (!(await row.count())) continue
            await row.click()
            await expect(row).toHaveAttribute('aria-expanded', 'true')
            await expectReads(page, locale, allow, `customise ${section}`)
            await snap(page, `portal-customise-${locale}-${section}`)
          }

          // A colour's hex code reads left to right in every language: in its
          // role row ('#' drawn first, on the left) and in the picker's box.
          const colours = page.locator('[data-section="colours"]')
          const coloursRow = colours.locator('> button')
          if ((await coloursRow.getAttribute('aria-expanded')) !== 'true') await coloursRow.click()
          await expect(coloursRow).toHaveAttribute('aria-expanded', 'true')
          const code = colours
            .locator('button span.font-mono')
            .filter({ hasText: /^#[0-9a-f]{6}$/i })
          await expect(code.first()).toBeVisible()
          expect(await hashDrawnFirst(code.first()), `${locale} hex code drawn order`).toBe(true)
          await code.first().click()
          const hexBox = page.getByRole('textbox', {
            name: w('admin.settings.portal.colourPicker.hexCode'),
          })
          await expect(hexBox).toBeVisible()
          await expect(hexBox).toHaveCSS('direction', 'ltr')
          await snap(page, `portal-customise-${locale}-colour-picker`)
          await page.keyboard.press('Escape')
          await expect(hexBox).toHaveCount(0)

          // The font upload dialog, opened and closed without uploading.
          const fontRow = page.locator('[data-section="font"] > button')
          await fontRow.click()
          await page
            .getByRole('button', {
              name: w('admin.settings.portal.fontShapeSection.uploadAFont'),
              exact: true,
            })
            .first()
            .click()
          await expect(page.getByRole('dialog')).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'font upload dialog')
          await snap(page, `portal-customise-${locale}-font-upload`)
          await page.keyboard.press('Escape')
          await expect(page.getByRole('dialog')).toHaveCount(0)
          await fontRow.click()
          await expect(fontRow).toHaveAttribute('aria-expanded', 'false')

          // The Roadmap page, which has a note instead of settings of its own.
          await page
            .getByRole('combobox')
            .filter({ hasText: w('portal.header.nav.feedback') })
            .first()
            .click()
          await page.getByRole('option', { name: w('portal.header.nav.roadmap') }).click()
          await expect(
            page.getByText(w('admin.settings.portal.pageSections.roadmapNote'))
          ).toBeVisible({ timeout: 20_000 })
          await expectReads(page, locale, allow, 'roadmap page note')
          await snap(page, `portal-customise-${locale}-roadmap`)

          // A request to the chat: the plain fast path makes the change, and
          // the reply says what changed in the teammate's language.
          const ask = page.getByRole('textbox', {
            name: w('admin.settings.portal.askDock.askForAChange'),
          })
          await ask.fill(REQUEST)
          await ask.press('Enter')
          const flat = w('admin.settings.portal.changeSummary.cardStyle').match(
            /flat \{([^}]*)\}/
          )![1]!
          await expect(page.getByText(flat).first()).toBeVisible({ timeout: 20_000 })
          const oneChange = w('admin.settings.portal.topBar.changes').match(
            /one \{([^}]*)\}|other \{([^}]*)\}/
          )!
          const counted = (oneChange[1] ?? oneChange[2]!).replace('#', '1')
          await expect(page.getByText(counted, { exact: true })).toBeVisible()
          await expectReads(page, locale, allow, 'chat reply')
          await snap(page, `portal-customise-${locale}-chat`)

          // Leaving with a change asks first; staying keeps the draft.
          await page
            .getByRole('link', { name: w('admin.settings.portal.topBar.portal') })
            .first()
            .click()
          const leave = page.getByRole('alertdialog')
          await expect(leave).toBeVisible({ timeout: 20_000 })
          await expect(
            leave.getByText(w('admin.settings.portal.editorDialogs.leaveWithoutPublishing'))
          ).toBeVisible()
          await expectReads(page, locale, allow, 'leave dialog')
          await snap(page, `portal-customise-${locale}-leave`)
          await leave
            .getByRole('button', { name: w('admin.settings.portal.editorDialogs.keepEditing') })
            .click()
          await expect(page.getByRole('alertdialog')).toHaveCount(0)

          // Discard puts the draft back, said in the language.
          await page
            .getByRole('button', { name: w('admin.settings.portal.topBar.discard'), exact: true })
            .click()
          await expect(
            page.getByText(w('admin.settings.portal.customiseEditor.changesDiscarded'))
          ).toBeVisible({ timeout: 20_000 })
          await expect(page.getByText(counted, { exact: true })).toHaveCount(0)
        } finally {
          await context.close()
        }
      }
    )
  }

  test(
    'LANG-ADMIN-PORTAL-2 an English teammate sees the portal settings as before',
    { tag: '@core' },
    async ({ browser, newTeammate }) => {
      test.setTimeout(90_000)
      const { context, page } = await adminPage(browser, newTeammate, { chosen: 'en' })
      try {
        await page.goto('/admin/settings/portal')
        await expect(page.getByText('Look and navigation', { exact: true })).toBeVisible({
          timeout: 20_000,
        })
        await expect(page.locator('html')).toHaveAttribute('lang', 'en')
        await page.goto('/admin/settings/portal/customise')
        await expect(page.getByRole('button', { name: /^Colours/ }).first()).toBeVisible({
          timeout: 30_000,
        })
        await expect(page.getByText('Emails use this look too')).toBeVisible()
      } finally {
        await context.close()
      }
    }
  )
})
