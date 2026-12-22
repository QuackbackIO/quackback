// Verify the complete path from the installed package to the admin UI and
// portal. The product suite uses a local production server and seeded people.
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { expect, test } from '../../e2e/support/fixtures'
import { supportEnv } from '../../e2e/support/env'
import { createBoard, postPath } from '../../e2e/product/feedback-portal'
import { personApi } from '../../e2e/support/server-fns'
import { csvOf, importAndWait, postImport, postsTitled } from '../../e2e/product/feedback-admin-ai'
import { openPost } from '../../e2e/product/feedback-admin'
import {
  adminPrincipalId,
  articlePath,
  articleRow,
  editorPath,
  hcAdminKey,
  hcApi,
  hcCategory,
  uuidOfTypeId,
} from '../../e2e/product/help-center'
import { installCli } from './runtime.mjs'

type Receipt = { targetId: string; match: string }
type Result = {
  error: { code: string } | null
  data: {
    runId: string
    records: Receipt[]
    totals: { rows: number; create: number; unchanged: number }
    destination: { visibility: string }
  }
  meta: { matched: number; planning: { status: string } }
}

async function withPackage(
  check: (dir: string, run: (args: string[], exit?: number) => Result) => Promise<void>
) {
  const { baseUrl } = supportEnv()
  const url = new URL(baseUrl)
  if (url.hostname !== 'acme.localhost' || !url.port)
    throw new Error('Use the local E2E product suite.')
  const dir = await mkdtemp(join(tmpdir(), 'quackback-product-'))
  try {
    const env = { HOME: dir, PATH: process.env.PATH }
    const { exe, sha256 } = await installCli(dir, env, true)
    test.info().annotations.push({ type: 'cli-package', description: sha256 })
    const key = hcAdminKey()
    function run(args: string[], exit = 0): Result {
      const p = spawnSync(process.execPath, [exe, ...args, '--json', '--no-input'], {
        cwd: dir,
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...env, QUACKBACK_URL: 'http://127.0.0.1:' + url.port, QUACKBACK_API_KEY: key },
      })
      if ([p.stderr, p.stdout].some((out) => out?.includes(key)))
        throw Error('CLI printed an API key')
      if (p.error || p.stderr || !p.stdout) {
        const name = args
          .slice(0, 2)
          .filter((s) => /^[a-z-]+$/.test(s))
          .join(' ')
        const reason = (p.error as NodeJS.ErrnoException | undefined)?.code ?? p.signal
        const detail = reason ?? 'exit ' + p.status
        throw Error(
          name +
            ' failed to return clean JSON (' +
            detail +
            ', stderr bytes ' +
            Buffer.byteLength(p.stderr ?? '') +
            ')'
        )
      }
      const response: Result = JSON.parse(p.stdout)
      expect(p.status, args.slice(0, 2).join(' ') + ' ' + (response.error?.code ?? '')).toBe(exit)
      return response
    }
    await check(dir, run)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test.describe.configure({ timeout: 90_000 })

test.beforeEach(async ({ browser }, info) => {
  const name = browser.browserType().name()
  expect(name).toBe(process.env.CLI_QA_BROWSER ?? 'chromium')
  info.annotations.push({ type: 'browser-version', description: name + ' ' + browser.version() })
})

async function transfer(
  dir: string,
  run: (args: string[], exit?: number) => Result,
  input: string,
  type: string,
  map: object,
  count: number
) {
  await writeFile(join(dir, 'map.json'), JSON.stringify({ version: 1, ...map }), { mode: 0o600 })
  const flags = [input, '--from', type, '--map', 'map.json']
  const scan = run(['import', 'inspect', ...flags])
  expect(scan.meta.planning.status).toBe('ready')
  const receipt = run(['import', 'plan', ...flags, '--out', 'plan.json'])
  expect(receipt.data.destination.visibility).toBe(type === 'csv' ? 'private' : 'draft')
  const { runId } = run(['import', 'apply', 'plan.json', '--yes']).data
  const checked = run(['import', 'verify', runId])
  expect(checked.meta.matched).toBe(count)
  const ids = checked.data.records.map((r) => r.targetId)
  expect(new Set(ids).size).toBe(count)
  return { ids, flags, runId }
}

async function checkHistory(admin: Page, name: string, count: number) {
  await admin.goto('/admin/settings/imports')
  const entry = admin.getByRole('row').filter({ hasText: name }).first()
  await expect(entry).toBeVisible({ timeout: 15_000 })
  await expect(entry).toContainText('API')
  await expect(entry).toContainText('Completed')
  await expect(entry).toContainText(count + ' created')
}

test('A CLI post opens in the admin dialog and stays off the public portal', async ({
  marker,
  asPerson,
  page,
}) => {
  await withPackage(async (dir, run) => {
    const board = await createBoard(marker, { access: { view: 'team' } })
    const title = 'Escalations ' + marker
    const content = 'Group by owner, then café 🦆'
    await writeFile(
      join(dir, 'posts.csv'),
      'id,title,author_name,content,vote_count\n0007,' + title + ',Sam,"' + content + '",43\n'
    )
    const { ids } = await transfer(
      dir,
      run,
      'posts.csv',
      'csv',
      {
        source: 'csv:' + marker,
        columns: {},
        targetBoardId: board.id,
        visibility: 'private',
        votes: 'counts_only',
      },
      1
    )
    const admin = await asPerson('admin')
    await checkHistory(admin, 'reviewed-posts', 1)
    await openPost(admin, ids[0], title)
    await expect(
      admin.getByRole('dialog').getByText(content, { exact: false }).first()
    ).toBeVisible()
    await expect(admin.getByRole('dialog').getByText('Sam', { exact: true }).first()).toBeVisible()
    for (const visitor of [page, await asPerson('customer')]) {
      const response = await visitor.goto(postPath({ id: ids[0], board }))
      expect(response?.status()).toBe(404)
      await expect(visitor.getByText(/not found/i).first()).toBeVisible()
      const html = await visitor.content()
      expect(html).not.toContain(title)
      expect(html).not.toContain(content)
    }
  })
})

test('Linked CLI drafts open in the editor and an edit prevents replay', async ({
  marker,
  asPerson,
  playwright,
  request,
}) => {
  await withPackage(async (dir, run) => {
    const api = await hcApi(playwright)
    const category = await hcCategory(api, 'Product guides ' + marker)
    await api.dispose()
    await mkdir(join(dir, 'docs'))
    const title = 'Getting started ' + marker
    await writeFile(
      join(dir, 'docs/start.md'),
      '# ' +
        title +
        '\n\nUse the **dashboard** to open [the `preferences` page](options.md). Try **`key_value`**.\n\n```js\nconst café = 7\n```\n'
    )
    await writeFile(
      join(dir, 'docs/options.md'),
      '# Settings ' + marker + '\n\n[Back to start](start.md)\n'
    )
    const { ids, flags, runId } = await transfer(
      dir,
      run,
      'docs',
      'markdown',
      {
        source: 'markdown:' + marker,
        columns: {},
        targetCategoryId: category.id,
        authorId: adminPrincipalId(),
      },
      2
    )
    const customer = await asPerson('customer')
    const rows = await Promise.all(
      ids.map(async (id) => {
        const row = await articleRow(uuidOfTypeId(id))
        expect(row?.published_at).toBeNull()
        expect(row?.category_id).toBe(category.uuid)
        const path = articlePath({ slug: String(row?.slug), urlId: Number(row?.url_id) })
        for (const visitor of [request, customer.request]) {
          const page = await visitor.get(path, { maxRedirects: 0 })
          expect(page.status()).toBe(404)
          const html = await page.text()
          expect(html).not.toContain(String(row?.title))
          expect(html).not.toContain('const café = 7')
        }
        return { id, title: row?.title, path }
      })
    )
    const start = rows.find((r) => r.title === title)!
    const other = rows.find((r) => r.id !== start.id)!
    const admin = await asPerson('admin')
    await checkHistory(admin, 'draft-articles', 2)
    await admin.goto(editorPath(start))
    const dialog = admin
      .getByRole('dialog')
      .filter({ has: admin.getByRole('button', { name: 'Copy Link' }) })
    await expect(dialog.getByPlaceholder('Article title')).toHaveValue(title)
    await expect(dialog.getByRole('button', { name: 'Draft', exact: true })).toBeVisible()
    const body = dialog.locator('.ProseMirror[contenteditable="true"]')
    await expect(body.locator('strong')).toHaveText('dashboard')
    await expect(body.locator('pre')).toContainText('const café = 7')
    // ProseMirror rejects text combining code with other marks. Check that
    // the linked code is still clickable and standalone code remains code.
    const checkFormatting = async () => {
      await expect(body.locator('a')).toHaveAttribute('href', other.path)
      await expect(body.locator('a')).toHaveText('the preferences page')
      await expect(body.locator('p code')).toHaveText('key_value')
    }
    await checkFormatting()
    const edited = 'Reviewed guide ' + marker
    await dialog.getByPlaceholder('Article title').fill(edited)
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).toBeHidden()
    const changed = run(['import', 'verify', runId], 11)
    expect(changed.meta.matched).toBe(1)
    expect(changed.data.records.find((r) => r.targetId === start.id)?.match).toBe('changed')
    const blocked = run(['import', 'plan', ...flags, '--out', 'again.json'], 1)
    expect(blocked.error?.code).toBe('import_target_changed')
    const saved = await articleRow(uuidOfTypeId(start.id))
    expect(saved?.title).toBe(edited)
    expect(saved?.published_at).toBeNull()
    await admin.goto(editorPath(start))
    await expect(dialog.getByPlaceholder('Article title')).toHaveValue(edited)
    await checkFormatting()
  })
})

