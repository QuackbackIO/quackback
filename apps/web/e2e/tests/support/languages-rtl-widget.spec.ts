/**
 * Text people wrote reads in its own order in the widget and on the status
 * page (area LANG-RTL, after languages-rtl.spec.ts).
 *
 * LANG-RTL-3: in an Arabic widget, an English sentence the workspace or a
 * visitor wrote (a post's title in the feedback list, its title, text and a
 * comment on its page, and the visitor's own chat message, in the composer
 * and once sent) keeps its end mark at its end, and its lines sit on the
 * right; in an English widget, on the left.
 *
 * LANG-RTL-4 (isolated, the status page on): on an Arabic status page, an
 * English incident title and update do the same, in the list and on the
 * incident's page.
 *
 * LANG-RTL-5 (isolated, the widget changelog on): a changelog entry's title
 * and text do the same in the widget's list and on the entry's page.
 *
 * Languages plan, P4.2 (right to left): the portal and widget mirror like admin.
 *
 * Each test runs once per right-to-left visitor language
 * (RTL_VISITOR_LANGUAGES in support/languages.ts): Arabic keeps the bare test
 * id, the others add their code (LANG-RTL-1-he).
 */
import type { APIRequestContext, Browser, FrameLocator, Locator, Page } from '@playwright/test'
import { toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { supportDb } from '../../support/db'
import {
  isolatedSettingsBaseline,
  patchSettings,
  withSettings,
} from '../../support/isolated-settings'
import {
  expectDocIn,
  openWidgetAt,
  rtlTestId,
  RTL_LOCALES,
  RTL_VISITOR_LANGUAGES,
  snap,
  visitorContext,
  words,
  type RtlVisitorLanguage,
} from '../../support/languages'
import { ticketApi } from '../../support/tickets'
import { composer } from '../../support/widget-portal'
import { expectReadsInOrder, runWord, seedEnglishSentences } from '../../support/written-text'

test.describe.configure({ timeout: 120_000 })

/** The visitors each test reads as: the right-to-left language's, then English. */
const visitors = (language: RtlVisitorLanguage): [string, string][] => [
  [language.code, language.tag],
  ['en', 'en-US'],
]

type Check = (
  where: string,
  locator: Locator,
  sentence: string,
  orderOnly?: boolean
) => Promise<void>

/**
 * Run `steps` once per visitor language with a host page in that browser
 * language: `opened` opens the widget with an SDK target and waits for its
 * direction, `check` asks a sentence to read in order.
 */
async function eachWidgetVisitor(
  browser: Browser,
  language: RtlVisitorLanguage,
  steps: (
    v: { locale: string; page: Page; check: Check },
    opened: (target: Record<string, string>) => Promise<FrameLocator>
  ) => Promise<void>
): Promise<void> {
  for (const [locale, browserTag] of visitors(language)) {
    // Its own client address: four languages times two visitors open the
    // widget many times, which would otherwise share loopback's limits.
    const context = await visitorContext(browser, browserTag, { ownAddress: true })
    try {
      const page = await context.newPage()
      const rtl = RTL_LOCALES.has(locale)
      const check: Check = (where, locator, sentence, orderOnly = false) =>
        expectReadsInOrder(`${locale} widget ${where}`, locator, sentence, { rtl, orderOnly })
      await steps({ locale, page, check }, async (target) => {
        const widget = await openWidgetAt(page, target)
        await expect(widget.locator('html')).toHaveAttribute('dir', rtl ? 'rtl' : 'ltr', {
          timeout: 20_000,
        })
        return widget
      })
    } finally {
      await context.close()
    }
  }
}

test.describe('what people wrote reads in its own order in the widget', () => {
  for (const language of RTL_VISITOR_LANGUAGES) {
    test(
      `${rtlTestId('LANG-RTL-3', language)} in a widget in ${language.name} an English post, comment and chat message keep their end marks at their ends`,
      { tag: '@core' },
      async ({ browser, playwright, baseURL, marker }) => {
        const { post, comment } = await seedEnglishSentences(playwright, baseURL, marker, {
          short: true,
        })
        await eachWidgetVisitor(browser, language, async ({ locale, page, check }, opened) => {
          let widget = await opened({ view: 'feedback' })
          await widget
            .getByRole('button', { name: words(locale, 'widget.home.popular.search.aria') })
            .click()
          await widget.getByRole('textbox').first().fill(runWord(marker))
          await check(
            'feedback list title',
            widget.locator('p').filter({ hasText: post.title }),
            post.title
          )

          widget = await opened({ postId: post.id })
          // The title is inline, beside its open-in-portal icon: only its order counts.
          await check(
            'post title',
            widget.locator('h2').filter({ hasText: post.title }),
            post.title,
            true
          )
          await check('post text', widget.getByText(post.text, { exact: true }).first(), post.text)
          await check('comment', widget.getByText(comment, { exact: true }).first(), comment)

          widget = await opened({ view: 'chat' })
          const message = `Is there a dark mode ${runWord(marker)}-${locale}?`
          const editor = composer(widget)
          await editor.click({ timeout: 20_000 })
          await editor.fill(message)
          await check('chat composer', editor.getByText(message, { exact: true }), message)
          await widget
            .getByRole('button', { name: words(locale, 'widget.messenger.send'), exact: true })
            .click()
          // A bubble is as wide as its text, so only its order counts.
          await check(
            'chat message',
            widget.locator('[data-message-id]').getByText(message, { exact: true }),
            message,
            true
          )
          if (locale === language.code) await snap(page, `rtl-${language.code}-widget-chat-english`)
        })
      }
    )
  }
})

test.describe(
  'what people wrote reads in its own order in the widget changelog',
  { tag: '@isolated' },
  () => {
    test.beforeEach(() => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
    })

    for (const language of RTL_VISITOR_LANGUAGES) {
      test(
        `${rtlTestId('LANG-RTL-5', language)} in a widget in ${language.name} an English changelog entry keeps its end marks at their ends, in the list and on its page`,
        { tag: '@core' },
        async ({ browser, playwright, baseURL, marker }) => {
          // The widget shows its changelog only with the module and the tab on.
          await withSettings(
            { feature_flags: { changelog: true }, widget_config: { 'tabs.changelog': true } },
            async () => {
              const { entry } = await seedEnglishSentences(playwright, baseURL, marker, {
                short: true,
              })
              await eachWidgetVisitor(
                browser,
                language,
                async ({ locale, page, check }, opened) => {
                  let widget = await opened({ view: 'changelog' })
                  await check(
                    'changelog title',
                    widget.locator('h3').filter({ hasText: entry.title }).first(),
                    entry.title
                  )
                  await check(
                    'changelog text',
                    widget.locator('p').filter({ hasText: entry.text }).first(),
                    entry.text
                  )

                  widget = await opened({ view: 'changelog', entryId: entry.id })
                  await check(
                    'changelog entry title',
                    widget.locator('h2').filter({ hasText: entry.title }),
                    entry.title,
                    true
                  )
                  await check(
                    'changelog entry text',
                    widget.getByText(entry.text, { exact: true }).first(),
                    entry.text
                  )
                  if (locale === language.code)
                    await snap(page, `rtl-${language.code}-widget-changelog-entry-english`)
                }
              )
            }
          )
        }
      )
    }
  }
)

