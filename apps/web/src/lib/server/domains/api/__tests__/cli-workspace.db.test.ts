// @vitest-environment node
// Exercise the CLI's ordinary HTTP requests without a browser CORS preflight.
/**
 * Run the bundled program in another process against the real REST handlers
 * and a rolled-back Postgres workspace. No server build, real credentials or
 * application database are needed.
 */
import { afterAll, beforeAll, beforeEach, afterEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { createId } from '@quackback/ids'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { maybeCompress } from '@/lib/server/middleware/compression'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  user,
  principal,
  boards,
  posts,
  settings,
  helpCenterCategories,
  helpCenterArticles,
  eq,
  apiKeys,
  changelogEntries,
  sql,
} from '@/lib/server/db'
import { createApiKey } from '@/lib/server/domains/api-keys/api-key.service'
import { Route as identity } from '@/routes/api/v1/me'
import { Route as members } from '@/routes/api/v1/principals/index'
import { Route as tags } from '@/routes/api/v1/tags/index'
import { Route as statuses } from '@/routes/api/v1/statuses/index'
import { Route as listPosts } from '@/routes/api/v1/posts/index'
import { Route as listBoards } from '@/routes/api/v1/boards/index'
import { Route as sitePlan } from '@/routes/api/v1/imports/websites'
import { Route as plan } from '@/routes/api/v1/imports/plans/index'
import { Route as review } from '@/routes/api/v1/imports/plans/$planId'
import { Route as apply } from '@/routes/api/v1/imports/runs/index'
import { Route as status } from '@/routes/api/v1/imports/runs/$runId'
import { Route as verify } from '@/routes/api/v1/imports/runs/$runId.report'
import { Route as categoriesRoute } from '@/routes/api/v1/help-center/categories/index'
import { Route as articlesRoute } from '@/routes/api/v1/help-center/articles/index'
import { Route as articleRoute } from '@/routes/api/v1/help-center/articles/$articleId'
import { Route as changelogRoute } from '@/routes/api/v1/changelog/index'
import { Route as changelogEntryRoute } from '@/routes/api/v1/changelog/$entryId'
import { Route as release } from '@/routes/api/v1/changelog/releases'
import { Route as area } from '@/routes/api/v1/settings/$area'
import { Route as undo } from '@/routes/api/v1/settings/receipts.$receiptId.undo'

const websiteFetch = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/content/ssrf-guard', async (original) => ({
  ...(await original<typeof import('@/lib/server/content/ssrf-guard')>()),
  safeFetch: websiteFetch,
}))
const emit = vi.hoisted(() => vi.fn())
const announce = vi.hoisted(() => vi.fn(async () => true))
vi.mock('@/lib/server/domains/changelog/changelog.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/changelog/changelog.service')>()),
  notifyChangelogPublished: announce,
}))
vi.mock('@/lib/server/events/emit', () => ({ emit }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/config-file/managed-guard', () => ({
  assertNotManaged: async () => undefined,
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  invalidateSettingsCache: async () => undefined,
}))
vi.mock('@/lib/server/secret-key', () => ({ activeSecretKey: () => 'a'.repeat(64) }))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 100 }),
  getClientIp: () => '127.0.0.1',
}))
vi.mock('@/lib/server/domains/teams', () => ({ addPrincipalToDefaultTeam: vi.fn() }))
vi.mock('@/lib/server/domains/settings/tier-limits.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/tier-limits.service')>()),
  getTierLimits: async () =>
    (await import('@/lib/server/domains/settings/tier-limits.types')).OSS_TIER_LIMITS,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/plan-limits/plan-limits.service')>()),
  openBoardIds: async () => null,
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.service')>()),
  isFeatureEnabled: async () => true,
  getMainLanguage: async () => 'en',
}))

const fixture = await createDbTestFixture()
const dir = await mkdtemp(join(tmpdir(), 'quackback-rest-'))
const packageRoot = resolve(__dirname, '../../../../../../../../packages/cli')
const binary = join(dir, 'quackback.js')
const execute = promisify(execFile)
const workspaceId = createId('workspace')
const boardId = createId('board')
const categoryId = createId('kb_category')
const authorId = createId('principal')
let origin = '',
  key = ''
