/**
 * Every visitor page, scanned in Arabic for text the workspace wrote (area
 * LANG-RTL, after languages-rtl.spec.ts and languages-rtl-widget.spec.ts).
 *
 * LANG-RTL-7 (isolated): the workspace writes an English sentence ending in a
 * mark, holding one marker word, into every record and settings field a
 * visitor sees (seedWrittenEverywhere and writtenSettings). An Arabic visitor
 * then opens every portal, status page, help center and widget page that can
 * show them, and on each page every visible text holding the marker, wherever
 * it sits, must draw its end mark after its first letter. Every seeded field
 * must turn up on some page, so a field that stops being shown fails too.
 * And no Arabic line may be laid out left to right because an English name it
 * holds, not isolated, comes first.
 *
 * The English article is shown on the Arabic help center and in the Arabic
 * widget as the fallback; its body keeps an English layout: the table's first
 * column on the left, and each line and list item starting on the left with
 * its bullet beside it.
 *
 * The rating page a closed conversation's email links to lays out in Arabic
 * and names the workspace in order too.
 *
 * Each page lists every copy it found and how each reads, so a failing run
 * names every reversed place at once.
 *
 * Languages plan, P4.2 (right to left): the portal and widget mirror like admin.
 *
 * Each test runs once per right-to-left visitor language
 * (RTL_VISITOR_LANGUAGES in support/languages.ts): Arabic keeps the bare test
 * id, the others add their code (LANG-RTL-1-he).
 */
import type { FrameLocator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { clickUntilVisible, signedInAs } from '../../support/tickets'
import {
  catalogue,
  expectDocIn,
  hcLanguages,
  openWidgetAt,
  rtlTestId,
  RTL_VISITOR_LANGUAGES,
  snap,
  visitorContext,
  words,
  type RtlVisitorLanguage,
} from '../../support/languages'
import { runWord } from '../../support/written-text'
import {
  seedWrittenEverywhere,
  writtenSettings,
  type WrittenEverywhere,
} from '../../support/written-everywhere'
import { bodyLayout, latinLedRtl, scanWritten } from '../../support/written-scan'
import { mintCsatToken } from '../../support/sla-csat'
import { supportDb } from '../../support/db'
import { toUuid } from '@quackback/ids'

/** The English body's layout on an Arabic page. */
const ENGLISH_BODY = {
  firstColumnLeft: true,
  listDirection: 'ltr',
  paragraphAtLeft: true,
  listTextAtLeft: true,
}

test.describe(
  'every place that shows what people wrote reads in order',
  { tag: '@isolated' },
  () => {
    test.beforeEach(() => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
    })

    for (const language of RTL_VISITOR_LANGUAGES) {
      test(`${rtlTestId('LANG-RTL-7', language)} a visitor reading ${language.name} reads every English text the workspace wrote with its end mark at its end`, async ({
        browser,
        playwright,
        baseURL,
        marker,
      }) => {
        test.setTimeout(360_000)
        const word = runWord(marker)
        const settings = hcLanguages({ main: 'en', extra: [language.code] })
        const written = writtenSettings(word, language.code)
        await withSettings(
          {
            ...settings,
            feature_flags: { helpCenter: true, statusPage: true },
            help_center_config: {
              ...settings.help_center_config,
              ...written.patch.help_center_config,
            },
            portal_config: written.patch.portal_config,
            widget_config: {
              'tabs.help': true,
              'tabs.feedback': true,
              ...written.patch.widget_config,
            },
            metadata: {
              'statusSettings.enabled': true,
              'statusSettings.audience': 'public',
              ...written.patch.metadata,
            },
          },
          async () => {
            const seeded = await seedWrittenEverywhere(playwright, baseURL, word)
            try {
              await walk(browser, language, word, seeded, written.text)
            } finally {
              await seeded.remove()
            }
          }
        )
      })
    }
  }
)

