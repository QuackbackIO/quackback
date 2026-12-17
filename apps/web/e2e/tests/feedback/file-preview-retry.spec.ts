import { test, expect } from '../../support/fixtures'
import { waitForHydration } from '../../utils/helpers'
import { personApi } from '../../support/server-fns'
import { makeBoard, openInbox } from '../../product/feedback-admin'

test(
  'FBA-P-01f keeps the unsaved post open when a failed preview is dismissed or retried',
  { tag: '@core' },
  async ({ playwright, marker, asPerson }) => {
    const api = await personApi(playwright, 'admin')
    const board = await makeBoard(api, marker)
    await api.dispose()
    const page = await asPerson('admin')
    await openInbox(page, { board: [board.id] })
    const create = page.getByRole('button', { name: 'New post' })
    await waitForHydration(create)
    await create.click()
    const title = page.getByPlaceholder("What's the feedback about?")
    await title.fill(`${marker} unsaved`)
    const name = `sample-${marker}.txt`
    const content = `File contents ${marker}`
    const postDialog = page.getByRole('dialog').filter({ has: title })
    await postDialog
      .getByTestId('attach-files-input')
      .first()
      .setInputFiles({
        name,
        mimeType: 'text/plain',
        buffer: Buffer.from(content),
      })
    const opener = postDialog.getByRole('button', { name: `Open ${name}` })
    await expect(opener).toBeVisible()
    const errors: Error[] = []
    page.on('pageerror', (error) => errors.push(error))
    let block = true
    let requests = 0
    await page.route(/\/assets\/file-viewer-[^/]+\.js$/, (route) => {
      requests++
      return block ? route.fulfill({ status: 520, body: '' }) : route.continue()
    })
    await opener.click()
    const failed = page.getByRole('dialog', { name, exact: true })
    const retry = failed.getByRole('button', { name: 'Retry', exact: true })
    await expect(retry).toBeVisible()
    expect(requests).toBe(1)
    await failed.getByRole('heading').click()
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
    await opener.click()
    await expect(retry).toBeVisible()
    // Tab beyond the final button so Escape may target the document.
    await retry.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Escape')
    await expect(retry).toBeHidden()
    await expect(postDialog).toBeVisible()
    await expect(title).toHaveValue(`${marker} unsaved`)
    await expect(opener).toBeFocused()
    await opener.click()
    await expect(retry).toBeVisible()
    await failed.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(opener).toBeFocused()
    await opener.click()
    await expect(retry).toBeVisible()
    block = false
    await retry.click()
    await expect(page.getByText(content, { exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(opener).toBeFocused()
    await expect(title).toHaveValue(`${marker} unsaved`)
    expect(errors).toEqual([])
  }
)

test(
  'FBA-P-01g Back from a failed preview leaves Escape working on the previous page',
  { tag: '@nightly' },
  async ({ marker, asPerson }) => {
    const page = await asPerson('admin')
    await page.goto('/admin/changelog')
    const feedback = page.getByRole('link', { name: 'Feedback' }).first()
    await waitForHydration(feedback)
    const before = await page.evaluate(() => performance.timeOrigin)
    await feedback.click()
    await page.getByRole('button', { name: 'New post' }).click()
    const title = page.getByPlaceholder("What's the feedback about?")
    const post = page.getByRole('dialog').filter({ has: title })
    const name = `sample-${marker}.txt`
    await post
      .getByTestId('attach-files-input')
      .first()
      .setInputFiles({
        name,
        mimeType: 'text/plain',
        buffer: Buffer.from(marker),
      })
    await page.route(/\/assets\/file-viewer-[^/]+\.js$/, (route) =>
      route.fulfill({ status: 520, body: '' })
    )
    await post.getByRole('button', { name: `Open ${name}` }).click()
    const failed = page.getByRole('dialog', { name, exact: true })
    await expect(failed.getByRole('button', { name: 'Retry' })).toBeVisible()

    await page.goBack()
    await expect(page).toHaveURL(/\/admin\/changelog/)
    await expect(failed).toHaveCount(0)
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(before)
    await page.keyboard.press('Control+k')
    const search = page.getByRole('dialog').getByRole('combobox')
    await expect(search).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(search).toBeHidden()
  }
)