async function created(res: Awaited<ReturnType<APIRequestContext['post']>>): Promise<string> {
  const text = await res.text()
  expect(res.ok(), text).toBe(true)
  return (JSON.parse(text) as { data: { id: string } }).data.id
}

test.describe(
  'what people wrote reads in its own order on the status page',
  { tag: '@isolated' },
  () => {
    const baseline = isolatedSettingsBaseline()
    test.beforeEach(async () => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
      await baseline.apply()
      // Published to everyone, whatever an earlier isolated spec left.
      await patchSettings({
        feature_flags: { statusPage: true },
        metadata: { 'statusSettings.enabled': true, 'statusSettings.audience': 'public' },
      })
    })
    test.afterEach(() => baseline.restore())

    for (const language of RTL_VISITOR_LANGUAGES) {
      test(
        `${rtlTestId('LANG-RTL-4', language)} on a status page in ${language.name} an English incident title and update keep their end marks at their ends`,
        { tag: '@core' },
        async ({ browser, playwright, baseURL, marker }) => {
          const api = await ticketApi(playwright, baseURL)
          const serviceId = await created(
            await api.post('/api/v1/status/services', { data: { name: `Service ${marker}` } })
          )
          const title = `Checkout is slow ${runWord(marker)}.`
          const body = `We are looking into it ${runWord(marker)}.`
          const incidentId = await created(
            await api.post('/api/v1/status/incidents', {
              data: {
                kind: 'incident',
                title,
                status: 'investigating',
                affectedComponents: [{ componentId: serviceId, componentStatus: 'partial_outage' }],
                body,
                notifySubscribers: false,
              },
            })
          )
          await api.dispose()
          try {
            for (const [locale, browserTag] of visitors(language)) {
              const context = await visitorContext(browser, browserTag)
              try {
                const page = await context.newPage()
                const rtl = RTL_LOCALES.has(locale)
                const check = (where: string, locator: Locator, sentence: string) =>
                  expectReadsInOrder(`${locale} status ${where}`, locator, sentence, { rtl })

                await page.goto('/status')
                await expectDocIn(page, locale)
                await check(
                  'incident title',
                  page.locator('h3').filter({ hasText: title }).first(),
                  title
                )
                await check(
                  'incident update',
                  page.locator('p').filter({ hasText: body }).first(),
                  body
                )

                await page.goto(`/status/${incidentId}`)
                await check(
                  'incident page title',
                  page.locator('h1').filter({ hasText: title }),
                  title
                )
                await check(
                  'incident page update',
                  page.locator('p').filter({ hasText: body }).first(),
                  body
                )
                if (rtl) await snap(page, `rtl-${language.code}-status-incident-english`)
              } finally {
                await context.close()
              }
            }
          } finally {
            // The REST API has no delete; later status specs expect no open records.
            const sql = supportDb()
            await sql`UPDATE status_incidents SET deleted_at = NOW() WHERE id = ${toUuid(incidentId)}`
            await sql`UPDATE status_components SET deleted_at = NOW() WHERE id = ${toUuid(serviceId)}`
          }
        }
      )
    }
  }
)