// The web CSV importer uses post_external_links. The CLI scopes identity
// to a source namespace in import_record_links. Never apply a combined file
// just because each tool recognises its own row.
test('The CLI and web CSV previews remember their own rows separately', async ({
  marker,
  playwright,
}) => {
  await withPackage(async (dir, run) => {
    const board = await createBoard(marker, { access: { view: 'team' } })
    const rows = ['cli', 'web'].map((id) => ({
      source_id: marker + '-' + id,
      title: marker + ' ' + id,
      author_name: 'Leo',
      content: 'Keep this request',
    }))
    await writeFile(join(dir, 'first.csv'), csvOf([rows[0]]))
    const { flags, runId } = await transfer(
      dir,
      run,
      'first.csv',
      'csv',
      {
        source: 'csv:' + marker,
        columns: {},
        targetBoardId: board.id,
        visibility: 'private',
        votes: 'none',
      },
      1
    )
    const api = await personApi(playwright, 'admin')
    const both = csvOf(rows)
    try {
      const imported = await importAndWait(api, csvOf([rows[1]]), { boardId: board.id })
      expect(imported.totals).toMatchObject({ created: 1, updated: 0, errors: 0 })
      const dry = await postImport(api, both, { boardId: board.id, mode: 'dry_run' })
      expect(dry.status()).toBe(200)
      const preview = (await dry.json()) as { sample: { title: string; action: string }[] }
      expect(preview.sample.map((r) => [r.title, r.action])).toEqual([
        [rows[0].title, 'create'],
        [rows[1].title, 'update'],
      ])
    } finally {
      await api.dispose()
    }
    await writeFile(join(dir, 'web.csv'), csvOf([rows[1]]))
    const fromBrowser = run(['import', 'plan', 'web.csv', ...flags.slice(1), '--out', 'web.json'])
    expect(fromBrowser.data.totals).toEqual({ rows: 1, create: 1, unchanged: 0 })
    await writeFile(join(dir, 'both.csv'), both)
    const staged = run(['import', 'plan', 'both.csv', ...flags.slice(1), '--out', 'both.json'])
    expect(staged.data.totals).toEqual({ rows: 2, create: 1, unchanged: 1 })
    expect(run(['import', 'verify', runId]).meta.matched).toBe(1)
    for (const row of rows) expect(await postsTitled(row.title)).toHaveLength(1)
  })
})
