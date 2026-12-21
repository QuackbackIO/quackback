import { test, expect } from '../../support/fixtures'
import { serverFnId } from '../../support/server-fns'
import { supportDb } from '../../support/db'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { openWidgetAt } from '../../support/languages'
import { createBoard } from '../../product/feedback-portal'
import { landscapePng, pasteImageOn } from '../../utils/conversation-images'

test(
  'A widget post waits for a screenshot pasted into its details',
  { tag: ['@isolated', '@nightly'] },
  async ({ page, marker }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    await withSettings(
      {
        widget_config: { enabled: true, 'tabs.feedback': true },
        portal_config: { 'features.allowAnonymous': true },
      },
      async () => {
        const board = await createBoard(marker)
        const title = marker + ' with a screenshot'
        const caption = 'Steps to reproduce'
        const widget = await openWidgetAt(page, { view: 'feedback' })
        const input = widget.getByRole('textbox', { name: 'Feedback title' })
        await input.click()
        await input.fill(title)
        await widget.getByRole('combobox').first().click()
        await widget.getByRole('option', { name: board.name, exact: true }).click()
        const details = widget.locator('.ProseMirror[contenteditable="true"]').first()
        await details.fill(caption)
        const post = widget.getByRole('button', { name: 'Post', exact: true })
        await expect(post).toBeEnabled()

        // Let the first upload establish the session and refresh board
        // permissions. Only the next upload should hold up submission.
        const images = details.locator('img[src*="/api/storage/"]')
        await pasteImageOn(details, landscapePng(46, 20), 'first.png')
        await expect(images).toHaveCount(1)
        await expect(post).toBeEnabled()
        const createPost = '/_serverFn/' + serverFnId('widgetCreatePublicPostFn')
        let submissions = 0
        page.on('request', (request) => {
          if (request.url().includes(createPost)) submissions++
        })
        let waiting = false
        const release = Promise.withResolvers<void>()
        await page.route('**/api/widget/upload', async (route) => {
          waiting = true
          await release.promise
          await route.continue()
        })
        try {
          await pasteImageOn(details, landscapePng())
          await expect.poll(() => waiting).toBe(true)
          expect(await post.isDisabled()).toBe(true)
          await input.press('Enter')
          expect(submissions).toBe(0)
        } finally {
          release.resolve()
        }

        await expect(images).toHaveCount(2)
        const sources = await images.evaluateAll((nodes) =>
          nodes.map((node) => node.getAttribute('src'))
        )
        expect(new Set(sources).size).toBe(2)
        await post.click()
        const read = () =>
          supportDb()`SELECT content_json FROM posts WHERE board_id = ${board.uuid} AND title = ${title}`
        await expect.poll(async () => (await read()).length).toBe(1)
        const [row] = await read()
        const saved = JSON.stringify(row.content_json)
        expect(saved).toContain(caption)
        expect(submissions).toBe(1)
        for (const src of sources) expect(saved).toContain(src)
      }
    )
  }
)