let keyId: ReturnType<typeof createId<'api_key'>>
type Handler = (ctx: { request: Request; params: Record<string, string> }) => Promise<Response>
const routes: Record<string, unknown> = {
  me: identity,
  boards: listBoards,
  posts: listPosts,
  principals: members,
  tags,
  statuses,
  'help-center/categories': categoriesRoute,
  'help-center/articles': articlesRoute,
  'help-center/articles/:articleId': articleRoute,
  changelog: changelogRoute,

  'imports/websites': sitePlan,
  'changelog/releases': release,
  'changelog/:entryId': changelogEntryRoute,
  'imports/plans': plan,
  'imports/plans/:planId': review,
  'imports/runs': apply,
  'imports/runs/:runId': status,
  'imports/runs/:runId/report': verify,
  'settings/:area': area,
  'settings/receipts/:receiptId/undo': undo,
}
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url!, origin)
    const path = url.pathname.slice('/api/v1/'.length).split('/')
    const params: Record<string, string> = {}
    const found = Object.keys(routes).find((name) => {
      const parts = name.split('/')
      return (
        parts.length === path.length &&
        parts.every((part, i) => {
          if (!part.startsWith(':')) return part === path[i]
          params[part.slice(1)] = path[i]
          return true
        })
      )
    })
    if (!found) {
      res.writeHead(404).end()
      return
    }
    const route = routes[found] as { options: { server: { handlers: Record<string, Handler> } } }
    const handler = route.options.server.handlers[req.method!]
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const request = new Request(url, {
      method: req.method,
      headers: req.headers as Record<string, string>,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    })
    const response = await maybeCompress(
      await handler({ request, params }),
      request.headers.get('accept-encoding') ?? ''
    )
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(Buffer.from(await response.arrayBuffer()))
  } catch {
    res.writeHead(500).end()
  }
})
beforeAll(async () => {
  await execute(process.execPath, ['scripts/build.mjs', dir], { cwd: packageRoot })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Test server requires loopback TCP')
  origin = 'http://127.0.0.1:' + address.port
})
beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  const userId = createId('user')
  await testDb.insert(user).values({ id: userId, name: 'Teammate', email: userId + '@example.org' })
  await testDb
    .insert(principal)
    .values({ id: authorId, userId, role: 'admin', type: 'user', createdAt: new Date() })
  await testDb.insert(settings).values({
    id: workspaceId,
    name: 'Example',
    slug: workspaceId,
    createdAt: new Date(),
    brandingConfig: '{}',
    widgetConfig: '{}',
    metadata: '{}',
    featureFlags: '{}',
    portalConfig: '{}',
  })
  await testDb.insert(boards).values({
    id: boardId,
    name: 'Team',
    slug: 'board-' + boardId,
    access: { ...DEFAULT_BOARD_ACCESS, view: 'team' },
  })
  await testDb
    .insert(helpCenterCategories)
    .values({ id: categoryId, name: 'Help', slug: categoryId })
  const created = await createApiKey({ name: 'Temporary CLI test key' }, authorId)
  key = created.plainTextKey
  keyId = created.apiKey.id
  emit.mockClear()
  websiteFetch.mockReset()
})
afterEach(() => fixture.rollback())
afterAll(async () => {
  server.closeAllConnections()
  server.close()
  await fixture.close()
  await rm(dir, { recursive: true, force: true })
})

async function cli(args: string[], expected = 0) {
  const outcome = await execute(process.execPath, [binary, ...args], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      HOME: dir,
      USERPROFILE: dir,
      SystemRoot: process.env.SystemRoot,
      QUACKBACK_URL: origin,
      QUACKBACK_API_KEY: key,
      XDG_CONFIG_HOME: join(dir, 'config'),
    },
  }).then(
    (v) => ({ ...v, code: 0 }),
    (e) => ({ code: e.code, stdout: String(e.stdout), stderr: String(e.stderr) })
  )
  expect(outcome.stdout.includes(key) || outcome.stderr.includes(key)).toBe(false)
  expect(outcome.stderr).toBe('')
  expect(outcome.code, outcome.stdout.slice(0, 1000)).toBe(expected)
  return JSON.parse(outcome.stdout)
}
const file = (name: string, value: unknown) =>
  writeFile(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value))
