/**
 * Every visitor place that shows text people wrote, walked in Arabic (area
 * LANG-RTL, after languages-rtl.spec.ts and languages-rtl-widget.spec.ts).
 *
 * LANG-RTL-7 (isolated): the workspace writes English names and sentences that
 * end in a mark (its own name, a board, a post status, a tag, a post, a
 * roadmap and its column, a help center collection and article, a status page
 * component and incident, a ticket type and its field, and a ticket with an
 * answer). An Arabic visitor then opens every page that shows them: the
 * feedback home, the post's page, the roadmap, the author's profile, the
 * status page and the incident's page, the help center home, collection and
 * article, the sign-in recovery page, the author's ticket in its conversation,
 * the private portal's gate, and in the widget the Help tab, a collection, an
 * article, the Feedback tab and the post. On each page every visible copy of
 * every sentence must draw its end mark after its first letter.
 *
 * The English article is shown on the Arabic help center and in the Arabic
 * widget as the fallback; its body keeps an English layout: the table's first
 * column on the left and the list read left to right, bullets first.
 *
 * Each page lists how many copies it found and how each reads, so a failing
 * run names every reversed place at once.
 *
 * Languages plan, P4.2 (right to left): the portal and widget mirror like admin.
 */
import type { FrameLocator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { signedInAs } from '../../support/tickets'
import {
  catalogue,
  expectDocIn,
  hcLanguages,
  openWidgetAt,
  snap,
  visitorContext,
} from '../../support/languages'
import { runWord } from '../../support/written-text'
import { seedWrittenEverywhere, type WrittenEverywhere } from '../../support/written-everywhere'

/** One visible copy of a sentence and how it is drawn. */
interface Copy {
  where: string
  inOrder: boolean
}

/**
 * Every visible copy of `sentence` on the page or widget: each text node that
 * holds it, with where it sits (its element and two parents) and whether its
 * last character is drawn right of its first. Screen-reader-only copies are
 * left out: they are never drawn.
 */
async function copiesOf(scope: Page | FrameLocator, sentence: string): Promise<Copy[]> {
  return scope.locator('body').evaluate((body, text) => {
    const out: { where: string; inOrder: boolean }[] = []
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const node = walker.currentNode as Text
      const at = node.data.indexOf(text)
      if (at < 0 || !node.parentElement) continue
      const parent = node.parentElement
      const style = getComputedStyle(parent)
      const box = parent.getBoundingClientRect()
      if (style.visibility === 'hidden' || box.width <= 2 || box.height <= 2) continue
      const range = document.createRange()
      const charX = (i: number) => {
        range.setStart(node, i)
        range.setEnd(node, i + 1)
        return range.getBoundingClientRect().x
      }
      const parts: string[] = []
      let el: Element | null = parent
      for (let i = 0; el && i < 3; i++, el = el.parentElement) parts.push(el.tagName.toLowerCase())
      out.push({ where: parts.join(' < '), inOrder: charX(at + text.length - 1) > charX(at) })
    }
    return out
  }, sentence)
}

/**
 * How an article body lays out `table` (two header cells) and `list` (two
 * items): whether the first header sits left of the second, and the list's
 * direction, which puts the bullets before the text on the left in English.
 */
async function bodyLayout(
  scope: Page | FrameLocator,
  table: [string, string],
  list: [string, string]
): Promise<{ firstColumnLeft: boolean | null; listDirection: string | null }> {
  return scope.locator('body').evaluate(
    (body, { table, list }) => {
      const find = (selector: string, text: string) =>
        [...body.querySelectorAll(selector)].find(
          (el) => (el.textContent ?? '').trim() === text && el.getClientRects().length > 0
        )
      const a = find('th', table[0])
      const b = find('th', table[1])
      const li = find('li', list[0])
      return {
        firstColumnLeft:
          a && b ? a.getBoundingClientRect().left < b.getBoundingClientRect().left : null,
        listDirection: li ? getComputedStyle(li).direction : null,
      }
    },
    { table, list }
  )
}