async function walk(
  browser: Parameters<typeof visitorContext>[0],
  language: RtlVisitorLanguage,
  word: string,
  s: WrittenEverywhere,
  t: ReturnType<typeof writtenSettings>['text']
): Promise<void> {
  // Every seeded field, each of which must turn up on some page.
  const fields: Record<string, string> = {
    workspace: s.workspace,
    board: s.board.name,
    status: s.status.name,
    tag: s.tag.name,
    'post title': s.post.title,
    'post text': s.post.text,
    author: s.author.name,
    roadmap: s.roadmap.name,
    'roadmap description': s.roadmap.description,
    'roadmap column': s.roadmap.column,
    collection: s.collection.name,
    'collection description': s.collection.description,
    article: s.article.title,
    'article body': s.article.body,
    'article list': s.articleList[0],
    component: s.component.name,
    incident: s.incident.title,
    'incident update': s.incident.body,
    'ticket title': s.ticket.title,
    'ticket type': s.ticket.typeName,
    'ticket field': s.ticket.fieldLabel,
    'ticket answer': s.ticket.answer,
    'changelog title': s.changelog.title,
    'changelog body': s.changelog.body,
    'changelog category': s.changelog.category,
    assistant: s.assistant,
    'board field': s.boardField,
    comment: s.comment,
    'team reply': s.teamReply,
    'team member': s.teamMember,
    'component description': s.component.description,
    ...Object.fromEntries(Object.entries(t)),
  }
  const context = await visitorContext(browser, language.tag)
  const page = await context.newPage()
  const read: string[] = []
  const reversed: string[] = []
  const seen = new Set<string>()
  // Arabic lines laid out left to right because an English name opens them.
  const leftToRight: string[] = []
  /**
   * Wait for `ready` (texts that show the page has filled in), then measure
   * every visible text on `scope` holding the marker word.
   */
  const scan = async (label: string, scope: Page | FrameLocator, ready: string[]) => {
    for (const text of ready) {
      await expect
        .poll(async () => (await scanWritten(scope, word)).some((c) => c.text.includes(text)), {
          message: `${label}: "${text}" is shown`,
          timeout: 20_000,
        })
        .toBe(true)
    }
    for (const line of await latinLedRtl(scope)) leftToRight.push(`${label} ${line}`)
    for (const copy of await scanWritten(scope, word)) {
      const line = `${label} "${copy.text}" (${copy.where}): ${copy.inOrder ? 'in order' : 'REVERSED'}`
      read.push(line)
      if (!copy.inOrder) reversed.push(line)
      for (const [name, text] of Object.entries(fields))
        if (copy.text.includes(text)) seen.add(name)
    }
  }
  try {
    // The portal.
    // The board picked, so its post is listed whatever else the workspace holds.
    await page.goto(`/?board=${s.board.slug}&sort=new`)
    await expectDocIn(page, language.code)
    await scan('feedback home', page, [s.post.title, s.tag.name, t.welcomeCard])
    await snap(page, `rtl-walk-${language.code}-feedback-home`)
    // The new-post form asks the board's own field.
    const title = page.getByRole('textbox', {
      name: catalogue(language.code)['portal.feedback.header.titleLabel'],
    })
    await clickUntilVisible(title, page.locator('.tiptap[contenteditable="true"]').first())
    await scan('new post form', page, [s.boardField])
    await snap(page, `rtl-walk-${language.code}-new-post`)

    await page.goto(`/b/${s.board.slug}/posts/${s.post.id}`)
    await scan('post page', page, [
      s.post.title,
      s.post.text,
      s.author.name,
      s.comment,
      s.teamReply,
      s.teamMember,
    ])
    await snap(page, `rtl-walk-${language.code}-post-page`)

    await page.goto(`/roadmap?roadmap=${s.roadmap.id}`)
    await scan('roadmap', page, [s.roadmap.column, s.post.title])
    await snap(page, `rtl-walk-${language.code}-roadmap`)

    await page.goto(`/u/${s.author.principalId}`)
    await scan('profile', page, [s.author.name, s.post.title])
    await snap(page, `rtl-walk-${language.code}-profile`)

    await page.goto('/changelog')
    await scan('changelog', page, [s.changelog.title, s.changelog.body])
    await snap(page, `rtl-walk-${language.code}-changelog`)
    await page.goto(`/changelog/${s.changelog.id}`)
    await scan('changelog entry', page, [s.changelog.title, s.changelog.body])

    // The status page.
    await page.goto('/status')
    await expectDocIn(page, language.code)
    await scan('status page', page, [s.incident.title, s.component.name, t.statusDescription])
    await snap(page, `rtl-walk-${language.code}-status`)
    // A component's description shows in its tooltip.
    await page.getByRole('button', { name: s.component.description }).hover()
    await scan('status component tooltip', page, [s.component.description])
    await page.goto(`/status/${s.incident.id}`)
    await scan('incident page', page, [s.incident.title, s.incident.body])
    await snap(page, `rtl-walk-${language.code}-incident`)

    // The help center, in Arabic over English collections and articles.
    await page.goto('/hc')
    await expectDocIn(page, language.code)
    await scan('help center home', page, [s.collection.name, t.hcTitle])
    await snap(page, `rtl-walk-${language.code}-hc-home`)
    await page.goto(`/hc/${language.code}/collections/${s.collection.urlId}-${s.collection.slug}`)
    await scan('help center collection', page, [s.collection.name, s.article.title])
    await snap(page, `rtl-walk-${language.code}-hc-collection`)
    await page.goto(s.article.path(language.code))
    await scan('help center article', page, [s.article.title, s.article.body])
    // Soft, so the walk goes on and lists every reversed copy too.
    expect
      .soft(
        await bodyLayout(page, s.article.body, s.articleTable, s.articleList[0]),
        'the English article body on the Arabic help center'
      )
      .toEqual(ENGLISH_BODY)
    await snap(page, `rtl-walk-${language.code}-hc-article`)

    // The sign-in recovery page, under the workspace's name.
    await page.goto('/auth/recovery')
    await expectDocIn(page, language.code)
    await scan('sign-in recovery', page, [s.workspace])
    await snap(page, `rtl-walk-${language.code}-recovery`)

    // The widget.
    const opened = async (target: Record<string, string>) => {
      const widget = await openWidgetAt(page, target)
      await expect(widget.locator('html')).toHaveAttribute('dir', 'rtl', { timeout: 20_000 })
      return widget
    }
    let widget = await opened({ view: 'home' })
    await scan('widget home', widget, [t.widgetGreeting, t.cardTitle])
    await snap(page, `rtl-walk-${language.code}-widget-home`)
    widget = await opened({ view: 'help' })
    await scan('widget help', widget, [s.collection.name])
    await snap(page, `rtl-walk-${language.code}-widget-help`)
    await widget.getByRole('button', { name: s.collection.name }).first().click()
    await scan('widget collection', widget, [s.article.title])
    widget = await opened({ articleId: s.article.slug })
    await scan('widget article', widget, [s.article.title, s.article.body])
    await expect.soft
      .poll(() => bodyLayout(widget, s.article.body, s.articleTable, s.articleList[0]), {
        message: 'the English article body in the Arabic widget',
      })
      .toEqual(ENGLISH_BODY)
    await snap(page, `rtl-walk-${language.code}-widget-article`)
    widget = await opened({ view: 'feedback' })
    await scan('widget feedback', widget, [s.board.name])
    widget = await opened({ postId: s.post.id })
    await scan('widget post', widget, [s.post.title, s.post.text])
    await snap(page, `rtl-walk-${language.code}-widget-post`)
    widget = await opened({ view: 'changelog' })
    await scan('widget changelog', widget, [s.changelog.title])
    await snap(page, `rtl-walk-${language.code}-widget-changelog`)
    widget = await opened({ view: 'chat' })
    await scan('widget chat', widget, [t.welcomeMessage])
    await snap(page, `rtl-walk-${language.code}-widget-chat`)

    // The author's ticket, in its conversation, signed in from an Arabic browser.
    const requester = await signedInAs(browser, s.authorUserId, {
      locale: language.tag,
      extraHTTPHeaders: { 'Accept-Language': `${language.tag},${language.code};q=0.9` },
    })
    try {
      await requester.goto(`/support/${s.ticket.conversationId}`)
      await expectDocIn(requester, language.code)
      await scan('ticket header', requester, [s.ticket.title])
      await requester
        .getByRole('button', { name: catalogue(language.code)['portal.tickets.details.toggle'] })
        .click()
      await scan('ticket details', requester, [s.ticket.typeName, s.ticket.answer])
      await snap(requester, `rtl-walk-${language.code}-ticket`)
    } finally {
      await requester.context().close()
    }

    // The rating page a closed conversation's email links to names the
    // workspace in its header and its question, and lays out in Arabic.
    await supportDb()`UPDATE conversations SET status = 'closed'
      WHERE id = ${toUuid(s.ticket.conversationId as `conversation_${string}`)}`
    await page.goto(
      `/csat?token=${encodeURIComponent(mintCsatToken(s.ticket.conversationId, s.author.principalId))}`
    )
    await expectDocIn(page, language.code)
    await expect(page.locator('main[data-visitor]')).toBeVisible()
    await scan('rating page', page, [s.workspace])
    expect
      .soft(
        (await scanWritten(page, word)).filter((c) => c.text.includes(s.workspace)).length,
        'the rating page names the workspace in its header and its question'
      )
      .toBeGreaterThanOrEqual(2)
    await snap(page, `rtl-walk-${language.code}-csat`)

    // The private portal's gate names the workspace.
    await withSettings({ portal_config: { 'access.visibility': 'private' } }, async () => {
      const gate = await context.newPage()
      await gate.goto('/')
      // The gate loads its Arabic words on the client: until then it shows
      // the English ones, which are not the case measured here.
      await expect(
        gate
          .getByText(
            words(language.code, 'portal.auth.private.loginTitle').split('{workspace}')[0].trim()
          )
          .first()
      ).toBeVisible({ timeout: 20_000 })
      await scan('private portal gate', gate, [s.workspace])
      await snap(gate, `rtl-walk-${language.code}-gate`)
    })
  } finally {
    await context.close()
    // The whole walk, for the run's log: every copy measured and how it read.
    console.log(`LANG-RTL-7 read ${read.length} copies:\n${read.join('\n')}`)
  }
  expect
    .soft(
      Object.keys(fields).filter((name) => !seen.has(name)),
      'seeded fields no page showed'
    )
    .toEqual([])
  expect.soft(leftToRight, 'Arabic lines that an English name lays out left to right').toEqual([])
  expect(reversed, 'copies drawn with their end mark at the start').toEqual([])
}