const json = async (name: string) => JSON.parse(await readFile(join(dir, name), 'utf8'))

it('authenticates before decoding inputs and reports mapping issues without returning customer data', async () => {
  const url = origin + '/api/v1/imports/plans'
  const headers = { 'content-type': 'application/json' }
  const unauthenticated = await fetch(url, { method: 'POST', headers, body: '{broken' })
  expect(unauthenticated.status).toBe(401)
  const invalid = await fetch(url, {
    method: 'POST',
    headers: { ...headers, Authorization: 'Bearer ' + key },
    body: '{broken',
  })
  expect(invalid.status).toBe(400)
  expect(await invalid.json()).toMatchObject({ error: { code: 'INVALID_IMPORT' } })
  await file('bad-status.csv', 'id,title,author_name,status\n1,Title,Name,dont-print-this-status\n')
  await file('bad-map.json', {
    version: 1,
    source: 'csv:test',
    columns: {},
    targetBoardId: boardId,
    visibility: 'private',
  })
  const error = await cli(
    ['import', 'plan', 'bad-status.csv', '--map', 'bad-map.json', '--out', 'bad-plan.json'],
    1
  )
  expect(error.error).toMatchObject({
    code: 'import_status',
    record: 1,
    serverCode: 'IMPORT_STATUS',
  })
  expect(error.error.hint).toContain('statuses list')
  expect(JSON.stringify(error)).not.toContain('dont-print-this-status')
})

it('migrates a Canny selection, safely replays, reads two pages and rejects a revoked key', async () => {
  const me = await cli(['auth', 'status'])
  expect(me.data.identity).toMatchObject({
    workspaceId,
    keyKind: 'personal',
    capabilities: { importPosts: true },
    deployment: { hosting: 'self-hosted', entitlements: { aiDrafts: true, auditLog: true } },
  })
  const boards = await cli(['boards', 'list'])
  expect(boards.data.some((b: { id: string }) => b.id === boardId)).toBe(true)
  expect(
    (await cli(['statuses', 'list'])).data.some((s: { isDefault: boolean }) => s.isDefault)
  ).toBe(true)
  await cli(['tags', 'list'])
  await file(
    'export.csv',
    'Post ID,Post Title,Post Detail,Post Author,Post Author Email,Score (Total Votes)\n001,Search,text,Test,person@example.org,21\n002,Summary,body,Other,other@example.org,4\n'
  )
  await cli(['import', 'inspect', 'export.csv', '--write-map', 'map.json'])
  await file('map.json', {
    ...(await json('map.json')),
    source: 'canny:test',
    targetBoardId: boardId,
    visibility: 'private',
  })
  const planArgs = ['import', 'plan', 'export.csv', '--map', 'map.json', '--exit-code', '--out']
  const first = await cli([...planArgs, 'transfer.json'], 10)
  expect(first.data.totals).toMatchObject({ create: 2 })
  expect(JSON.stringify(await json('transfer.json'))).not.toMatch(
    /person@example.org|Summary|Search/
  )
  expect(await testDb.select().from(posts).where(eq(posts.boardId, boardId))).toHaveLength(0)
  const apply = ['import', 'apply', 'transfer.json', '--yes']
  const id = (await cli(apply)).data.runId
  expect((await cli(apply)).data.runId).toBe(id)
  expect((await cli(['import', 'status', id])).data.status).toBe('completed')
  const result = await cli(['import', 'verify', id, '--report', 'report.json'])
  expect(result.meta).toMatchObject({ matched: 2, complete: true })
  expect((await json('report.json')).data.records).toHaveLength(2)
  const list = await cli([
    'posts',
    'list',
    '--board',
    boardId,
    '--sort',
    'votes',
    '--all',
    '--limit',
    '1',
    '--fields',
    'title,voteCount',
  ])
  expect(list.data).toEqual([
    { title: 'Search', voteCount: 21 },
    { title: 'Summary', voteCount: 4 },
  ])
  expect(list.meta.pagination.pages).toBe(2)
  const again = await cli([...planArgs, 'again.json'])
  expect(again.data.totals).toMatchObject({ create: 0, unchanged: 2 })
  // PostgreSQL keeps microseconds. Two identical sort keys must page by
  // the tiebreaking ID, even if a JS Date would truncate the timestamp.
  await testDb
    .update(posts)
    .set({ createdAt: sql`'2025-07-01 12:00:00.123456Z'::timestamptz`, voteCount: 7 })
    .where(eq(posts.boardId, boardId))
  for (const sort of ['newest', 'oldest', 'votes']) {
    const tied = await cli([
      'posts',
      'list',
      '--board',
      boardId,
      '--sort',
      sort,
      '--limit',
      '1',
      '--all',
      '--fields',
      'id',
    ])
    expect(tied.data).toHaveLength(2)
    expect(tied.data[0].id).not.toBe(tied.data[1].id)
  }
  expect(emit).not.toHaveBeenCalled()
  await testDb.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, keyId))
  expect((await cli(['auth', 'status'], 4)).data.status).toBe('rejected')
})

