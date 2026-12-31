/**
 * What a visitor types reads in its own direction (area LANG-RTL, after
 * languages-rtl-walk.spec.ts).
 *
 * LANG-RTL-8: on an Arabic portal and in an Arabic widget, the new post's
 * title field is right to left while it shows its Arabic placeholder, and
 * left to right once an English title is typed; an English sentence typed
 * into its details keeps its end mark at its end and starts on the left.
 *
 * LANG-RTL-11 (isolated): on Arabic pages, an English subject and details
 * typed into a conversation's ticket form, an English reason typed into a
 * help center article's feedback box and an English comment typed on the
 * rating page each read left to right, and each field is right to left while
 * it shows its Arabic placeholder.
 *
 * LANG-RTL-9: a signed-in customer on an Arabic portal types English into
 * the post page's comment form, edits that comment, and edits their own post
 * (its title field and details), then replies in English from the Arabic
 * widget's post page. Each sentence keeps its end mark at its end and starts
 * on the left; the post title field is right to left while empty and left to
 * right once an English title is typed.
 *
 * Languages plan, P4.2 (right to left): the portal and widget mirror like admin.
 *
 * Each test runs once per right-to-left visitor language
 * (RTL_VISITOR_LANGUAGES in support/languages.ts): Arabic keeps the bare test
 * id, the others add their code (LANG-RTL-1-he).
 */
import type { FrameLocator, Locator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { waitForHydration } from '../../utils/helpers'
import {
  expectDocIn,
  hcLanguages,
  openWidgetAt,
  rtlTestId,
  RTL_VISITOR_LANGUAGES,
  seedArticle,
  seedCollection,
  snap,
  visitorContext,
  words,
} from '../../support/languages'
import { toUuid } from '@quackback/ids'
import { supportDb } from '../../support/db'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { mintCsatToken } from '../../support/sla-csat'
import { clickUntilVisible, signedInAs, ticketApi } from '../../support/tickets'
import {
  enableTicketSurfaces,
  mintCustomer,
  mintSessionToken,
  seedBlockMessage,
  visitorSend,
} from '../../support/widget-portal'
import { expectReadsInOrder, runWord } from '../../support/written-text'

const direction = (field: Locator) => field.evaluate((node) => getComputedStyle(node).direction)

/** Type `sentence` at the end of `editor` and check it reads in order from the left. */
async function typeSentence(where: string, editor: Locator, sentence: string): Promise<void> {
  await expect(editor, `${where} editor`).toBeVisible({ timeout: 20_000 })
  await editor.click()
  await editor.press('End')
  await editor.press('Enter')
  await editor.pressSequentially(sentence)
  await expectReadsInOrder(where, editor.getByText(sentence), sentence, { rtl: false })
}

/**
 * The title field reads with the page while empty and in its own direction
 * once typed; then an English sentence in the details reads in order.
 */
async function typeEnglish(
  where: string,
  scope: Page | FrameLocator,
  title: Locator,
  word: string
): Promise<void> {
  await expect(title, `${where} title field`).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => direction(title), { message: `${where}: an empty title` }).toBe('rtl')
  await title.fill(`Dark mode ${word}?`)
  expect(await direction(title), `${where}: an English title`).toBe('ltr')

  const details = scope.locator('.tiptap[contenteditable="true"]').first()
  await expect(details, `${where} details`).toBeVisible({ timeout: 20_000 })
  const sentence = `Would pay extra ${word}.`
  await details.click()
  await details.pressSequentially(sentence)
  // In order, and starting on its own side (the left), like the title.
  await expectReadsInOrder(`${where} details`, details.getByText(sentence), sentence, {
    rtl: false,
  })
}

test.describe('what a visitor types reads in its own direction', () => {
  for (const language of RTL_VISITOR_LANGUAGES) {
    test(
      `${rtlTestId('LANG-RTL-8', language)} in ${language.name}, an English title and details typed into a new post read left to right`,
      { tag: '@core' },
      async ({ browser, marker }) => {
        const word = runWord(marker)
        const context = await visitorContext(browser, language.tag)
        try {
          const page = await context.newPage()
          await page.goto('/')
          await expectDocIn(page, language.code)
          const title = page.getByRole('textbox', {
            name: words(language.code, 'portal.feedback.header.titleLabel'),
          })
          // The header is server rendered: focus opens it once it has hydrated.
          await clickUntilVisible(title, page.locator('.tiptap[contenteditable="true"]').first())
          await typeEnglish('portal', page, title, word)
          await snap(page, `rtl-${language.code}-portal-compose-english`)

          const widget = await openWidgetAt(page, { view: 'feedback' })
          await expect(widget.locator('html')).toHaveAttribute('dir', 'rtl', { timeout: 20_000 })
          const widgetTitle = widget.getByRole('textbox', {
            name: words(language.code, 'widget.home.input.label'),
          })
          // The widget opens its details once a title is typed.
          await widgetTitle.click({ timeout: 20_000 })
          await typeEnglish('widget', widget, widgetTitle, word)
          await snap(page, `rtl-${language.code}-widget-compose-english`)
        } finally {
          await context.close()
        }
      }
    )
  }
})