test.describe(
  'every place that shows what people wrote reads in order',
  { tag: '@isolated' },
  () => {
    test.beforeEach(() => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
    })

    test('LANG-RTL-7 an Arabic visitor reads every English name and sentence the workspace wrote with its end mark at its end', async ({
      browser,
      playwright,
      baseURL,
      marker,
    }) => {
      test.setTimeout(300_000)
      const settings = hcLanguages({ main: 'en', extra: ['ar'] })
      await withSettings(
        {
          ...settings,
          feature_flags: { helpCenter: true, statusPage: true },
          widget_config: { 'tabs.help': true, 'tabs.feedback': true },
          metadata: { 'statusSettings.enabled': true, 'statusSettings.audience': 'public' },
        },
        async () => {
          const seeded = await seedWrittenEverywhere(playwright, baseURL, runWord(marker))
          try {
            await walk(browser, seeded)
          } finally {
            await seeded.remove()
          }
        }
      )
    })
  }
)

async function walk(
  browser: Parameters<typeof visitorContext>[0],
  s: WrittenEverywhere
): Promise<void> {
  const context = await visitorContext(browser, 'ar-SA')
  const page = await context.newPage()
  const read: string[] = []
  const reversed: string[] = []
  /** Every copy of each sentence on `scope`; at least one each. */
  const check = async (
    label: string,
    scope: Page | FrameLocator,
    sentences: Record<string, string>
  ) => {
    for (const [name, sentence] of Object.entries(sentences)) {
      // Lists and cards fill in after the first paint.
      await expect
        .poll(async () => (await copiesOf(scope, sentence)).length, {
          message: `${label}: ${name} "${sentence}" is shown`,
          timeout: 20_000,
        })
        .toBeGreaterThan(0)
      const copies = await copiesOf(scope, sentence)
      for (const copy of copies) {
        const line = `${label} ${name} (${copy.where}): ${copy.inOrder ? 'in order' : 'REVERSED'}`
        read.push(line)
        if (!copy.inOrder) reversed.push(line)
      }
    }
  }
  try {
    // The portal.
    // The board picked, so its post is listed whatever else the workspace holds.
    await page.goto(`/?board=${s.board.slug}&sort=new`)
    await expectDocIn(page, 'ar')
    await check('feedback home', page, {
      workspace: s.workspace,
      board: s.board.name,
      status: s.status.name,
      tag: s.tag.name,
      title: s.post.title,
      text: s.post.text,
      author: s.author.name,
    })
    await snap(page, 'rtl-walk-ar-feedback-home')

    await page.goto(`/b/${s.board.slug}/posts/${s.post.id}`)
    await check('post page', page, {
      workspace: s.workspace,
      board: s.board.name,
      status: s.status.name,
      tag: s.tag.name,
      title: s.post.title,
      text: s.post.text,
      author: s.author.name,
    })
    await snap(page, 'rtl-walk-ar-post-page')

    await page.goto(`/roadmap?roadmap=${s.roadmap.id}`)
    await check('roadmap', page, {
      roadmap: s.roadmap.name,
      description: s.roadmap.description,
      column: s.roadmap.column,
      title: s.post.title,
    })
    await snap(page, 'rtl-walk-ar-roadmap')

    await page.goto(`/u/${s.author.principalId}`)
    await check('profile', page, {
      name: s.author.name,
      title: s.post.title,
      status: s.status.name,
    })
    await snap(page, 'rtl-walk-ar-profile')

    // The status page.
    await page.goto('/status')
    await expectDocIn(page, 'ar')
    await check('status page', page, {
      incident: s.incident.title,
      update: s.incident.body,
      component: s.component.name,
    })
    await page.goto(`/status/${s.incident.id}`)
    await check('incident page', page, {
      incident: s.incident.title,
      update: s.incident.body,
      component: s.component.name,
    })
    await snap(page, 'rtl-walk-ar-incident')

    // The help center, in Arabic over English collections and articles.
    await page.goto('/hc')
    await expectDocIn(page, 'ar')
    await check('help center home', page, {
      collection: s.collection.name,
      description: s.collection.description,
    })
    await page.goto(`/hc/ar/collections/${s.collection.urlId}-${s.collection.slug}`)
    await check('help center collection', page, {
      collection: s.collection.name,
      description: s.collection.description,
      article: s.article.title,
    })
    await snap(page, 'rtl-walk-ar-hc-collection')
    await page.goto(s.article.path('ar'))
    await check('help center article', page, {
      collection: s.collection.name,
      article: s.article.title,
      body: s.article.body,
      list: s.articleList[0],
    })
    // Soft, so the walk goes on and lists every reversed copy too.
    expect
      .soft(
        await bodyLayout(page, s.articleTable, s.articleList),
        'the English article body on the Arabic help center'
      )
      .toEqual({ firstColumnLeft: true, listDirection: 'ltr' })
    await snap(page, 'rtl-walk-ar-hc-article')

    // The sign-in recovery page, under the workspace's name.
    await page.goto('/auth/recovery')
    await expectDocIn(page, 'ar')
    await check('sign-in recovery', page, { workspace: s.workspace })

    // The widget.
    const opened = async (target: Record<string, string>) => {
      const widget = await openWidgetAt(page, target)
      await expect(widget.locator('html')).toHaveAttribute('dir', 'rtl', { timeout: 20_000 })
      return widget
    }
    let widget = await opened({ view: 'help' })
    await check('widget help', widget, {
      collection: s.collection.name,
      description: s.collection.description,
    })
    await snap(page, 'rtl-walk-ar-widget-help')
    await widget.getByRole('button', { name: s.collection.name }).first().click()
    await check('widget collection', widget, {
      collection: s.collection.name,
      description: s.collection.description,
      article: s.article.title,
    })
    widget = await opened({ articleId: s.article.slug })
    await check('widget article', widget, {
      collection: s.collection.name,
      article: s.article.title,
      body: s.article.body,
      list: s.articleList[0],
    })
    await expect.soft
      .poll(() => bodyLayout(widget, s.articleTable, s.articleList), {
        message: 'the English article body in the Arabic widget',
      })
      .toEqual({ firstColumnLeft: true, listDirection: 'ltr' })
    await snap(page, 'rtl-walk-ar-widget-article')
    widget = await opened({ view: 'feedback' })
    await check('widget feedback', widget, { board: s.board.name })
    widget = await opened({ postId: s.post.id })
    await check('widget post', widget, {
      board: s.board.name,
      status: s.status.name,
      title: s.post.title,
      text: s.post.text,
      author: s.author.name,
    })
    await snap(page, 'rtl-walk-ar-widget-post')

    // The author's ticket, in its conversation, signed in from an Arabic browser.
    const requester = await signedInAs(browser, s.authorUserId, {
      locale: 'ar-SA',
      extraHTTPHeaders: { 'Accept-Language': 'ar-SA,ar;q=0.9' },
    })
    try {
      await requester.goto(`/support/${s.ticket.conversationId}`)
      await expectDocIn(requester, 'ar')
      await check('ticket header', requester, { title: s.ticket.title })
      await requester
        .getByRole('button', { name: catalogue('ar')['portal.tickets.details.toggle'] })
        .click()
      await check('ticket details', requester, {
        type: s.ticket.typeName,
        field: s.ticket.fieldLabel,
        answer: s.ticket.answer,
      })
      await snap(requester, 'rtl-walk-ar-ticket')
    } finally {
      await requester.context().close()
    }

    // The private portal's gate names the workspace.
    await withSettings({ portal_config: { 'access.visibility': 'private' } }, async () => {
      const gate = await context.newPage()
      await gate.goto('/')
      await check('private portal gate', gate, { workspace: s.workspace })
      await snap(gate, 'rtl-walk-ar-gate')
    })
  } finally {
    await context.close()
    // The whole walk, for the run's log: every copy measured and how it read.
    console.log(`LANG-RTL-7 read ${read.length} copies:\n${read.join('\n')}`)
  }
  expect(reversed, 'copies drawn with their end mark at the start').toEqual([])
}