it('imports local Markdown with cyclic references as unpublished drafts', async () => {
  const people = (await cli(['members', 'list'])).data
  expect(people).toContainEqual(expect.objectContaining({ id: authorId, name: 'Teammate' }))
  expect(JSON.stringify(people)).not.toContain('@example.org')
  await mkdir(join(dir, 'docs'))
  await file('docs/one.md', '# One\n[Next](two.md)')
  await file('docs/two.md', '# Two\n[Start](one.md)')
  await cli(['import', 'inspect', 'docs', '--write-map', 'docs.json'])
  await file('docs.json', {
    ...(await json('docs.json')),
    source: 'git:docs',
    targetCategoryId: categoryId,
    authorId,
  })
  const plan = await cli(['import', 'plan', 'docs', '--map', 'docs.json', '--out', 'drafts.json'])
  expect(plan.data.destination.visibility).toBe('draft')
  const applied = await cli(['import', 'apply', 'drafts.json', '--yes'])
  const result = await cli(['import', 'verify', applied.data.runId])
  expect(result.meta.matched).toBe(2)
  const articles = await testDb
    .select()
    .from(helpCenterArticles)
    .where(eq(helpCenterArticles.categoryId, categoryId))
  expect(articles).toHaveLength(2)
  const categories = await cli(['categories', 'list'])
  expect(categories.data).toContainEqual(
    expect.objectContaining({ id: categoryId, articleCount: 2 })
  )
  const drafts = await cli([
    'articles',
    'list',
    '--status',
    'draft',
    '--category',
    categoryId,
    '--all',
    '--limit',
    '1',
  ])
  expect(drafts.data).toHaveLength(2)
  expect(drafts.meta.pagination.pages).toBe(2)
  const detail = await cli([
    'articles',
    'get',
    drafts.data[0].id,
    '--locale',
    'fr',
    '--fields',
    'id,locale,requestedLocale,fallback,content',
  ])
  expect(detail.data).toMatchObject({
    id: drafts.data[0].id,
    locale: 'en',
    requestedLocale: 'fr',
    fallback: true,
    content: expect.stringContaining('/hc/en/articles/'),
  })
  for (const article of articles) {
    expect(article.publishedAt).toBeNull()
    expect(article.content).toContain('/hc/en/articles/')
  }
  expect(emit).not.toHaveBeenCalled()
})

it('previews, applies and undoes a real welcome message patch', async () => {
  const get = ['settings', 'get', 'messenger']
  const original = (await cli(get)).data.value
  await file('patch.json', { welcomeMessage: 'Test welcome' })
  await cli(
    [
      'settings',
      'plan',
      'messenger',
      '--file',
      'patch.json',
      '--out',
      'change.json',
      '--exit-code',
    ],
    10
  )
  expect((await cli(get)).data.value).toEqual(original)
  const result = await cli(['settings', 'apply', 'change.json', '--yes'])
  expect((await cli(get)).data.value).toEqual({ ...original, welcomeMessage: 'Test welcome' })
  await cli(['settings', 'apply', 'change.json', '--yes'], 1)
  await cli(['settings', 'undo', result.data.receipt.id, '--yes'])
  expect((await cli(get)).data.value).toEqual(original)
})

