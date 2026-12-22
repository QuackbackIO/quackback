/**
 * Feedback in the widget: search, submitting and voting, the refusals the
 * widget shows, and the user menu counts.
 *
 * The widget server functions take any session token as their Bearer, so the
 * api journeys run in the shared shards; the browser journeys need the widget
 * switched on (off on a fresh workspace) and run in product-isolated.
 *
 * Journeys: FBP-W-03 FBP-W-05 FBP-W-07 FBP-W-12 FBP-W-13 FBP-W-14 FBP-W-15 FBP-W-16 FBP-W-17 FBP-W-17b FBP-W-17c FBP-W-17d FBP-W-18 FBP-W-18b FBP-W-18c FBP-W-18d FBP-W-18e FBP-W-18f FBP-W-18g
 */
import type { FrameLocator, Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { SUPPORT_FLAGS_ON, WIDGET_BASELINE, withSettings } from '../../support/isolated-settings'
import { openWidgetAt } from '../../support/languages'
import {
  conversationWithMessage,
  mintCustomer,
  mintSessionToken,
  openWidget,
  openWidgetThread,
  seedBlockMessage,
  signSsoToken,
  visitorType,
  widgetSecret,
  widgetTab,
} from '../../support/widget-portal'
import {
  createBoard,
  fbFn,
  ipFor,
  portalCustomer,
  postByTitle,
  randomUUID,
  seedComment,
  seedPost,
  seedVotes,
  wordFor,
  type TestBoard,
} from '../../product/feedback-portal'

const WIDGET_ON = { widget_config: { enabled: true, 'tabs.feedback': true } }

/** A fresh customer with a widget Bearer token. */
async function widgetCustomer(marker: string, suffix = 'w') {
  const customer = await mintCustomer({ email: `${marker}-${suffix}@customers.example` })
  return { ...customer, bearer: await mintSessionToken(customer.userUuid) }
}

interface Stats {
  ideas: number
  votes: number
  comments: number
}

test.describe('widget feedback', () => {
  test(
    'FBP-W-03 widget search finds posts by keyword, scoped to what the caller may see',
    { tag: '@core' },
    async ({ request, marker }) => {
      const word = wordFor(marker)
      const open = await createBoard(marker, { suffix: 'open' })
      const team = await createBoard(marker, { suffix: 'team', access: { view: 'team' } })
      const visible = await seedPost(open, { title: `${word} keyboard shortcuts` })
      await seedPost(team, { title: `${word} keyboard team` })
      await seedPost(open, { title: `${word} keyboard held`, moderationState: 'pending' })
      const res = await request.get(`/api/widget/search?q=${word}&limit=20`, {
        headers: { 'x-e2e-client-ip': ipFor(marker) },
      })
      expect(res.status()).toBe(200)
      const body = (await res.json()) as { data: { posts: Array<{ id: string }> } }
      expect(body.data.posts.map((p) => p.id)).toEqual([visible.id])
      // An empty query answers no posts.
      const empty = await request.get('/api/widget/search?q=', {
        headers: { 'x-e2e-client-ip': ipFor(marker) },
      })
      expect(((await empty.json()) as { data: { posts: unknown[] } }).data.posts).toEqual([])
    }
  )

  test(
    'FBP-W-07 widget submit: a read-only board refuses, a holding board takes the post as pending',
    { tag: '@core' },
    async ({ request, marker }) => {
      const readOnly = await createBoard(marker, { suffix: 'ro', readOnly: true })
      const holding = await createBoard(marker, {
        suffix: 'hold',
        access: { moderation: { signedPosts: 'on' } },
      })
      const w = await widgetCustomer(marker)
      const refused = await fbFn(
        request,
        'widgetPosts',
        'widgetCreatePublicPostFn',
        { boardId: readOnly.id, title: `${marker} ro` },
        { bearer: w.bearer }
      )
      expect(refused.error).toMatchObject({ code: 'BOARD_READ_ONLY' })
      const held = await fbFn<{ id: string }>(
        request,
        'widgetPosts',
        'widgetCreatePublicPostFn',
        { boardId: holding.id, title: `${marker} held` },
        { bearer: w.bearer }
      )
      expect(held.error).toBeUndefined()
      expect(await postByTitle(holding, `${marker} held`)).toMatchObject({
        moderation_state: 'pending',
        principal_id: w.principalUuid,
      })
      // Without a session the widget cannot post.
      const none = await fbFn(request, 'widgetPosts', 'widgetCreatePublicPostFn', {
        boardId: holding.id,
        title: `${marker} nobody`,
      })
      expect(none.error).toBeDefined()
    }
  )

  test(
    'FBP-W-17b repeated vote choices from one customer apply once and legacy requests still toggle',
    { tag: '@nightly' },
    async ({ request, marker }) => {
      const board = await createBoard(marker)
      const post = await seedPost(board, { title: marker + ' vote requests' })
      const { bearer } = await widgetCustomer(marker)
      async function send(desiredVoted?: boolean) {
        const result = await fbFn<{ voted: boolean; voteCount: number }>(
          request,
          'widgetPosts',
          'widgetToggleVoteFn',
          { postId: post.id, ...(desiredVoted === undefined ? {} : { desiredVoted }) },
          { bearer }
        )
        expect(result.error).toBeUndefined()
        return result.value
      }
      for (const voted of [true, false]) {
        const expected = { voted, voteCount: Number(voted) }
        for (const value of await Promise.all([send(voted), send(voted), send(voted)]))
          expect(value).toEqual(expected)
        expect(await send(voted)).toEqual(expected)
        const rows =
          await supportDb()`SELECT vote_count, (SELECT count(*)::int FROM post_votes WHERE post_id=${post.uuid}) AS votes FROM posts WHERE id=${post.uuid}`
        expect(rows[0]).toMatchObject({ vote_count: Number(voted), votes: Number(voted) })
      }
      expect(await send()).toEqual({ voted: true, voteCount: 1 })
      expect(await send()).toEqual({ voted: false, voteCount: 0 })
    }
  )

  test(
    'FBP-W-12 the widget user menu counts the person posts, votes and comments',
    { tag: '@nightly' },
    async ({ request, marker }) => {
      const board = await createBoard(marker)
      const w = await widgetCustomer(marker)
      const mine = await seedPost(board, {
        title: `${marker} mine`,
        authorPrincipalUuid: w.principalUuid,
      })
      const other = await seedPost(board, { title: `${marker} other` })
      await seedVotes(mine, [w.principalUuid])
      await seedVotes(other, [w.principalUuid])
      await seedComment(other, { content: 'nice', principalUuid: w.principalUuid })
      const stats = await fbFn<Stats>(request, 'widgetUser', 'widgetGetUserStatsFn', undefined, {
        bearer: w.bearer,
      })
      expect(stats.value).toEqual({ ideas: 1, votes: 2, comments: 1 })
    }
  )

  test(
    'FBP-W-12 the widget counts agree with the public profile: no held posts, no votes on deleted posts',
    {
      tag: '@nightly',
    },
    async ({ request, marker }) => {
      const board = await createBoard(marker)
      const w = await widgetCustomer(marker)
      await seedPost(board, { title: `${marker} live`, authorPrincipalUuid: w.principalUuid })
      await seedPost(board, {
        title: `${marker} held`,
        authorPrincipalUuid: w.principalUuid,
        moderationState: 'pending',
      })
      const gone = await seedPost(board, { title: `${marker} gone` })
      await seedVotes(gone, [w.principalUuid])
      await supportDb()`UPDATE posts SET deleted_at = now() WHERE id = ${gone.uuid}`
      const stats = await fbFn<Stats>(request, 'widgetUser', 'widgetGetUserStatsFn', undefined, {
        bearer: w.bearer,
      })
      expect(stats.value).toMatchObject({ ideas: 1, votes: 0 })
    }
  )

  test.describe('the widget in a browser', () => {
    test.beforeEach(() => {
      test.skip(!ISOLATED, ISOLATED_SKIP)
    })

    /** Open the widget identified as a fresh customer, on its Feedback home. */
    async function identifiedWidget(page: Page, marker: string) {
      const email = `${marker}-id@customers.example`
      const ssoToken = signSsoToken(
        { id: email, email, name: 'Wid Get' },
        await widgetSecret(page.request)
      )
      const widget = await openWidget(page, { ssoToken })
      return { widget, email }
    }

    /** Type a post into the widget composer on `board` and submit it. */
    async function submitInWidget(widget: FrameLocator, board: TestBoard, title: string) {
      const box = widget.getByRole('textbox', { name: 'Feedback title' })
      await box.click()
      await box.fill(title)
      const picker = widget.getByRole('combobox').first()
      await picker.click()
      await widget.getByRole('option', { name: board.name }).click()
      await widget.getByRole('button', { name: 'Post', exact: true }).click()
    }

    type WidgetAsset =
      | 'widget-post-detail'
      | 'widget-home-animated'
      | 'post-attachments'
      | 'use-widget-image-upload'
      | 'rich-text-editor'
    async function blockWidgetDownload(page: Page, asset: WidgetAsset, postId: string) {
      // Keep preloads and the view itself offline until the visitor can retry.
      let offline = true
      let failed = 0
      let retried = 0
      const extension = asset === 'rich-text-editor' ? 'css' : 'js'
      await page.route(new RegExp(`/assets/${asset}-[\\w-]+\\.${extension}$`), (route) => {
        if (offline) {
          failed++
          return route.fulfill({ status: 503, body: '' })
        }
        retried++
        return route.continue()
      })
      const widget = await openWidgetAt(page, { postId })
      const retry = widget.getByRole('button', { name: 'Try again' })
      await expect(retry).toBeVisible({ timeout: 15_000 })
      expect(failed).toBeGreaterThan(0)
      return {
        widget,
        retry,
        resume: () => {
          offline = false
        },
        requests: () => retried,
      }
    }

    async function retryWidgetDownload(
      page: Page,
      asset: WidgetAsset,
      postId: string,
      nextPostId?: string
    ) {
      const { widget, retry, resume, requests } = await blockWidgetDownload(page, asset, postId)
      if (nextPostId) {
        await retry.focus()
        await expect(retry).toBeFocused()
        await page.evaluate(async (id) => {
          const host = window as unknown as { Quackback: (action: string, arg: unknown) => void }
          host.Quackback('open', { postId: id })
          // Let the SDK's focus callback and the widget's render run.
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
        }, nextPostId)
        await expect(retry).toBeFocused()
      }
      resume()
      if (nextPostId) await page.keyboard.press('Enter')
      else await retry.click()
      await expect.poll(requests, { timeout: 15_000 }).toBeGreaterThan(0)
      return widget
    }

    test(
      'FBP-W-18 Try again reopens the same widget post after its code fails to load',
      { tag: ['@core', '@isolated'] },
      async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const board = await createBoard(marker)
          const post = await seedPost(board, { title: marker + ' delayed post' })
          const widget = await retryWidgetDownload(page, 'widget-post-detail', post.id)
          await expect(widget.locator('h2').filter({ hasText: post.title })).toBeVisible()
        })
      }
    )

    test(
      'FBP-W-18b Try again honors a new post selected while the feedback form was unavailable',
      { tag: ['@nightly', '@isolated'] },
      async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const board = await createBoard(marker)
          const first = await seedPost(board, { title: marker + ' first' })
          const last = await seedPost(board, { title: marker + ' last' })
          const widget = await retryWidgetDownload(page, 'widget-home-animated', first.id, last.id)
          await expect(widget.locator('h2').filter({ hasText: last.title })).toBeVisible()
          await widget.getByRole('button', { name: 'Go back' }).click()
          const title = widget.getByRole('textbox', { name: 'Feedback title' })
          await expect(title).toBeVisible()
          await expect(title).toBeEditable()
        })
      }
    )

    test(
      'FBP-W-18c Try again restores the post and its attached file when the file cards fail to load',
      { tag: ['@nightly', '@isolated'] },
      async ({ page, browser, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const board = await createBoard(marker)
          const who = await portalCustomer(browser, marker)
          try {
            const name = marker + '.txt'
            const upload = await who.request.post(
              '/api/portal/files?name=' + encodeURIComponent(name),
              {
                data: Buffer.from('Feedback ' + marker),
                headers: { 'content-type': 'text/plain' },
              }
            )
            expect(upload.ok(), await upload.text()).toBe(true)
            const { fileId } = await upload.json()
            const title = marker + ' attached'
            const post = await fbFn<{ id: string }>(
              who.request,
              'publicPosts',
              'createPublicPostFn',
              {
                boardId: board.id,
                title,
                attemptId: randomUUID(),
                attachments: [{ fileId }],
              }
            )
            expect(post.error).toBeUndefined()
            const widget = await retryWidgetDownload(page, 'post-attachments', post.value!.id)
            await expect(widget.locator('h2').filter({ hasText: title })).toBeVisible()
            await expect(widget.getByText(name, { exact: true })).toBeVisible()
          } finally {
            await who.context.close()
          }
        })
      }
    )

    test(
      'FBP-W-18d a failed conversation ticket form still lets the visitor get back to feedback',
      { tag: ['@nightly', '@isolated'] },
      async ({ page, marker }) => {
        // This exercises two complete widget loads and a conversation round trip.
        test.setTimeout(60_000)
        // The ticket form has its own lazy component. Reloading the outer view
        // cannot refresh it, so keep the existing route back to Home.
        const settings = {
          feature_flags: SUPPORT_FLAGS_ON,
          widget_config: { ...WIDGET_BASELINE, 'tabs.feedback': true, 'tabs.tickets': true },
        }
        await withSettings(settings, async () => {
          const widget = await openWidget(page)
          await widgetTab(widget, 'Messages').click()
          await widget.getByRole('button', { name: /Ask a question/ }).click()
          await visitorType(widget, marker)
          const conversation = await conversationWithMessage(marker)
          await seedBlockMessage(conversation.typeId, marker + ' ticket form', {
            kind: 'ticketForm',
          })
          let failures = 0
          await page.route(/\/assets\/block-ticket-form-[\w-]+\.js$/, (route) => {
            failures++
            return route.fulfill({ status: 503, body: '' })
          })
          // Reload so the thread reads the newly seeded workflow message.
          await page.reload()
          await openWidgetThread(widget, marker)
          const retry = widget.getByRole('button', { name: 'Try again' })
          await expect(retry).toBeVisible({ timeout: 15_000 })
          expect(failures).toBeGreaterThan(0)
          await retry.click()
          await widget.getByRole('button', { name: 'Feedback', exact: true }).click()
          await expect(widget.getByRole('textbox', { name: 'Feedback title' })).toBeEditable()
        })
      }
    )

    async function expectStyledPost(widget: FrameLocator, title: string) {
      await expect(widget.locator('h2').filter({ hasText: title })).toBeVisible()
      const sheet = widget.locator('link[rel="stylesheet"][href*="/assets/rich-text-editor-"]')
      await expect(sheet).toHaveCount(1)
      expect(
        await sheet.evaluate((el: HTMLLinkElement) => el.sheet?.cssRules.length)
      ).toBeGreaterThan(0)
    }

    test(
      'FBP-W-18f Try again reloads the editor stylesheet and keeps the requested post',
      { tag: ['@core', '@isolated'] },
      async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const board = await createBoard(marker)
          const post = await seedPost(board, { title: marker + ' delayed editor' })
          const widget = await retryWidgetDownload(page, 'rich-text-editor', post.id)
          await expectStyledPost(widget, post.title)
        })
      }
    )

    test(
      'FBP-W-18g a failed idle preload recovers when the visitor first opens the post',
      { tag: ['@nightly', '@isolated'] },
      async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const board = await createBoard(marker)
          const post = await seedPost(board, { title: marker + ' idle recovery' })
          // Wait for the browser to observe the failed preload before opening the post.
          await page.addInitScript(() => {
            window.addEventListener('vite:preloadError', (event) => {
              const { payload } = event as Event & { payload?: Error }
              if (
                payload?.message.includes('rich-text-editor-') &&
                payload.message.includes('.css')
              ) {
                document.documentElement.dataset.editorPreload = 'failed'
              }
            })
          })
          let offline = true
          await page.route(/\/assets\/rich-text-editor-[\w-]+\.css$/, (route) =>
            offline ? route.fulfill({ status: 503, body: '' }) : route.continue()
          )
          const widget = await openWidgetAt(page, {})
          await expect(widget.locator('html')).toHaveAttribute('data-editor-preload', 'failed', {
            timeout: 15_000,
          })
          offline = false
          await page.evaluate((postId) => {
            const host = window as unknown as { Quackback: (action: string, arg: unknown) => void }
            host.Quackback('open', { postId })
          }, post.id)
          await expectStyledPost(widget, post.title)
        })
      }
    )

    test(
      'FBP-W-18e retrying a failed widget dependency opens the post or offers a working reload',
      { tag: ['@nightly', '@isolated'] },
      async ({ page, marker }) => {
        // Reload lands on the initial tab. Use Feedback alone here so a
        // workspace with Messages enabled doesn't land on Home instead.
        const feedbackOnly = {
          widget_config: {
            ...WIDGET_ON.widget_config,
            'tabs.messenger': false,
            'tabs.tickets': false,
            'tabs.help': false,
            'tabs.changelog': false,
          },
        }
        await withSettings(feedbackOnly, async () => {
          const board = await createBoard(marker)
          const post = await seedPost(board, { title: marker + ' dependency' })
          const { widget, retry, resume, requests } = await blockWidgetDownload(
            page,
            'use-widget-image-upload',
            post.id
          )
          const heading = widget.locator('h2').filter({ hasText: post.title })
          const reload = widget.getByRole('button', { name: 'Reload', exact: true })
          resume()
          await retry.click()
          await expect(retry).toHaveCount(0)
          await expect(heading.or(reload)).toBeVisible({ timeout: 15_000 })
          if (await reload.isVisible()) {
            // WebKit can replay the same failure without another request.
            expect(requests()).toBe(0)
            await expect(retry).toHaveCount(0)
            await reload.click()
            await expect(widget.getByRole('textbox', { name: 'Feedback title' })).toBeEditable()
            await page.evaluate((postId) => {
              const host = window as unknown as {
                Quackback: (action: string, arg: unknown) => void
              }
              host.Quackback('open', { postId })
            }, post.id)
          }
          await expect(heading).toBeVisible()
          expect(requests()).toBeGreaterThan(0)
        })
      }
    )

    test(
      'FBP-W-13 retrying a widget post after a lost response submits it once',
      { tag: ['@nightly', '@isolated'] },
      async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const board = await createBoard(marker)
          const { widget } = await identifiedWidget(page, marker)
          const title = marker + ' retain my feedback'
          let attempts = 0
          const hold = Promise.withResolvers<void>()
          try {
            await page.route('**/_serverFn/**', async (route) => {
              if (!route.request().postData()?.includes(title) || ++attempts > 1)
                return route.continue()
              const saved = await route.fetch({ maxRetries: 0 })
              expect(saved.ok()).toBe(true)
              await hold.promise
              await route.abort('failed')
            })
            await submitInWidget(widget, board, title)
            const box = widget.getByRole('textbox', { name: 'Feedback title' })
            await expect.poll(() => attempts).toBe(1)
            hold.resolve()
            const submit = widget.getByRole('button', { name: 'Post', exact: true })
            await expect(submit).toBeEnabled()
            await expect(box).toHaveValue(title)
            await submit.click()
            await expect(widget.getByText('Thanks for your feedback!')).toBeVisible()
            expect(attempts).toBe(2)
            const rows =
              await supportDb()`SELECT title, vote_count FROM posts WHERE board_id=${board.uuid}`
            expect(rows).toEqual([{ title, vote_count: 1 }])

            // Reusing the same title in a fresh composer is a separate idea.
            await widget.getByRole('button', { name: 'Back to posts' }).click()
            await submitInWidget(widget, board, title)
            await expect(widget.getByText('Thanks for your feedback!')).toBeVisible()
            expect(attempts).toBe(3)
            const both =
              await supportDb()`SELECT title, vote_count FROM posts WHERE board_id=${board.uuid}`
            expect(both).toEqual([
              { title, vote_count: 1 },
              { title, vote_count: 1 },
            ])
          } finally {
            hold.resolve()
          }
        })
      }
    )

    test(
      'FBP-W-14 an identified customer can start a top-level comment on an open post',
      { tag: ['@nightly', '@isolated'] },
      async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const word = wordFor(marker),
            board = await createBoard(marker)
          const target = await seedPost(board, { title: word + ' feedback' })
          const { widget } = await identifiedWidget(page, marker)
          await widget.getByRole('button', { name: 'Search posts' }).click()
          await widget
            .getByRole('searchbox', { name: 'Search popular posts' })
            .or(widget.getByRole('textbox', { name: 'Search popular posts' }))
            .fill(word)
          await widget.getByText(target.title).click()
          const form = widget.getByTestId('widget-comment-form-editor')
          await expect(form).toBeVisible()
          await form.click()
          const editor = form.locator('.ProseMirror')
          const text = marker + ' top level'
          await editor.fill(text)
          await editor.press('Control+Enter')
          await expect(form).not.toContainText(text)
          await expect(widget.getByText(text, { exact: true })).toHaveCount(1)
          const rows =
            await supportDb()`SELECT parent_id FROM post_comments WHERE post_id=${target.uuid} AND content=${text}`
          expect(rows).toHaveLength(1)
          expect(rows[0].parent_id).toBeNull()
        })
      }
    )

    test(
      'FBP-W-15 a failed anonymous session leaves a widget reply ready to retry',
      { tag: ['@nightly', '@isolated'] },
      async ({ page, marker }) => {
        await withSettings(
          { ...WIDGET_ON, portal_config: { 'features.allowAnonymous': true } },
          async () => {
            const word = wordFor(marker),
              board = await createBoard(marker)
            const target = await seedPost(board, { title: word + ' feedback' })
            const previous = await widgetCustomer(marker, 'previous')
            const parent = await seedComment(target, {
              content: 'A comment to reply to',
              principalUuid: previous.principalUuid,
            })
            const widget = await openWidget(page, {})
            await widget.getByRole('button', { name: 'Search posts' }).click()
            await widget
              .getByRole('searchbox', { name: 'Search popular posts' })
              .or(widget.getByRole('textbox', { name: 'Search popular posts' }))
              .fill(word)
            await widget.getByText(target.title).click()
            await widget.getByRole('button', { name: 'Reply', exact: true }).first().click()
            const form = widget.getByTestId('widget-reply-editor').first()
            const editor = form.locator('.ProseMirror')
            const post = form.locator('..').getByRole('button', { name: 'Post', exact: true })
            const text = marker + ' saved reply'
            await editor.fill(text)
            await expect(post).toBeEnabled()
            const anonymous = '**/api/auth/sign-in/anonymous'
            await page.route(
              anonymous,
              (route) => route.fulfill({ status: 503, json: { message: 'Unavailable' } }),
              { times: 1 }
            )
            const failed = page.waitForResponse(anonymous)
            await post.click()
            expect((await failed).status()).toBe(503)
            await expect(editor).toContainText(text)
            await expect(post).toBeEnabled()
            await post.click()
            await expect(form).not.toContainText(text)
            await expect(widget.getByText(text, { exact: true })).toHaveCount(1)
            const rows =
              await supportDb()`SELECT parent_id FROM post_comments WHERE post_id=${target.uuid} AND content=${text}`
            expect(rows).toHaveLength(1)
            expect(rows[0].parent_id).toBe(parent.uuid)
          }
        )
      }
    )

    for (const reply of [false, true]) {
      test(
        `FBP-W-16${reply ? 'b' : 'a'} an identified customer can ${reply ? 'reply' : 'start a comment'} and recover from a lost response`,
        { tag: ['@nightly', '@isolated'] },
        async ({ page, marker }) => {
          await withSettings(WIDGET_ON, async () => {
            const word = wordFor(marker),
              board = await createBoard(marker)
            const target = await seedPost(board, { title: word + ' feedback' })
            if (reply) {
              const previous = await widgetCustomer(marker, 'previous')
              await seedComment(target, {
                content: 'A comment to reply to',
                principalUuid: previous.principalUuid,
              })
            }
            const { widget } = await identifiedWidget(page, marker)
            await widget.getByRole('button', { name: 'Search posts' }).click()
            await widget
              .getByRole('searchbox', { name: 'Search popular posts' })
              .or(widget.getByRole('textbox', { name: 'Search popular posts' }))
              .fill(word)
            await widget.getByText(target.title).click()
            if (reply)
              await widget.getByRole('button', { name: 'Reply', exact: true }).first().click()
            const form = widget
              .getByTestId(reply ? 'widget-reply-editor' : 'widget-comment-form-editor')
              .first()
            await expect(form).toBeVisible()
            const editor = form.locator('.ProseMirror')
            await form.click()
            await editor.click()
            const text = marker + ' keep this once'
            await editor.pressSequentially(text)
            let tries = 0
            await page.route('**/_serverFn/**', async (route) => {
              if (!route.request().postData()?.includes(text) || ++tries > 1)
                return route.continue()
              const saved = await route.fetch({ maxRetries: 0 })
              expect(saved.ok()).toBe(true)
              await route.abort('failed')
            })
            await editor.press('Control+Enter')
            await expect.poll(() => tries).toBe(1)
            await expect(editor).toContainText(text)
            const composer = form.locator('..')
            const retry = composer.getByRole('button', { name: 'Post', exact: true })
            await expect(retry).toBeEnabled()
            await retry.click()
            await expect.poll(() => tries).toBe(2)
            await expect(form).not.toContainText(text)
            await expect(widget.getByText(text, { exact: true })).toHaveCount(1)
            const rows =
              await supportDb()`SELECT parent_id FROM post_comments WHERE post_id=${target.uuid} AND content=${text}`
            expect(rows).toHaveLength(1)
            expect(rows[0].parent_id !== null).toBe(reply)
          })
        }
      )
    }

    for (const [scenario, blockAt] of [
      ['FBP-W-17 two tabs voting for the same post agree on the vote and its withdrawal', 'never'],
      ['FBP-W-17c a later block keeps the existing vote until withdrawal', 'after-first'],
      ['FBP-W-17d two stale tabs agree on a withdrawal after a block', 'before-withdrawal'],
    ] as const) {
      test(scenario, { tag: ['@nightly', '@isolated'] }, async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const word = wordFor(marker)
          const board = await createBoard(marker)
          const target = await seedPost(board, { title: word + ' stale votes', voteCount: 0 })
          const other = await page.context().newPage()
          async function openVote(tab: Page) {
            const { widget } = await identifiedWidget(tab, marker)
            await widget.getByRole('button', { name: 'Search posts' }).click()
            await widget
              .getByRole('searchbox', { name: 'Search popular posts' })
              .or(widget.getByRole('textbox', { name: 'Search popular posts' }))
              .fill(word)
            await expect(widget.getByText(target.title)).toBeVisible()
            const button = widget.getByTestId('vote-button').first()
            await expect(button).toHaveAttribute('aria-pressed', 'false')
            return button
          }
          try {
            const first = await openVote(page)
            const second = await openVote(other)
            for (const voted of [true, false]) {
              for (const [tab, button] of [
                [page, first],
                [other, second],
              ] as const) {
                await expect(button).toHaveAttribute('aria-pressed', String(!voted))
                if (
                  (blockAt === 'after-first' && tab === other && voted) ||
                  (blockAt === 'before-withdrawal' && tab === page && !voted)
                ) {
                  const blocked =
                    await supportDb()`UPDATE principal SET blocked_at=now() WHERE id IN (SELECT principal_id FROM post_votes WHERE post_id=${target.uuid}) RETURNING id`
                  expect(blocked).toHaveLength(1)
                }
                const response = tab.waitForResponse(
                  (r) =>
                    r.url().includes('/_serverFn/') &&
                    r.request().method() === 'POST' &&
                    !!r.request().postData()?.includes(target.id)
                )
                await button.click()
                const result = await response
                // Server functions also use HTTP 200 for a serialized BLOCKED error.
                const refused =
                  tab === other &&
                  (blockAt === 'after-first' || (blockAt === 'before-withdrawal' && !voted))
                expect(result.ok()).toBe(true)
                expect((await result.text()).includes('BLOCKED')).toBe(refused)
                await expect(button).toBeEnabled()
                await expect(button).toHaveAttribute('aria-pressed', String(voted))
                await expect(button).toHaveAccessibleName(
                  voted ? 'Remove vote (1 vote)' : 'Vote (0 votes)'
                )
                const rows =
                  await supportDb()`SELECT vote_count, (SELECT count(*)::int FROM post_votes WHERE post_id=${target.uuid}) AS votes FROM posts WHERE id=${target.uuid}`
                expect(rows[0]).toMatchObject({ vote_count: Number(voted), votes: Number(voted) })
              }
            }
          } finally {
            await other.close()
          }
        })
      })
    }

    test(
      'FBP-W-05 an identified customer votes and submits a post from the widget',
      { tag: ['@smoke', '@isolated'] },
      async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const word = wordFor(marker)
          const board = await createBoard(marker)
          const target = await seedPost(board, { title: `${word} vote target`, voteCount: 2 })
          const { widget, email } = await identifiedWidget(page, marker)
          // Find the post by its word and vote on it.
          const search = widget.getByRole('button', { name: 'Search posts' })
          await search.click()
          await widget
            .getByRole('searchbox', { name: 'Search popular posts' })
            .or(widget.getByRole('textbox', { name: 'Search popular posts' }))
            .fill(word)
          const row = widget.locator('[data-testid="vote-button"]').first()
          await expect(widget.getByText(target.title)).toBeVisible()
          await row.click()
          await expect(row).toHaveAttribute('aria-pressed', 'true')
          await expect
            .poll(
              async () =>
                (await supportDb()`SELECT vote_count FROM posts WHERE id = ${target.uuid}`)[0]
                  .vote_count
            )
            .toBe(3)
          await widget.getByRole('button', { name: 'Close search' }).click()

          const title = `${word} widget idea`
          await submitInWidget(widget, board, title)
          await expect(widget.getByText('Thanks for your feedback!')).toBeVisible()
          await expect(widget.getByText(title)).toBeVisible()
          const row2 = await postByTitle(board, title)
          const [author] =
            await supportDb()`SELECT u.email FROM principal p JOIN "user" u ON u.id = p.user_id
            WHERE p.id = ${row2?.principal_id as string}`
          expect(author.email).toBe(email)
          expect(row2).toMatchObject({ moderation_state: 'published', vote_count: 1 })
        })
      }
    )

    test(
      'FBP-W-07 a board with a required custom field tells the widget visitor what is missing',
      {
        tag: ['@core', '@isolated'],
      },
      async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const board = await createBoard(marker, {
            customFields: [{ key: 'plan', label: 'Your plan', type: 'text', required: true }],
          })
          const { widget } = await identifiedWidget(page, marker)
          await submitInWidget(widget, board, `${marker} needs a field`)
          await expect(widget.getByText('Your plan')).toBeVisible()
          await expect(widget.getByText('Network error. Please try again.')).toHaveCount(0)
        })
      }
    )

    test(
      'FBP-W-07 a held widget post is confirmed as waiting for review',
      {
        tag: ['@core', '@isolated'],
      },
      async ({ page, marker }) => {
        await withSettings(WIDGET_ON, async () => {
          const board = await createBoard(marker, { access: { moderation: { signedPosts: 'on' } } })
          const { widget } = await identifiedWidget(page, marker)
          await submitInWidget(widget, board, `${marker} held in widget`)
          await expect(widget.getByText('Thanks for your feedback!')).toBeVisible()
          // The kept-mounted views hold other text; ask for the success line itself.
          await expect(
            widget.getByText(
              'Your post is waiting for review. Others will see it once the team approves it.'
            )
          ).toBeVisible()
          await expect(widget.getByText('Your post has been submitted.')).toHaveCount(0)
        })
      }
    )
  })
})