test.describe('what a visitor types into comments and edits reads in its own direction', () => {
  for (const language of RTL_VISITOR_LANGUAGES) {
    test(
      `${rtlTestId('LANG-RTL-9', language)} in ${language.name}, English typed into a comment, a comment edit, a post edit and a widget reply reads left to right`,
      { tag: '@core' },
      async ({ browser, playwright, baseURL, marker }) => {
        test.setTimeout(120_000)
        const word = runWord(marker)
        const api = await ticketApi(playwright, baseURL)
        const created = async (path: string, data: Record<string, unknown>) => {
          const res = await api.post(path, { data })
          const text = await res.text()
          expect(res.ok(), `${path}: ${text}`).toBe(true)
          return (JSON.parse(text) as { data: { id: string } }).data.id
        }
        const slug = `fields-${word}`
        const boardId = await created('/api/v1/boards', { name: `Fields ${word}`, slug })
        const postId = await created('/api/v1/posts', {
          boardId,
          title: `Typed ${word}`,
          content: `Typed ${word}`,
        })
        const author = await mintCustomer({ email: `typist-${word}@customers.example` })
        await supportDb()`UPDATE posts SET principal_id = ${author.principalUuid}
        WHERE id = ${toUuid(postId as `post_${string}`)}`
        const page = await signedInAs(browser, author.userId, {
          locale: language.tag,
          extraHTTPHeaders: { 'Accept-Language': `${language.tag},${language.code};q=0.9` },
        })
        const editor = page.locator('.tiptap[contenteditable="true"]')
        try {
          await page.goto(`/b/${slug}/posts/${postId}`)
          await expectDocIn(page, language.code)

          // The comment form, then the comment it posts, edited.
          const standIn = page.getByRole('textbox', {
            name: words(language.code, 'portal.commentForm.placeholder'),
          })
          await clickUntilVisible(standIn, editor.first())
          const comment = `Works for me ${word}.`
          await typeSentence('portal comment form', editor.first(), comment)
          await snap(page, `rtl-${language.code}-portal-comment-english`)
          await page
            .getByRole('button', { name: words(language.code, 'portal.commentForm.submit') })
            .click()
          await expect(page.locator('.tiptap').getByText(comment)).toHaveCount(0, {
            timeout: 20_000,
          })
          await page
            .getByRole('button', {
              name: words(language.code, 'portal.commentThread.edit'),
              exact: true,
            })
            .first()
            .click()
          await typeSentence('portal comment edit', editor.first(), `Edited ${word}.`)
          await snap(page, `rtl-${language.code}-portal-comment-edit-english`)
          await page.keyboard.press('Escape')

          // The author's own post, edited: its title field and its details.
          await page.reload()
          await expectDocIn(page, language.code)
          await clickUntilVisible(
            page.getByRole('button', {
              name: words(language.code, 'portal.postDetail.postActions.ariaLabel'),
            }),
            page.getByRole('menuitem', {
              name: words(language.code, 'portal.postDetail.postActions.edit'),
            })
          )
          await page
            .getByRole('menuitem', {
              name: words(language.code, 'portal.postDetail.postActions.edit'),
            })
            .click()
          const title = page.getByRole('textbox', {
            name: words(language.code, 'portal.postDetail.edit.titleLabel'),
          })
          await expect(title).toBeVisible({ timeout: 20_000 })
          await title.fill('')
          expect(await direction(title), 'post edit: an empty title').toBe('rtl')
          await title.fill(`Dark mode ${word}?`)
          expect(await direction(title), 'post edit: an English title').toBe('ltr')
          await typeSentence('portal post edit details', editor.first(), `Would pay extra ${word}.`)
          await snap(page, `rtl-${language.code}-portal-post-edit-english`)

          // The widget's reply form under that comment, as the same customer.
          const widget = await openWidgetAt(page, { postId })
          await expect(widget.locator('html')).toHaveAttribute('dir', 'rtl', { timeout: 20_000 })
          const reply = widget
            .getByTestId('widget-reply-editor')
            .locator('.tiptap[contenteditable="true"]')
          await clickUntilVisible(
            widget
              .getByRole('button', {
                name: words(language.code, 'widget.commentList.reply'),
                exact: true,
              })
              .first(),
            reply
          )
          await typeSentence('widget reply form', reply, `Same here ${word}.`)
          await snap(page, `rtl-${language.code}-widget-comment-english`)
        } finally {
          await page.context().close()
          await api.delete(`/api/v1/posts/${postId}`)
          await api.delete(`/api/v1/boards/${boardId}`)
          await api.dispose()
        }
      }
    )
  }
})