it('publishes with an explicit confirmation and returns the original release on repeat', async () => {
  await file('notes.md', 'A short **release**.\n')
  const args = [
    'changelog',
    'publish',
    '--key',
    'example/product@v1.0.0',
    '--title',
    'First release',
    '--file',
    'notes.md',
  ]
  expect((await cli(args, 3)).error.code).toBe('confirmation_required')
  const first = await cli([...args, '--yes'])
  expect(first.data.id).toMatch(/^changelog_/)
  const feed = await cli(['changelog', 'list', '--published', 'true', '--locale', 'fr'])
  expect(feed.data).toContainEqual(
    expect.objectContaining({ id: first.data.id, title: 'First release', fellBack: true })
  )
  const entry = await cli(['changelog', 'get', first.data.id, '--fields', 'title,language'])
  expect(entry.data.title).toBe('First release')
  expect((await cli([...args, '--yes'])).data).toEqual(first.data)
  await file('notes.md', 'Updated text')
  expect((await cli([...args, '--yes'], 1)).error.code).toBe('release_key_conflict')
  expect(announce).toHaveBeenCalledTimes(1)
  const extraId = createId('changelog')
  const createdAt = sql`'2025-07-01 12:00:00.123456Z'::timestamptz`
  await testDb
    .update(changelogEntries)
    .set({ createdAt })
    .where(eq(changelogEntries.id, first.data.id))
  await testDb.insert(changelogEntries).values({
    id: extraId,
    title: 'Second release',
    principalId: authorId,
    content: 'Follow up',
    createdAt,
    publishedAt: new Date(),
  })
  const tied = await cli([
    'changelog',
    'list',
    '--published',
    'true',
    '--all',
    '--limit',
    '1',
    '--fields',
    'id',
  ])
  expect(tied.data).toEqual(expect.arrayContaining([{ id: first.data.id }, { id: extraId }]))
})

