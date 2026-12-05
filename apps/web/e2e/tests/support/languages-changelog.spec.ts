/**
 * The changelog in more than one language (area LANG-CL): an entry has a
 * version per language with its own draft or published state, and a reader
 * gets the published version in their language, else the entry's own text,
 * named, with a notice when the changelog offers their language.
 *
 * Each test turns on the changelog's languages for the whole workspace, so
 * they run in the support-isolated job.
 *
 * Set E2E_GALLERY_DIR to also save a screenshot of each result there.
 */
import { generateId, toUuid } from '@quackback/ids'
import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED } from '../../support/automation'
import { supportDb } from '../../support/db'
import { withSettings, type SettingsPatch } from '../../support/isolated-settings'
import { asVisitor, openWidgetAt, snap, words } from '../../support/languages'
import { fakeAi } from '../../support/fake-ai-client'
import { waitForMail } from '../../support/mailpit'
import { mcpCall } from '../../support/api-client'
import { hooksApi } from '../../support/webhooks'
import { personApi } from '../../support/server-fns'
import { runSweep } from '../../support/sweeps'
import { seedSegment } from '../../product/api-rest-content'
import {
  announcementsTo,
  changelogSubscriber,
  createEntry,
  makeJobDue,
  retireChangelog,
  trackEntry,
} from '../../product/changelog'
import { waitForHydration } from '../../utils/helpers'

/** English main language; the changelog offers German and French. */
const CHANGELOG_LANGUAGES: SettingsPatch = {
  feature_flags: { changelog: true },
  language_config: { mainLanguage: 'en', changelogLanguages: ['de', 'fr'] },
  widget_config: { 'tabs.changelog': true },
}

/**
 * A published English entry, and its id. Seeded as already announced
 * (notified_at set), so no changelog reconcile mails it to another test's
 * subscribers; retired after the test.
 */
async function seedEntry(title: string, body: string): Promise<string> {
  const id = generateId('changelog')
  await supportDb()`INSERT INTO changelog_entries
      (id, title, content, published_at, notified_at, locale)
    VALUES (${toUuid(id)}, ${title}, ${body}, NOW() - interval '1 minute', NOW(), 'en')`
  trackEntry(id)
  return id
}

/** A version of an entry in one language. */
async function seedVersion(
  entryId: string,
  locale: string,
  text: { title: string; body: string; status: 'draft' | 'published' }
): Promise<void> {
  await supportDb()`INSERT INTO changelog_entry_translations
      (id, changelog_entry_id, locale, title, content, status)
    VALUES (${toUuid(generateId('changelog_translation'))}, ${toUuid(entryId)}, ${locale},
            ${text.title}, ${text.body}, ${text.status})`
}

const notice = (page: Page) => page.getByTestId('changelog-fallback-notice')

/** A changelog subscriber who chose a language, in a segment of the test's own. */
async function subscriberIn(marker: string, segmentId: string, language: string) {
  const person = await changelogSubscriber(marker, language)
  await supportDb()`UPDATE "user" SET preferred_language = ${language} WHERE id = ${person.userUuid}`
  await supportDb()`INSERT INTO user_segments (principal_id, segment_id, added_by)
    VALUES (${person.principalUuid}, ${toUuid(segmentId as `segment_${string}`)}, 'manual')`
  return person
}

/** The entry's editor, and its language bar. */
async function openEntryEditor(page: Page, entryId: string): Promise<Locator> {
  await page.goto(`/admin/changelog?entry=${entryId}`)
  const bar = page.getByRole('tablist', { name: 'Entry languages' })
  await expect(bar).toBeVisible({ timeout: 20_000 })
  return bar
}

/** The stored version of an entry in one language. */
async function versionRow(entryId: string, locale: string) {
  const [row] = await supportDb()`SELECT status, title, source_revision
    FROM changelog_entry_translations
    WHERE changelog_entry_id = ${toUuid(entryId)} AND locale = ${locale}`
  return row ?? null
}