/**
 * A plain field reads with the page (right to left) while it shows its Arabic
 * placeholder, and left to right once English is typed into it.
 */
async function typeIntoField(where: string, field: Locator, text: string): Promise<void> {
  await expect(field, `${where} field`).toBeVisible({ timeout: 20_000 })
  await expect.poll(() => direction(field), { message: `${where}: empty` }).toBe('rtl')
  await field.fill(text)
  expect(await direction(field), `${where}: English typed`).toBe('ltr')
}

test.describe('what a visitor types into forms reads in its own direction', () => {
  for (const language of RTL_VISITOR_LANGUAGES) {
    test(
      `${rtlTestId('LANG-RTL-11', language)} in ${language.name}, English typed into a ticket form, article feedback and a rating comment reads left to right`,
      { tag: '@isolated' },
      async ({ browser, request, marker }) => {
        test.skip(!ISOLATED, ISOLATED_SKIP)
        test.setTimeout(120_000)
        const word = runWord(marker)
        await enableTicketSurfaces()
        const customer = await mintCustomer({ email: `forms-${word}@customers.example` })
        const { conversation } = await visitorSend(
          request,
          await mintSessionToken(customer.userUuid),
          `Forms ${word}`
        )
        await seedBlockMessage(conversation.id, `Tell us more ${word}`, { kind: 'ticketForm' })
        await withSettings(hcLanguages({ main: language.code }), async () => {
          const collection = await seedCollection({
            name: `${language.words.billing} ${word}`,
            locale: language.code,
          })
          const article = await seedArticle(collection, {
            title: `${language.words.accessKeys} ${word}`,
            body: `${language.words.createKey} ${word}.`,
            locale: language.code,
          })
          const page = await signedInAs(browser, customer.userId, {
            locale: language.tag,
            extraHTTPHeaders: { 'Accept-Language': `${language.tag},${language.code};q=0.9` },
          })
          try {
            // The ticket form a conversation offers.
            await page.goto(`/support/${conversation.id}`)
            await expectDocIn(page, language.code)
            await typeIntoField(
              'ticket form subject',
              page.getByLabel(words(language.code, 'widget.tickets.new.subject')),
              `Lost my invoices ${word}?`
            )
            await typeIntoField(
              'ticket form details',
              page.getByLabel(words(language.code, 'widget.tickets.new.details')),
              `All of them since Tuesday ${word}.`
            )
            await snap(page, `e2e-${language.code}-ticket-form-english`)

            // The feedback box under a help center article, after a "No".
            await page.goto(article.path(language.code))
            await expectDocIn(page, language.code)
            await page
              .getByRole('button', {
                name: words(language.code, 'portal.hc.articleFeedback.no'),
                exact: true,
              })
              .click()
            await typeIntoField(
              'article feedback reason',
              page.getByLabel(words(language.code, 'portal.hc.articleFeedback.reasonPrompt')),
              `I wanted the old keys ${word}.`
            )
            await snap(page, `e2e-${language.code}-article-feedback-english`)

            // The rating page, once the conversation is closed and rated.
            await supportDb()`UPDATE conversations SET status = 'closed'
            WHERE id = ${toUuid(conversation.id as `conversation_${string}`)}`
            const token = mintCsatToken(conversation.id, customer.principalId)
            await page.goto(`/csat?token=${encodeURIComponent(token)}&rating=4`)
            await expectDocIn(page, language.code)
            // Before hydration the rating form does a read-only GET, leaving the comment field closed.
            const sendButton = page.getByRole('button', {
              name: words(language.code, 'ratingPage.send'),
            })
            await waitForHydration(sendButton)
            await sendButton.click()
            await typeIntoField(
              'rating comment',
              page.getByLabel(words(language.code, 'ratingPage.commentLabel')),
              `Quick and kind ${word}.`
            )
            await snap(page, `e2e-${language.code}-csat-comment-english`)
          } finally {
            await page.context().close()
            await supportDb()`DELETE FROM kb_articles WHERE id = ${article.uuid}`
            await supportDb()`DELETE FROM kb_categories WHERE id = ${collection.uuid}`
          }
        })
      }
    )
  }
})