it('discovers a synthetic public site through the worker and applies its pinned drafts without refetching', async () => {
  const root = 'https://docs.example.org/guide/'
  const plan = [
    'import',
    'plan',
    root,
    '--from',
    'docusaurus',
    '--map',
    'site.json',
    '--out',
    'site-plan.json',
    '--report',
    'site-inventory.json',
  ]
  await file('site.json', {
    version: 1,
    columns: {},
    source: 'site:guide',
    targetCategoryId: categoryId,
    authorId,
  })
  const pages: Record<string, [string, string]> = {
    '/robots.txt': ['text/plain', 'User-agent: *\nAllow: /'],
    '/sitemap.xml': [
      'application/xml',
      '<urlset><url><loc>' + root + 'install</loc></url></urlset>',
    ],
    '/guide/': [
      'text/html',
      '<nav><a href="./install">Install</a></nav><article><h1>Welcome</h1><p>Read <a href="./old">the instructions</a>.</p></article>',
    ],
    '/guide/install': [
      'text/html',
      '<article><h1>Installation</h1><p>Return to <a href="./">the overview</a>.</p></article>',
    ],
  }
  websiteFetch.mockImplementation(async (url: string) => {
    if (url === root + 'old')
      return new Response(null, { status: 301, headers: { location: './install' } })
    const [bodyType, body] = pages[new URL(url).pathname]!
    return new Response(body, { headers: { 'content-type': bodyType } })
  })
  const result = await cli(plan)
  expect(websiteFetch).toHaveBeenCalledTimes(5)
  for (const [url, options] of websiteFetch.mock.calls) {
    expect(new URL(url).origin).toBe('https://docs.example.org')
    expect(options).toMatchObject({ method: 'GET', onOverflow: 'error', maxResponseBytes: 1048576 })
    expect(Object.keys(options.headers).sort()).toEqual(['accept', 'accept-encoding', 'user-agent'])
    expect(JSON.stringify(options)).not.toContain(key)
  }
  expect(result.data.totals).toEqual({ rows: 2, create: 2, unchanged: 0 })
  expect(result.meta.discovery).toMatchObject({
    complete: true,
    urlsInSitemap: 1,
    urlsInNavigation: 1,
  })
  expect(
    await testDb
      .select()
      .from(helpCenterArticles)
      .where(eq(helpCenterArticles.categoryId, categoryId))
  ).toHaveLength(0)
  expect(JSON.stringify(await json('site-plan.json'))).not.toMatch(
    /Installation|instructions|docs\.example\.org/
  )
  expect((await cli([...plan.slice(0, 7), '--out', 'other-plan.json'], 1)).error.code).toBe(
    'rate_limited'
  )
  const inventory = await json('site-inventory.json')
  expect(inventory.meta.planId).toBe(result.data.planId)
  const applied = await cli(['import', 'apply', 'site-plan.json', '--yes'])
  const check = ['import', 'verify', applied.data.runId, '--inventory']
  const verified = await cli([...check, 'site-inventory.json', '--report', 'redirects.json'])
  expect((await json('redirects.json')).data.urls).toEqual(verified.data.urls)
  await file('tampered.json', {
    ...inventory,
    data: { ...inventory.data, root: 'https://other.example.org/' },
  })
  expect((await cli([...check, 'tampered.json'], 1)).error.code).toBe('inventory_mismatch')
  expect(verified.data.urls).toContainEqual(
    expect.objectContaining({
      sourceUrl: root + 'old',
      redirect: true,
      targetPath: verified.data.records[1].targetPath,
      sourceKey: verified.data.records[1].sourceKey,
    })
  )
  for (const [index, page] of inventory.data.pages.entries()) {
    if (page.status === 'redirect') continue
    expect(verified.data.urls[index]).toMatchObject({
      sourceUrl: 'https://docs.example.org' + page.path,
      sourceKey: page.sourceKey,
      targetPath: verified.data.records[index].targetPath,
      match: 'matched',
    })
    expect(verified.data.records[index]).toMatchObject({
      match: 'matched',
      sourceKey: page.sourceKey,
      targetPath: expect.stringMatching(/^\/hc\/en\/articles\//),
    })
  }
  const rows = await testDb
    .select()
    .from(helpCenterArticles)
    .where(eq(helpCenterArticles.categoryId, categoryId))
  expect(rows).toHaveLength(2)
  expect(rows.every((row) => !row.publishedAt && row.content.includes('/hc/en/articles/'))).toBe(
    true
  )
  expect(websiteFetch).toHaveBeenCalledTimes(5)
  expect(emit).not.toHaveBeenCalled()
})

it('does not fetch for an invalid destination or stage when a required page is private', async () => {
  const root = 'https://docs.example.org/'
  const map = {
    version: 1,
    columns: {},
    source: 'site:docs',
    targetCategoryId: categoryId,
    authorId,
  }
  const args = [
    'import',
    'plan',
    root,
    '--from',
    'website',
    '--map',
    'map-site.json',
    '--out',
    'no-plan.json',
  ]
  await file('map-site.json', { ...map, targetCategoryId: createId('kb_category') })
  expect((await cli(args, 1)).error.serverCode).toBe('IMPORT_CATEGORY_NOT_FOUND')
  expect(websiteFetch).not.toHaveBeenCalled()
  await file('map-site.json', map)
  websiteFetch.mockImplementation(
    async (url: string) => new Response(null, { status: url === root ? 403 : 404 })
  )
  const result = await cli(args, 11)
  expect(result.meta.discovery.pages).toEqual([{ path: '/', status: 'login' }])
  expect(result.meta.planWritten).toBe(false)
  await expect(json('no-plan.json')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(
    await testDb
      .select()
      .from(helpCenterArticles)
      .where(eq(helpCenterArticles.categoryId, categoryId))
  ).toHaveLength(0)
})