test.describe('the changelog in more than one language', () => {
  test.skip(!ISOLATED, "turns on the workspace's changelog languages; runs in support-isolated")
  // Each test's entries and subscribers are retired when it ends.
  test.afterEach(() => retireChangelog())

  test(
    'LANG-CL-1 a published German version shows to a German reader on the portal and in the widget; a French reader sees English with the notice',
    { tag: ['@core', '@isolated'] },
    async ({ browser, marker }) => {
      await withSettings(CHANGELOG_LANGUAGES, async () => {
        const english = `Dark mode ${marker}`
        const german = `Dunkelmodus ${marker}`
        const entryId = await seedEntry(english, 'Dark mode is here.')
        await seedVersion(entryId, 'de', {
          title: german,
          body: 'Der Dunkelmodus ist da.',
          status: 'published',
        })
        // A French draft never reaches readers.
        await seedVersion(entryId, 'fr', {
          title: `Brouillon ${marker}`,
          body: 'Brouillon.',
          status: 'draft',
        })

        await asVisitor(browser, 'de-DE', async (page) => {
          await page.goto('/changelog')
          await expect(page.getByRole('heading', { name: german })).toBeVisible()
          await expect(page.getByText(english)).toHaveCount(0)

          await page.goto(`/changelog/${entryId}`)
          await expect(page.getByRole('heading', { level: 1, name: german })).toBeVisible()
          await expect(page.getByText('Der Dunkelmodus ist da.')).toBeVisible()
          await expect(notice(page)).toHaveCount(0)
          await snap(page, 'lang-cl-1-portal-de')

          const widget = await openWidgetAt(page, { view: 'changelog', entryId }, { locale: 'de' })
          await expect(widget.getByText(german)).toBeVisible({ timeout: 20_000 })
          await expect(widget.getByText('Der Dunkelmodus ist da.')).toBeVisible()
          await expect(widget.getByTestId('changelog-fallback-notice')).toHaveCount(0)
          await snap(page, 'lang-cl-1-widget-de')
        })

        await asVisitor(browser, 'fr-FR', async (page) => {
          const fallback = words('fr', 'portal.changelog.entry.fallback', { language: 'English' })

          await page.goto('/changelog')
          const card = page.locator('article').filter({ hasText: english })
          await expect(card).toBeVisible()
          await expect(card.getByTestId('changelog-language-label')).toHaveText('English')
          await expect(page.getByText(`Brouillon ${marker}`)).toHaveCount(0)

          await page.goto(`/changelog/${entryId}`)
          await expect(page.getByRole('heading', { level: 1, name: english })).toBeVisible()
          await expect(notice(page)).toHaveText(fallback)
          await expect(page.locator('div[lang="en"] > h1')).toHaveText(english)
          await snap(page, 'lang-cl-1-portal-fr')

          const widget = await openWidgetAt(page, { view: 'changelog', entryId }, { locale: 'fr' })
          await expect(widget.getByText(english)).toBeVisible({ timeout: 20_000 })
          await expect(widget.getByTestId('changelog-fallback-notice')).toHaveText(
            words('fr', 'widget.changelogDetail.fallback', { language: 'English' })
          )
          await snap(page, 'lang-cl-1-widget-fr')
        })
      })
    }
  )

  test(
    'LANG-CL-2 the changelog languages are picked on the Language card; an English edit flags German "Needs update", and "Mark as up to date" clears it',
    { tag: ['@core', '@isolated'] },
    async ({ asPerson, marker }) => {
      await withSettings(
        { ...CHANGELOG_LANGUAGES, language_config: { mainLanguage: 'en', changelogLanguages: [] } },
        async () => {
          const admin = await asPerson('admin')
          await admin.goto('/admin/settings/general')
          const picker = admin.getByRole('button', { name: 'Changelog languages' })
          await waitForHydration(picker)
          await expect(picker).toHaveText('Main language only')
          await picker.click()
          await admin.getByRole('menuitemcheckbox', { name: 'German (Deutsch)' }).click()
          await expect(picker).toHaveText('German')
          await expect(admin.getByRole('menuitemcheckbox', { name: 'English' })).toHaveCount(0)
          await snap(admin, 'lang-cl-2-language-card')
          await admin.keyboard.press('Escape')
          const [stored] = await supportDb()`SELECT language_config FROM settings LIMIT 1`
          expect(JSON.parse(stored.language_config as string)).toMatchObject({
            changelogLanguages: ['de'],
          })

          const entryId = await seedEntry(`Dark mode ${marker}`, 'Dark mode is here.')
          await seedVersion(entryId, 'de', {
            title: `Dunkelmodus ${marker}`,
            body: 'Der Dunkelmodus ist da.',
            status: 'published',
          })

          let bar = await openEntryEditor(admin, entryId)
          await expect(bar.getByRole('tab', { name: /Deutsch/ })).toHaveText('DeutschPublished')
          // Seeded as Markdown only: the editor opens with that text, not empty.
          await expect(
            admin.locator('.ProseMirror').filter({ hasText: 'Dark mode is here.' })
          ).toBeVisible()

          // Edit the English title and save the entry.
          const englishTitle = admin.getByPlaceholder("What's new?")
          await waitForHydration(englishTitle)
          await englishTitle.fill(`Dark mode, everywhere ${marker}`)
          await admin.getByRole('button', { name: 'Update and publish' }).click()
          await expect(englishTitle).toHaveCount(0, { timeout: 20_000 })
          expect(await versionRow(entryId, 'de')).toMatchObject({ source_revision: 1 })

          bar = await openEntryEditor(admin, entryId)
          const german = bar.getByRole('tab', { name: /Deutsch/ })
          await expect(german).toHaveText('DeutschNeeds update')
          await german.click()
          await expect(admin.getByTestId('changelog-version-needs-update')).toContainText(
            'The English text changed since this version was made.'
          )
          await expect(
            admin.locator('.ProseMirror').filter({ hasText: 'Der Dunkelmodus ist da.' })
          ).toBeVisible()
          await snap(admin, 'lang-cl-2-needs-update')
          await admin.getByRole('button', { name: 'Mark as up to date' }).click()
          await expect(german).toHaveText('DeutschPublished')
          await expect(admin.getByTestId('changelog-version-needs-update')).toHaveCount(0)
          expect(await versionRow(entryId, 'de')).toMatchObject({ source_revision: 2 })
        }
      )
    }
  )

  test(
    'LANG-CL-3 an AI draft stays hidden from readers until it is published',
    { tag: ['@core', '@isolated'] },
    async ({ asPerson, browser, marker }) => {
      const english = `Dark mode ${marker}`
      const french = `Mode sombre ${marker}`
      await fakeAi.script({
        marker: english,
        json: { title: french, content: 'Le mode sombre est là.' },
      })
      try {
        await withSettings(CHANGELOG_LANGUAGES, async () => {
          const entryId = await seedEntry(english, 'Dark mode is here.')
          const admin = await asPerson('admin')
          const bar = await openEntryEditor(admin, entryId)
          const tab = bar.getByRole('tab', { name: /Français/ })
          await waitForHydration(tab)
          await expect(tab).toHaveText('FrançaisNot translated')
          await tab.click()
          await expect(
            admin.getByText('AI makes a draft. Nothing goes live until you publish it.')
          ).toBeVisible()
          await admin.getByRole('button', { name: 'Translate with AI' }).click()
          await expect(admin.getByLabel('Title')).toHaveValue(french, { timeout: 20_000 })
          await expect(tab).toHaveText('FrançaisDraft')
          expect(await versionRow(entryId, 'fr')).toMatchObject({ status: 'draft', title: french })
          // Enter in the version's title keeps the editor open on it.
          await admin.getByLabel('Title').press('Enter')
          await expect(admin.getByLabel('Title')).toHaveValue(french)
          await expect(tab).toHaveAttribute('aria-selected', 'true')
          const [request] = await fakeAi.requests({ contains: english, endpoint: 'chat' })
          expect(request.text).toContain('into the locale "fr"')
          await snap(admin, 'lang-cl-3-ai-draft')

          await asVisitor(browser, 'fr-FR', async (reader) => {
            await reader.goto(`/changelog/${entryId}`)
            await expect(reader.getByRole('heading', { level: 1, name: english })).toBeVisible()
            await expect(reader.getByText(french)).toHaveCount(0)
            await expect(notice(reader)).toBeVisible()
          })

          await admin.getByRole('button', { name: 'Publish Français' }).click()
          await expect(tab).toHaveText('FrançaisPublished')

          await asVisitor(browser, 'fr-FR', async (reader) => {
            await reader.goto(`/changelog/${entryId}`)
            await expect(reader.getByRole('heading', { level: 1, name: french })).toBeVisible()
            await expect(notice(reader)).toHaveCount(0)
            await snap(reader, 'lang-cl-3-published-fr')
          })
        })
      } finally {
        await fakeAi.clear(english)
      }
    }
  )

  test(
    'LANG-CL-4 publish with notify: the German subscriber gets a German subject and body; the French one gets French words with the English entry; the count matches the mails',
    { tag: ['@core', '@isolated'] },
    async ({ asPerson, marker }) => {
      try {
        await withSettings(CHANGELOG_LANGUAGES, async () => {
          const segment = await seedSegment(marker)
          const german = await subscriberIn(marker, segment, 'de')
          const french = await subscriberIn(marker, segment, 'fr')
          const english = `Dark mode ${marker}`
          const germanTitle = `Dunkelmodus ${marker}`
          const entryId = generateId('changelog')
          await supportDb()`INSERT INTO changelog_entries (id, title, content, locale, segment_ids)
            VALUES (${toUuid(entryId)}, ${english}, 'Dark mode is here.', 'en',
                    ${supportDb().json([segment])})`
          trackEntry(entryId)
          await seedVersion(entryId, 'de', {
            title: germanTitle,
            body: 'Der Dunkelmodus ist da.',
            status: 'published',
          })

          const admin = await asPerson('admin')
          await openEntryEditor(admin, entryId)
          const status = admin
            .locator('[data-slot="popover-trigger"]')
            .filter({ hasText: /^Draft$/ })
          await waitForHydration(status)
          await status.click()
          await admin.getByRole('button', { name: 'Published', exact: true }).last().click()
          const audience = admin.getByTestId('changelog-email-audience').locator('visible=true')
          await expect(audience).toHaveText(
            'Email to 2 subscribers: Deutsch 1, Français 1 (no version yet, gets English)'
          )
          await snap(admin, 'lang-cl-4-email-audience')
          await admin.getByRole('button', { name: 'Update and publish' }).click()

          const toGerman = await waitForMail({
            to: german.email,
            subject: words('de', 'email.changelog.subject', { title: germanTitle }),
            timeoutMs: 30_000,
          })
          expect(toGerman.HTML).toContain('Der Dunkelmodus ist da.')
          expect(toGerman.HTML).not.toContain('Dark mode is here.')

          const toFrench = await waitForMail({
            to: french.email,
            subject: words('fr', 'email.changelog.subject', { title: english }),
            timeoutMs: 30_000,
          })
          expect(toFrench.HTML).toContain('Dark mode is here.')
          expect(toFrench.HTML).toContain('lang="en"')
          expect(toFrench.HTML).toContain(words('fr', 'email.changelog.cta'))

          // One email each for this entry, as counted.
          expect(await announcementsTo(german.email, germanTitle)).toHaveLength(1)
          expect(await announcementsTo(french.email, english)).toHaveLength(1)
        })
      } finally {
        await retireChangelog()
      }
    }
  )

  test(
    'LANG-CL-6 a scheduled publish sends the version published before the send',
    { tag: ['@core', '@isolated'] },
    async ({ playwright, request, marker }) => {
      try {
        await withSettings(CHANGELOG_LANGUAGES, async () => {
          const segment = await seedSegment(marker)
          const german = await subscriberIn(marker, segment, 'de')
          const api = await personApi(playwright, 'admin')
          const entry = await createEntry(api, {
            title: `Scheduled ${marker}`,
            content: 'Coming soon.',
            state: { type: 'scheduled', publishAt: new Date(Date.now() + 3_600_000).toISOString() },
            segmentIds: [segment],
          })
          await api.dispose()
          // The German version is published while the entry waits.
          const germanTitle = `Geplant ${marker}`
          await seedVersion(entry.id, 'de', {
            title: germanTitle,
            body: 'Bald da.',
            status: 'published',
          })
          // Its time comes: the delayed job runs now.
          await supportDb()`UPDATE changelog_entries SET published_at = now() - interval '1 minute'
            WHERE id = ${toUuid(entry.id as `changelog_${string}`)}`
          await makeJobDue(entry.id)
          await runSweep(request, 'changelog-publish')
          await runSweep(request, 'changelog-notify')

          const mail = await waitForMail({
            to: german.email,
            subject: words('de', 'email.changelog.subject', { title: germanTitle }),
            timeoutMs: 30_000,
          })
          expect(mail.HTML).toContain('Bald da.')
        })
      } finally {
        await retireChangelog()
      }
    }
  )

  test(
    'LANG-CL-5 REST and MCP write, publish and read an entry per language, ?locale= says which language came back',
    { tag: ['@core', '@isolated'] },
    async ({ playwright, baseURL, people, browser, marker }) => {
      const api = await hooksApi(playwright, baseURL, people, marker)
      try {
        await withSettings(CHANGELOG_LANGUAGES, async () => {
          const english = `Dark mode ${marker}`
          const german = `Dunkelmodus ${marker}`
          const french = `Mode sombre ${marker}`
          const entryId = await seedEntry(english, 'Dark mode is here.')
          const base = `/api/v1/changelog/${entryId}`

          // REST: a German draft, then read in German: the draft is not what readers get.
          const put = await api.put(`${base}/translations/DE`, {
            data: { title: german, content: 'Der **Dunkelmodus** ist da.' },
          })
          expect(put.status(), await put.text()).toBe(200)
          expect((await put.json()).data).toMatchObject({
            locale: 'de',
            status: 'draft',
            title: german,
            needsUpdate: false,
          })
          let read = (await (await api.get(`${base}?locale=de`)).json()).data
          expect(read).toMatchObject({ title: english, language: 'en', fellBack: true })
          expect(read.translations).toEqual([
            expect.objectContaining({ locale: 'de', status: 'draft', title: german }),
          ])

          // Published: the entry and the list read in German.
          const pub = await api.put(`${base}/translations/de`, {
            data: { title: german, content: 'Der **Dunkelmodus** ist da.', status: 'published' },
          })
          expect(pub.status()).toBe(200)
          read = (await (await api.get(`${base}?locale=de`)).json()).data
          expect(read).toMatchObject({ title: german, language: 'de', fellBack: false })
          expect(read.content).toContain('**Dunkelmodus**')
          const list = (await (await api.get('/api/v1/changelog?locale=de&limit=100')).json()).data
          expect(list.find((e: { id: string }) => e.id === entryId)).toMatchObject({
            title: german,
            language: 'de',
          })
          const one = (await (await api.get(`${base}/translations/de`)).json()).data
          expect(one).toMatchObject({ locale: 'de', status: 'published', check: null })

          // Refusals say why.
          const own = await api.put(`${base}/translations/en`, {
            data: { title: 'x', content: 'y' },
          })
          expect(own.status()).toBe(400)
          expect((await own.json()).error.message).toContain('already written in this language')
          const notOffered = await api.put(`${base}/translations/es`, {
            data: { title: 'x', content: 'y' },
          })
          expect(notOffered.status()).toBe(400)
          expect((await notOffered.json()).error.message).toContain(
            "Add it to the changelog's languages first"
          )

          // MCP: write and publish French, then read it in French.
          const written = await mcpCall(api, 'translate_changelog', {
            changelogId: entryId,
            locale: 'fr',
            action: 'put',
            title: french,
            content: 'Le mode sombre est là.',
            publish: true,
          })
          expect(written.isError, written.text).toBe(false)
          expect(written.json).toMatchObject({
            translation: { locale: 'fr', status: 'published' },
          })
          const details = await mcpCall(api, 'get_details', { id: entryId, locale: 'fr' })
          expect(details.json).toMatchObject({ title: french, language: 'fr', fellBack: false })

          await asVisitor(browser, 'fr-FR', async (reader) => {
            await reader.goto(`/changelog/${entryId}`)
            await expect(reader.getByRole('heading', { level: 1, name: french })).toBeVisible()
          })

          // Deleted: German readers get English again.
          expect((await api.delete(`${base}/translations/de`)).status()).toBe(204)
          read = (await (await api.get(`${base}?locale=de`)).json()).data
          expect(read).toMatchObject({ title: english, fellBack: true })
          const unpublished = await mcpCall(api, 'translate_changelog', {
            changelogId: entryId,
            locale: 'fr',
            action: 'unpublish',
          })
          expect(unpublished.json).toMatchObject({ translation: { status: 'draft' } })
        })
      } finally {
        await api.dispose()
      }
    }
  )
})
