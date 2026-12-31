import { test, expect } from '../../support/fixtures'
import { personApi } from '../../support/server-fns'
import { inboxTitles, makeBoard, makePost, openInbox } from '../../product/feedback-admin'

for (const [state, title] of [
  [
    'ready',
    'FBA-P-02f opens a pending attachment in the existing post editor and returns to the unsaved draft',
  ],
  ['failed', 'FBA-P-02g a failed preview keeps the keyboard in this post'],
  ['loading', 'FBA-P-02h a loading preview keeps the keyboard in this post'],
  ['cancel', 'FBA-P-02i Escape during a held download closes the preview and keeps the draft'],
  ['navigate', 'FBA-P-02j a delayed preview stays with the post that opened it'],
] as const) {
  test(
    title,
    { tag: state === 'ready' ? '@core' : '@nightly' },
    async ({ playwright, marker, asPerson }) => {
      const api = await personApi(playwright, 'admin')
      const board = await makeBoard(api, marker)
      const first = await makePost(api, { boardId: board.id, title: `${marker} first` })
      const post = await makePost(api, { boardId: board.id, title: `${marker} preview` })
      const last = await makePost(api, { boardId: board.id, title: `${marker} last` })
      await api.dispose()
      const page = await asPerson('admin')
      await openInbox(page, { board: [board.id] })
      await expect
        .poll(() => inboxTitles(page, marker))
        .toEqual([last.title, post.title, first.title])
      await page.getByRole('heading', { level: 3, name: post.title }).click()
      await expect(page.getByRole('dialog').getByText('2 / 3')).toBeVisible()
      const name = `sample-${marker}.txt`
      const content = `File contents ${marker}`
      const postDialog = page.getByRole('dialog').filter({ hasText: post.title })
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
      const hold = Promise.withResolvers<void>()
      let requests = 0
      if (state !== 'ready') {
        await page.route(/\/assets\/file-viewer-[^/]+\.js$/, async (route) => {
          requests++
          if (state === 'failed') return route.fulfill({ status: 520, body: '' })
          await hold.promise
          await route.continue()
        })
      }

      if (state === 'navigate') {
        await opener.click()
        try {
          await expect.poll(() => requests).toBe(1)
          await postDialog.getByText('2 / 3').locator('..').getByRole('button').last().click()
          await expect(page.getByRole('dialog').getByText('3 / 3')).toBeVisible()
        } finally {
          hold.resolve()
        }
        // An old viewer session would block navigation on the new post.
        await page.keyboard.press('k')
        await expect(postDialog.getByText('2 / 3')).toBeVisible()
        expect(new URL(page.url()).searchParams.get('post')).toBe(post.id)
        await expect(page.getByText(content, { exact: true })).toBeHidden()
        expect(errors).toEqual([])
        return
      }

      if (state === 'cancel') {
        await opener.click()
        try {
          await expect.poll(() => requests).toBe(1)
          await page.keyboard.press('Escape')
        } finally {
          hold.resolve()
        }
        await expect(postDialog).toBeVisible()
        await expect(opener).toBeFocused()
      }

      for (const key of ['j', 'k']) {
        await opener.click()
        if (state === 'loading' && key === 'j') {
          try {
            await expect.poll(() => requests).toBe(1)
            await page.keyboard.press(key)
          } finally {
            hold.resolve()
          }
        }
        const preview =
          state === 'failed'
            ? page.getByRole('dialog', { name, exact: true }).getByRole('button', { name: 'Retry' })
            : page.getByText(content, { exact: true })
        await expect(preview).toBeVisible()
        if (state === 'failed') await preview.focus()
        if (state !== 'loading' || key !== 'j') await page.keyboard.press(key)
        await page.keyboard.press('Escape')
        await expect(preview).toBeHidden()
        await expect(opener).toBeFocused()
        await expect(postDialog.getByRole('button', { name: 'Save changes' })).toBeEnabled()
        expect(new URL(page.url()).searchParams.get('post')).toBe(post.id)
      }
      expect(errors).toEqual([])
    }
  )
}

test(
  'FBA-P-02k pressing j twice and k once moves between posts without editing the title',
  { tag: '@core' },
  async ({ playwright, marker, asPerson }) => {
    const api = await personApi(playwright, 'admin')
    const board = await makeBoard(api, marker)
    const first = await makePost(api, { boardId: board.id, title: `${marker} first` })
    const post = await makePost(api, { boardId: board.id, title: `${marker} preview` })
    const last = await makePost(api, { boardId: board.id, title: `${marker} last` })
    await api.dispose()
    const page = await asPerson('admin')
    await openInbox(page, { board: [board.id] })
    await expect
      .poll(() => inboxTitles(page, marker))
      .toEqual([last.title, post.title, first.title])
    await page.getByRole('heading', { level: 3, name: last.title }).click()
    const editor = page.getByRole('dialog')
    await expect(editor.getByText('1 / 3')).toBeVisible()
    const title = editor.getByPlaceholder("What's the feedback about?")
    // A remounted title takes focus and turns the second shortcut into text.
    await editor.getByRole('button', { name: 'View', exact: true }).focus()
    for (const [key, destination] of [
      ['j', post],
      ['j', first],
      ['k', post],
    ] as const) {
      await page.keyboard.press(key)
      await expect.poll(() => new URL(page.url()).searchParams.get('post')).toBe(destination.id)
      await expect(title).toHaveValue(destination.title)
      await expect(title).not.toBeFocused()
    }
    await expect(editor.getByText('2 / 3')).toBeVisible()
  }
)

test(
  'FBA-P-02l picking a file again recovers after the attachment tray failed to download',
  { tag: '@nightly' },
  async ({ playwright, marker, asPerson }) => {
    const api = await personApi(playwright, 'admin')
    const board = await makeBoard(api, marker)
    const post = await makePost(api, { boardId: board.id, title: marker + ' attachments' })
    await api.dispose()
    const page = await asPerson('admin')
    let offline = true
    let failed = 0
    await page.route(/\/assets\/owner-attachments-field-[\w-]+\.js$/, (route) => {
      if (!offline) return route.continue()
      failed++
      return route.fulfill({ status: 503, body: '' })
    })
    await openInbox(page, { board: [board.id] })
    await page.getByRole('heading', { level: 3, name: post.title }).click()
    const dialog = page.getByRole('dialog').filter({ hasText: post.title })
    const name = marker + '.txt'
    const content = 'File contents ' + marker
    const file = { name, mimeType: 'text/plain', buffer: Buffer.from(content) }
    const input = dialog.getByTestId('attach-files-input').first()
    await input.setInputFiles(file)
    const remove = dialog.getByRole('button', { name: 'Remove files', exact: true })
    await expect(remove).toBeVisible({ timeout: 15_000 })
    expect(failed).toBeGreaterThan(0)
    const save = dialog.getByRole('button', { name: 'Save changes' })
    await expect(save).toBeDisabled()
    offline = false
    await remove.click()
    await expect(remove).toBeHidden()
    await input.setInputFiles(file)
    const open = dialog.getByRole('button', { name: 'Open ' + name })
    await expect(open).toBeVisible({ timeout: 10_000 })
    await expect(save).toBeEnabled()
    await open.click()
    await expect(page.getByText(content, { exact: true })).toBeVisible()
  }
)
