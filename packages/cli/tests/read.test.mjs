import test from 'node:test'
import { strict as assert } from 'node:assert'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const board = 'board_' + suffix
const first = {
  id: 'post_' + suffix,
  title: 'Offline mode',
  content: 'Do not print this body',
  voteCount: 45,
  ownerId: null,
}
const second = { ...first, id: first.id.slice(0, -1) + 'r', title: 'Better inbox' }
const page = (rows, cursor = null, hasMore = !!cursor) => ({
  data: rows,
  meta: { pagination: { cursor, hasMore } },
})
const list = ['posts', 'list']

test('human tables fit terminal columns, preserve IDs and leave JSON intact', async (t) => {
  const { cli, file } = await sandbox(t)
  const command = (await cli(['commands', '--human'])).stdout
  assert.match(command, /posts list · read · read:feedback/)
  assert.ok(command.split('\n').every((line) => line.length <= 80))
  const publish = (await cli(['commands', 'changelog', 'publish', '--human'])).stdout
  assert.match(publish, /--key <repository@tag>  +Stable/)
  // An example is one line, so a person can copy it.
  assert.ok(
    publish.split('\n').every((line) => line.length <= 80 || line.startsWith('  quackback '))
  )
  const sources = (await cli(['import', 'sources', '--human'])).stdout.trimEnd().split('\n')
  assert.ok(sources.every((line) => line.length <= 80))
  assert.ok(sources.length <= 100)
  const rows = [
    { ...first, title: '新機能 🦆' },
    { ...second, title: 'Cafe\u0301' },
  ]
  const { env } = await mock(t, (_, send) => send(page(rows)))
  const fields = [...list, '--fields', 'id,title,voteCount']
  const human = async (extra = {}) =>
    (await cli([...fields, '--human'], { env: { ...env, ...extra } })).stdout.trimEnd()
  const width = (line) => line.replaceAll('\u0301', '').replace(/[新機能]/g, 'xx').length
  const checkAlignment = (text) => {
    const [header, ...items] = text.split('\n')
    assert.equal(items.length, rows.length)
    for (const line of items) {
      assert.equal(width(line.slice(0, line.lastIndexOf('45'))), header.indexOf('voteCount'))
    }
  }
  checkAlignment(await human())
  rows[0].title = '🦆'.repeat(70)
  rows[1].title = 'A' + rows[0].title
  const clipped = await human()
  checkAlignment(clipped)
  assert.match(clipped, /🦆…/)
  assert.doesNotMatch(clipped, /\ufffd/)
  const setup = await file(
    'narrow.cjs',
    "Object.defineProperty(process.stdout, 'columns', {value: 40})"
  )
  const narrow = await human({ NODE_OPTIONS: '--require "' + setup + '"' })
  assert.ok(narrow.includes(first.id) && narrow.includes(second.id))
  assert.ok(narrow.split('\n').every((line) => width(line) <= 40))
  assert.equal((await cli([...fields, '--json'], { env })).data[0].title, rows[0].title)
})

test('offline query discovery matches the usable flags and fields', async (t) => {
  const { cli } = await sandbox(t)
  const result = await cli(['commands', '--search', 'top feature requests'])
  assert.deepEqual(result.data[0].path, ['posts', 'list'])
  const schema = (await cli(['commands', 'posts', 'list'])).data
  assert.equal(schema.scope, 'read:feedback')
  assert.equal(schema.permission, 'post.view_private')
  assert.ok(schema.flags.some((f) => f.flag === '--all'))
  assert.ok(schema.output.fields.includes('voteCount'))
  assert.equal(schema.effect, 'read')
})

test('a paginated read uses the selected filters, fields, credentials and cursor', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) =>
    send(url.searchParams.has('cursor') ? page([second]) : page([first], first.id))
  )
  const args = [
    ...list,
    '--sort',
    'votes',
    '--board',
    board,
    '--tags',
    'post_tag_' + suffix,
    '--search',
    'SSO & "MFA"',
    '--from',
    '2026-11-01',
    '--to',
    '2026-12-10',
    '--status',
    'in-progress',
    '--limit',
    '1',
    '--fields',
    'id,title,voteCount',
  ]
  const once = await cli(args, { env })
  assert.equal(once.meta.complete, false)
  assert.equal(once.meta.pagination.cursor, first.id)
  assert.equal(once.meta.pagination.pages, 1)
  assert.deepEqual(once.data, [{ id: first.id, title: first.title, voteCount: first.voteCount }])
  const result = await cli([...args, '--all'], { env })
  assert.deepEqual(
    result.data.map((row) => row.id),
    [first.id, second.id]
  )
  assert.equal(result.meta.pagination.hasMore, false)
  assert.equal(result.meta.complete, true)
  assert.equal(result.meta.pagination.pages, 2)
  assert.equal(calls.length, 3)
  for (const c of calls) {
    assert.equal(c.method, 'GET')
    assert.equal(c.headers.authorization, 'Bearer ' + env.QUACKBACK_API_KEY)
    assert.equal(c.headers['x-import-mode'], undefined)
    assert.equal(c.url.pathname, '/api/v1/posts')
    assert.equal(c.url.searchParams.get('boardId'), board)
    assert.equal(c.url.searchParams.get('tagIds'), 'post_tag_' + suffix)
    assert.equal(c.url.searchParams.get('status'), 'in-progress')
    assert.equal(c.url.searchParams.get('search'), 'SSO & "MFA"')
    assert.equal(c.url.searchParams.get('dateFrom'), '2026-11-01')
    assert.equal(c.url.searchParams.get('dateTo'), '2026-12-10')
    assert.equal(c.url.searchParams.get('sort'), 'votes')
    assert.equal(c.url.searchParams.get('limit'), '1')
  }
  assert.equal(calls[2].url.searchParams.get('cursor'), first.id)
  assert.equal(calls[2].url.searchParams.get('strictCursor'), 'true')
  const human = await cli([...list, '--human'], { env })
  assert.match(human.stdout, new RegExp(first.id))
  assert.doesNotMatch(human.stdout, /print this body/)
})

test('bounded traversal reports missing or repeated cursors and keeps partial results on errors', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, ({ url }, send) => {
    const mode = url.searchParams.get('search')
    if (!url.searchParams.has('cursor')) return send(page([first], first.id))
    if (mode === 'missing') return send(page([second], null, true))
    if (mode === '403') return send({ error: { code: 'FORBIDDEN' } }, 403)
    if (mode === 'malformed') return send({ data: [second] })
    if (mode === 'dup') return send(page([first], second.id))
    if (mode === 'empty') return send(page([]))
    send(page([second], first.id))
  })
  const cap = await cli([...list, '--all', '--max-pages', '1'], { env, code: 11 })
  assert.equal(cap.data.length, 1)
  assert.equal(cap.meta.pagination.cursor, first.id)
  for (const mode of ['missing', 'repeat', '403', 'malformed', 'dup']) {
    const result = await cli([...list, '--all', '--search', mode], { env, code: 11 })
    assert.equal(result.meta.complete, false)
    assert.equal(result.data.length, ['403', 'dup'].includes(mode) ? 1 : 2)
    assert.equal(result.error.code, mode === '403' ? 'forbidden' : 'incomplete_results')
    if (mode !== '403') {
      assert.equal(result.meta.pagination.hasMore, null)
      assert.equal(result.meta.pagination.cursor, null)
    }
  }
  const empty = await cli([...list, '--all', '--search', 'empty'], { env, code: 11 })
  assert.match(empty.error.message, /promised another page/)
  assert.equal(empty.meta.complete, false)
  assert.equal(empty.meta.pagination.pages, 2)
  assert.equal(empty.meta.pagination.hasMore, null)
  assert.equal(empty.meta.pagination.cursor, null)
  assert.deepEqual(
    empty.data.map((r) => r.id),
    [first.id]
  )
  const resume = await cli([...list, '--cursor', first.id, '--search', 'dup'], { env, code: 11 })
  assert.equal(resume.meta.complete, false)
  assert.deepEqual(resume.data, [])
})

test('older article servers cannot silently drop requested locales or claim exhaustive search', async (t) => {
  const { cli } = await sandbox(t)
  const one = { id: 'article_' + suffix, title: 'First guide' }
  const two = { ...one, id: one.id.slice(0, -1) + 'r', title: 'Other guide' }
  let current = false
  const { env } = await mock(t, ({ url }, send) => {
    const next = url.searchParams.has('cursor')
    const record = next ? two : one
    const result = page([current ? { ...record, locale: 'de' } : record], next ? null : one.id)
    if (current) result.meta.pagination.searchMode = 'keyword'
    send(result)
  })
  const args = ['articles', 'list', '--search', 'guide', '--limit', '1']
  const once = await cli(args, { env })
  assert.equal(once.meta.pagination.mode, 'limited')
  assert.equal(once.meta.complete, false)
  assert.equal(once.meta.pagination.cursor, one.id)
  assert.equal(once.meta.pagination.hasMore, true)
  const old = await cli([...args, '--all'], { env, code: 11 })
  assert.equal(old.meta.complete, false)
  assert.equal(old.meta.pagination.hasMore, null)
  assert.match(old.error.message, /without --search/)
  assert.deepEqual(old.data, [one, two])
  const missing = await cli([...args, '--fields', 'id,locale'], { env, code: 1 })
  assert.equal(missing.error.code, 'article_locale_unavailable')
  assert.match(missing.error.hint, /articles get/)
  current = true
  const now = await cli([...args, '--fields', 'id,locale', '--all'], { env })
  assert.equal(now.meta.pagination.mode, 'cursor')
  assert.equal(now.meta.pagination.hasMore, false)
  assert.equal(now.meta.complete, true)
  assert.deepEqual(
    now.data,
    [one, two].map(({ id }) => ({ id, locale: 'de' }))
  )
})

test('invalid IDs, flags, filters and API paths are rejected before network access', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send({ data: [] }))
  const invalid = [
    [...list, '--board', first.id],
    [...list, '--sort', 'popularity'],
    [...list, '--tags', board],
    [...list, '--tags', 'post_tag_' + suffix + ',post_tag_' + suffix],
    ['articles', 'get', 'article_' + suffix, '--locale', '../malformed'],
    ['articles', 'list', '--locale', 'es'],
    [...list, '--limit', '0'],
    [...list, '--max-pages', '12'],
    [...list, '--cursor', '../../'],
    [...list, '--fields', 'hidden'],
    [...list, '--fields', 'id,id'],
    [...list, '--from', '2026-02-31'],
    [...list, '--from', '2026-11-18', '--to', '2026-11-17'],
    ['tickets', 'list', '--cursor', first.id],
    [...list, '--from', '2024-02-29T23:59:59.999700Z', '--to', '2024-02-29T23:59:59.999699Z'],
    [...list, '--from', '2024-02-29T23:59:59.9997003Z'],
    [...list, '--to', '0099-01-01'],
    ['boards', 'list', '--cursor', first.id],
    ['posts', 'get', board],
    ['articles', 'list', '--category', board],
    ['changelog', 'list', '--published', 'yes'],
    ...[
      '/setup',
      '/statuses/heartbeat',
      '/roadmaps?method=DELETE',
      'https://example.org',
      '/../roadmaps',
      '//roadmaps',
    ].map((path) => ['api', 'get', path]),
  ]
  // Each invocation starts Node. Keep the cases serial on small CI runners.
  for (const args of invalid) {
    assert.equal((await cli(args, { env, code: 2 })).error.code, 'invalid_usage')
  }
  const preview = await cli(['api', 'get', '/roadmaps', '--dry-run'])
  assert.equal(preview.meta.sent, false)
  assert.equal(calls.length, 0)
})

test('lookup reads and cross-product lists restrict the shape, route and continuation support', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId: 'workspace_' + suffix,
          principalId: 'principal_' + suffix,
          scopePrincipalId: null,
          keyKind: 'personal',
          scopes: ['read:article'],
          capabilities: { articleManage: false },
        },
      })
    const [resource, id] = url.pathname.slice(8).replace('help-center/', '').split('/')
    const prefix = {
      articles: 'article',
      categories: 'kb_category',
      tickets: 'ticket',
      changelog: 'changelog',
      boards: 'board',
      posts: 'post',
      roadmaps: 'roadmap',
    }[resource]
    const entry = {
      id: prefix + '_' + suffix,
      title: 'Terminal\u001b[31m injection\nmessage',
      name: 'Filtered',
      ...(resource === 'boards' ? { audience: { kind: 'team' } } : {}),
      internal: 'surprise',
      content: 'secret',
    }
    send(id ? { data: entry } : page([entry]))
  })
  for (const [resource, prefix] of Object.entries({
    articles: 'article',
    changelog: 'changelog',
    posts: 'post',
    tickets: 'ticket',
  })) {
    const id = prefix + '_' + suffix
    const data = (await cli([resource, 'get', id], { env })).data
    assert.equal(data.id, id)
    assert.equal(data.internal, undefined)
  }
  const a = await cli(
    [
      'articles',
      'list',
      '--category',
      'kb_category_' + suffix,
      '--status',
      'published',
      '--search',
      'Intro',
    ],
    { env }
  )
  assert.equal(a.data[0].content, undefined)
  assert.equal(calls.at(-1).url.pathname, '/api/v1/help-center/articles')
  assert.equal(calls.at(-1).url.searchParams.get('categoryId'), 'kb_category_' + suffix)
  assert.equal(
    (await cli(['articles', 'list', '--status', 'draft'], { env, code: 1 })).error.code,
    'draft_access_required'
  )
  await cli(['articles', 'get', 'article_' + suffix, '--locale', 'pt-BR'], { env })
  assert.equal(calls.at(-1).url.searchParams.get('locale'), 'pt-BR')
  await cli(['changelog', 'list', '--locale', 'de'], { env })
  assert.equal(calls.at(-1).url.searchParams.get('locale'), 'de')
  const tickets = await cli(['tickets', 'list', '--limit', '3'], { env })
  assert.deepEqual(tickets.meta.pagination, {
    mode: 'cursor',
    pages: 1,
    hasMore: false,
    cursor: null,
  })
  const [teamBoard] = (await cli(['boards', 'list'], { env })).data
  assert.equal(teamBoard.id, board)
  assert.equal(teamBoard.audience.kind, 'team')
  const boardList = (await cli(['boards', 'list', '--human'], { env })).stdout
  assert.ok(boardList.includes(board))
  assert.match(boardList, /audience[\s\S]*"kind":"team"/)
  assert.equal((await cli(['categories', 'list'], { env })).data[0].name, 'Filtered')
  assert.equal((await cli(['api', 'get', '/roadmaps'], { env })).data[0].id, 'roadmap_' + suffix)
  const human = await cli(['changelog', 'list', '--published', 'false', '--human'], { env })
  assert.doesNotMatch(human.stdout, /\x1b|\nmessage/)
  assert.equal(calls.at(-1).url.searchParams.get('published'), 'false')
})

test('credential selection is explicit and ignores project files', async (t) => {
  const { cli, file } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send(page([])))
  await file(
    '.env',
    'QUACKBACK_URL=' + env.QUACKBACK_URL + '\nQUACKBACK_API_KEY=' + env.QUACKBACK_API_KEY
  )
  assert.equal((await cli(list, { code: 3 })).error.code, 'credentials_required')
  for (const opts of [
    { ...env, QUACKBACK_PROFILE: 'test' },
    { QUACKBACK_URL: env.QUACKBACK_URL },
    { QUACKBACK_API_KEY: 'secret' },
  ]) {
    assert.equal((await cli(list, { env: opts, code: 2 })).error.code, 'invalid_usage')
  }
  assert.equal(
    (await cli([...list, '--profile', 'work'], { env, code: 2 })).error.code,
    'invalid_usage'
  )
  for (const origin of [
    'http://other.test',
    'https://name:secret@other.test',
    'https://host/path',
    'https://host/../',
    'https://host?x',
    'https://host#x',
    'file:///tmp',
  ]) {
    const r = await cli(list, { env: { ...env, QUACKBACK_URL: origin }, code: 2 })
    assert.equal(r.error.code, 'invalid_usage')
    assert.doesNotMatch(JSON.stringify(r), /secret/)
  }
  assert.equal(calls.length, 0)
})

test('a limit missing from billing usage does not send the caller there', async (t) => {
  const { cli } = await sandbox(t)
  for (const limit of ['maxStatusMonitorLocations', 'apiRequestsPerMinute', 'unrecognized']) {
    const { env, calls } = await mock(t, (_, send) =>
      send({ error: 'tier_limit_exceeded', limit, current: 2, max: 2 }, 402)
    )
    const { error } = await cli(list, { env, code: 1 })
    assert.equal(calls.length, 1)
    assert.equal(error.code, 'tier_limit_exceeded')
    assert.match(error.hint, /administrator/)
    assert.doesNotMatch(error.hint, /billing usage|unrecognized/)
  }
})

test('plan limits name the resource and usage without retrying the request', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) =>
    send(
      {
        error: 'tier_limit_exceeded',
        limit: 'maxBoards',
        current: 4,
        max: 1,
        message: 'server text',
      },
      402,
      { 'x-request-id': 'req-cap' }
    )
  )
  const { error } = await cli(list, { env, code: 1 })
  assert.equal(calls.length, 1)
  assert.equal(error.code, 'tier_limit_exceeded')
  assert.equal(error.serverCode, 'tier_limit_exceeded')
  assert.equal(error.limit, 'maxBoards')
  assert.equal(error.current, 4)
  assert.equal(error.max, 1)
  assert.equal(error.requestId, 'req-cap')
  assert.equal(error.retryable, false)
  assert.match(error.message, /board limit of 1.+usage is 4/)
  assert.match(error.hint, /quackback billing usage/)
  assert.equal(error.serverMessage, 'server text')
  assert.equal(error.untrusted, true)
  assert.doesNotMatch(error.message + error.hint, /server text/)
})

test('a disabled feature names known plans without disclosing upgrade links or retrying', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) =>
    send(
      {
        error: 'entitlement_required',
        entitlement: 'auditLog',
        currentPlan: 'business',
        requiredPlan: 'enterprise',
        message: 'private workspace message',
        upgradeUrl: 'https://private.example/checkout',
        requiredPlanName: 'private pricing',
        currentPlanName: 'private contract',
        limit: 'auditLog',
      },
      402,
      { 'x-request-id': 'req-feature' }
    )
  )
  const { error } = await cli(['audit', 'list', '--no-input', '--json'], { env, code: 1 })
  assert.equal(error.code, 'entitlement_required')
  assert.equal(error.serverCode, error.code)
  assert.equal(error.requestId, 'req-feature')
  assert.equal(error.entitlement, 'auditLog')
  assert.equal(error.currentPlan, 'business')
  assert.equal(error.requiredPlan, 'enterprise')
  assert.equal(error.limit, undefined)
  assert.equal(error.retryable, false)
  assert.match(error.message, /audit log.+Business.+Enterprise/)
  assert.match(error.hint, /billing administrator.+quackback billing status/)
  const { stdout, stderr } = await cli(['audit', 'list', '--human'], { env, code: 1 })
  assert.equal(stdout, '')
  assert.ok(stderr.includes(error.message))
  assert.ok(stderr.includes(error.hint))
  assert.equal(error.serverMessage, 'private workspace message')
  assert.match(stderr, /Server \(untrusted\) +private workspace message/)
  assert.doesNotMatch(
    JSON.stringify(error) + stderr,
    /private pricing|private contract|checkout|https:/
  )
  assert.equal(calls.length, 2)
  assert.ok(calls.every(({ method, url }) => method === 'GET' && url.pathname.endsWith('/audit')))
})

test('feature overrides, newer plan names and missing fields never prompt a downgrade', async (t) => {
  const { cli } = await sandbox(t)
  const payloads = [
    { entitlement: 'aiDrafts', currentPlan: 'business', requiredPlan: null },
    { entitlement: 'aiDrafts', currentPlan: 'business', requiredPlan: 'free' },
    { entitlement: 'aiDrafts', currentPlan: 'business', requiredPlan: 'business' },
    { entitlement: 'private capability', currentPlan: 'private plan', requiredPlan: 'toString' },
    { entitlement: 'constructor', currentPlan: ['free'], requiredPlan: { id: 'enterprise' } },
    { entitlement: 'x'.repeat(5000), currentPlan: 'a'.repeat(5000), requiredPlan: '__proto__' },
    {},
  ]
  const { env, calls } = await mock(t, (_, send) =>
    send({ error: 'entitlement_required', ...payloads.shift() }, 402)
  )
  const errors = []
  while (payloads.length) {
    const { error } = await cli(['macros', 'list', '--json', '--no-input'], { env, code: 1 })
    assert.equal(error.code, 'entitlement_required')
    assert.equal(error.requiredPlan, undefined)
    assert.equal(error.retryable, false)
    errors.push(error)
  }
  assert.equal(calls.length, 7)
  for (const error of errors.slice(0, 3)) {
    assert.equal(error.entitlement, 'aiDrafts')
    assert.equal(error.currentPlan, 'business')
    assert.match(error.message, /macro library.+Business/)
  }
  for (const error of errors.slice(3)) {
    assert.equal(error.entitlement, undefined)
    assert.equal(error.currentPlan, undefined)
    assert.match(error.message, /this feature/)
  }
  assert.doesNotMatch(
    JSON.stringify(errors),
    /private|toString|constructor|__proto__|xxxx|aaaa|upgrade|minimum plan/i
  )
})

test('plan limits accept zero and keep unknown fields out of output', async (t) => {
  const { cli } = await sandbox(t)
  const payloads = [
    { error: 'tier_limit_exceeded', limit: 'maxStatusMonitors', current: 0, max: 0 },
    { error: 'tier_limit_exceeded', limit: 'maxPosts', current: -1, max: '8' },
    { error: 'tier_limit_exceeded', limit: 'unrecognized tier', current: 7, max: 9 },
    { error: 'tier_limit_exceeded', limit: 'toString', current: 1, max: 2 },
    { error: 'other' },
  ]
  const { env, calls } = await mock(t, (_, send) =>
    send({ ...payloads.shift(), message: 'private server text' }, 402)
  )
  const errors = []
  for (let i = 0; i < 5; i++) errors.push((await cli(list, { env, code: 1 })).error)
  assert.equal(calls.length, 5)
  assert.equal(errors[0].max, 0)
  assert.equal(errors[0].current, 0)
  assert.match(errors[0].message, /monitor limit of 0/)
  assert.equal(errors[1].limit, 'maxPosts')
  for (const error of errors.slice(1, 4)) {
    assert.equal(error.code, 'tier_limit_exceeded')
    assert.equal(error.current, undefined)
    assert.equal(error.max, undefined)
  }
  assert.equal(errors[2].limit, undefined)
  assert.equal(errors[3].limit, undefined)
  assert.equal(errors[4].code, 'request_failed')
  assert.ok(errors.every((e) => e.serverMessage === 'private server text' && e.untrusted))
  assert.doesNotMatch(JSON.stringify(errors), /unrecognized tier|toString/)
})

test('redirects never carry credentials and read retries are bounded', async (t) => {
  const { cli } = await sandbox(t)
  const other = await mock(t, (_, send) => send(page([])))
  let tries = 0
  const { env, calls } = await mock(t, ({ url }, send) => {
    const mode = url.searchParams.get('search')
    if (mode === 'redirect') return send({}, 307, { Location: other.origin })
    if (mode === 'rate' && ++tries < 3) return send({}, 429, { 'Retry-After': '0' })
    if (mode === 'wait') return send({}, 429, { 'Retry-After': '3600' })
    send(page([]))
  })
  const blocked = await cli([...list, '--search', 'redirect'], { env, code: 1 })
  assert.equal(blocked.error.code, 'redirect_refused')
  assert.equal(other.calls.length, 0)
  await cli([...list, '--search', 'rate'], { env })
  assert.equal(tries, 3)
  const limited = await cli([...list, '--search', 'wait'], { env, code: 1 })
  assert.equal(limited.error.code, 'rate_limited')
  assert.equal(limited.error.retryAfterSeconds, 3600)
  assert.equal(calls.length, 5)
})

test('rate limits give scripts and humans the server wait without echoing arbitrary headers', async (t) => {
  const { cli } = await sandbox(t)
  let delay = '19'
  const { env, calls } = await mock(t, (_, send) => send({}, 429, { 'Retry-After': delay }))
  const human = await cli(['posts', 'list', '--human'], { env, code: 1 })
  assert.match(human.stderr, /Retry after 19 seconds/)
  delay = new Date(Date.now() + 60000).toUTCString()
  const dated = await cli(list, { env, code: 1 })
  assert.ok(dated.error.retryAfterSeconds > 0 && dated.error.retryAfterSeconds <= 60)
  for (const bad of ['-3', '123456789012345678901234', 'private-reason 2025-01-01']) {
    delay = bad
    const refused = await cli(list, { env, code: 1 })
    assert.equal(refused.error.retryAfterSeconds, undefined)
    assert.ok(!JSON.stringify(refused).includes(bad))
  }
  assert.equal(calls.length, 5)
})

test('transport preserves safe codes, hides secrets, and distinguishes protocol and connectivity failures', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, ({ url, headers }, send, res) => {
    const status = Number(url.searchParams.get('search'))
    if (status === 200) {
      res.end('not valid JSON')
      return
    }
    if (!status) {
      res.destroy()
      return
    }
    send(
      {
        error: {
          message: headers.authorization,
          code: status === 403 ? 'MISSING_SCOPE' : 'UNAUTHORIZED',
          requestId: 'req-123',
        },
      },
      status
    )
  })
  const bad = await cli([...list, '--search', '401'], { env, code: 4 })
  assert.equal(bad.error.serverCode, 'UNAUTHORIZED')
  assert.equal(bad.error.requestId, 'req-123')
  assert.doesNotMatch(bad.error.hint, /auth list|auth login/)
  assert.match(bad.error.hint, /quackback auth status/)
  assert.match(bad.error.hint, /QUACKBACK_API_KEY.*QUACKBACK_URL/)
  assert.doesNotMatch(JSON.stringify(bad), /qb_TEST|Bearer/)
  const denied = await cli([...list, '--search', '403'], { env, code: 1 })
  assert.equal(denied.error.code, 'missing_scope')
  assert.equal(denied.error.requiredScope, undefined)
  assert.match(denied.error.message, /CLI could not confirm which scope/)
  assert.match(denied.error.hint, /quackback posts list requires read:feedback/)
  assert.deepEqual(denied.error.helpArgs, ['commands', 'posts', 'list', '--json'])
  assert.equal((await cli(denied.error.helpArgs)).data.scope, 'read:feedback')
  assert.match(denied.error.hint, /auth status.*workspace administrator/)
  assert.match(denied.error.hint, /key scopes.*workspace role/)
  assert.doesNotMatch(JSON.stringify(denied), /qb_TEST|Bearer/)
  assert.equal(
    (await cli([...list, '--search', '200'], { env, code: 1 })).error.code,
    'invalid_response'
  )
  const unavailable = await cli(list, { env, code: 1 })
  assert.equal(unavailable.error.code, 'connection_failed')
  assert.match(unavailable.error.hint, /workspace URL.*network/)
})

test('lookup, conflict and server errors give a next step for the actual request', async (t) => {
  const { cli } = await sandbox(t)
  let status = 404
  let requestId = 'req-1'
  const { env } = await mock(t, (_, send) =>
    send({ error: { message: 'private server message', requestId } }, status, {
      'Retry-After': '0',
    })
  )
  for (const [name, id] of [
    ['posts', first.id],
    ['articles', 'article_' + suffix],
  ]) {
    const { error } = await cli([name, 'get', id], { env, code: 1 })
    assert.equal(error.code, 'not_found')
    assert.ok(error.hint.includes('quackback ' + name + ' list in the same workspace'))
    assert.equal(error.serverMessage, 'private server message')
    assert.doesNotMatch(JSON.stringify(error), /qb_TEST/)
  }
  status = 409
  const conflict = await cli(list, { env, code: 1 })
  assert.match(conflict.error.hint, /current record.*same workspace/)
  assert.doesNotMatch(
    conflict.error.message + conflict.error.hint,
    /plan|review|private server message/
  )
  status = 503
  const failure = await cli(list, { env, code: 1 })
  assert.equal(failure.error.code, 'server_error')
  assert.equal(failure.error.requestId, 'req-1')
  assert.match(failure.error.hint, /Try again later.*request ID/)
  const human = await cli([...list, '--human'], { env, code: 1 })
  assert.match(human.stderr, /Request ID +req-1/)
  assert.doesNotMatch(human.stderr, /private server message|JSON error/)
  requestId = 'qb_TEST_PRIVATE'
  const hidden = await cli([...list, '--human'], { env, code: 1 })
  assert.match(hidden.stderr, /Try again later.*administrator to check the server/)
  assert.doesNotMatch(hidden.stderr, /qb_TEST|request ID/i)
})

test('provider conflicts give safe, specific next steps without retrying', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) =>
    send({ error: { code: url.searchParams.get('search'), message: 'raw provider details' } }, 409)
  )
  const actions = {
    SYNC_INVALID_MAPPING: /active workspace status IDs/,
    SYNC_USE_BOARD_RULES: /board rules/,
    SYNC_ALREADY_ENABLED: /integrations status-sync/,
    STATUS_SYNC_WEBHOOK_EXISTS: /provider/,
    INTEGRATION_NOT_ACTIVE: /integrations get/,
    INTEGRATION_TARGET_REQUIRED: /integrations set-destination/,
    INTEGRATION_RECONNECT_REQUIRED: /Reconnect/,
  }
  for (const [code, action] of Object.entries(actions)) {
    const { error } = await cli([...list, '--search', code], { env, code: 1 })
    assert.equal(error.serverCode, code)
    assert.match(error.hint, action)
    assert.equal(error.serverMessage, 'raw provider details')
    assert.doesNotMatch(error.message + error.hint, /raw provider details/)
  }
  assert.equal(calls.length, Object.keys(actions).length)
})

test('older ticket servers remain readable and cannot masquerade as a complete scan', async (t) => {
  const { cli } = await sandbox(t)
  const id = 'ticket_' + suffix
  const { env } = await mock(t, (_, send) => send({ data: [{ id, title: 'Legacy' }] }))
  const args = ['tickets', 'list']
  const first = await cli(args, { env })
  assert.equal(first.meta.pagination.mode, 'limited')
  assert.equal(first.meta.complete, false)
  assert.equal(first.meta.pagination.hasMore, null)
  const partial = await cli([...args, '--all'], { env, code: 11 })
  assert.equal(partial.meta.complete, false)
  assert.equal(partial.data.length, 1)
  const resume = await cli([...args, '--cursor', id], { env, code: 1 })
  assert.equal(resume.error.code, 'unsupported_pagination')
  assert.equal(resume.data, null)
})

test('only known grant names are included in scope guidance', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, ({ url }, send) =>
    send(
      {
        error: {
          code: 'FORBIDDEN',
          message: `This API key is missing the 'read:${url.searchParams.get('search')}' scope`,
        },
      },
      403
    )
  )
  const valid = await cli([...list, '--search', 'feedback'], { env, code: 1 })
  assert.equal(valid.error.requiredScope, 'read:feedback')
  assert.equal(valid.error.helpArgs, undefined)
  assert.match(
    valid.error.hint,
    /environment credentials.*Set QUACKBACK_API_KEY.*same workspace.*read:feedback/
  )
  assert.doesNotMatch(valid.error.hint, /--profile|qb_TEST/)
  const unknown = await cli([...list, '--search', 'private_field'], { env, code: 1 })
  assert.equal(unknown.error.requiredScope, undefined)
  assert.doesNotMatch(unknown.error.message + unknown.error.hint, /private_field/)
})

test('scope guidance recognizes webhook events without repeating event names or unknown grants', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, ({ url }, send) => {
    const hook = url.searchParams.get('search') === 'hook'
    const error = hook
      ? {
          code: 'WEBHOOK_EVENT_NOT_ALLOWED',
          message:
            "This API key is missing the 'read:chat' scope required by the 'conversation.created' event",
        }
      : { code: 'MISSING_SCOPE', message: "This API key is missing the 'read:everything' scope" }
    send({ error }, 403)
  })
  const hook = await cli([...list, '--search', 'hook'], { env, code: 1 })
  assert.equal(hook.error.requiredScope, 'read:chat')
  assert.match(hook.error.hint, /same workspace with read:chat/)
  assert.doesNotMatch(hook.error.message + hook.error.hint, /conversation\.created|read:feedback/)
  const unknown = await cli([...list, '--search', 'unknown'], { env, code: 1 })
  assert.equal(unknown.error.requiredScope, undefined)
  assert.match(unknown.error.message, /CLI could not confirm which scope/)
  assert.doesNotMatch(unknown.error.message + unknown.error.hint, /read:everything|did not name/)
})

test('a dropped read recovers without double-counting pages and shares the retry budget with HTTP errors', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url, method }, send, res) => {
    assert.equal(method, 'GET')
    const mode = url.searchParams.get('search')
    if (mode === 'body' && calls.length === 1) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.write('{"data":[{"title":"incomplete')
      setTimeout(() => res.destroy(), 25)
      return
    }
    if (mode === 'body') return send(page([first]))
    if (calls.length === 2) return send({}, 503, { 'Retry-After': '0' })
    return res.destroy()
  })
  const recovered = await cli([...list, '--search', 'body'], { env })
  assert.deepEqual(
    recovered.data.map((p) => p.id),
    [first.id]
  )
  assert.equal(calls.length, 2)
  calls.length = 0
  const stopped = await cli(list, { env, code: 1 })
  assert.equal(stopped.error.code, 'connection_failed')
  assert.equal(stopped.error.retryable, true)
  assert.equal(calls.length, 3)
})

function sendShortReply(res, status = 200) {
  // Closing a connection with a declared length uses a different Undici
  // error from a reset on a pooled connection. Stop in the middle of JSON.
  const body = Buffer.from(JSON.stringify(page([second])))
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': body.length,
    Connection: 'close',
  })
  res.write(body.subarray(0, Math.floor(body.length / 2)))
  setTimeout(() => res.destroy(), 25)
}

test('a short response on a closing connection retries only the interrupted page', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send, res) => {
    if (!url.searchParams.has('cursor')) return send(page([first], first.id))
    if (calls.length === 2) return sendShortReply(res)
    if (calls.length === 3) return send({}, 503, { 'Retry-After': '0' })
    send(page([second]))
  })
  const result = await cli([...list, '--all', '--limit', '1'], { env })
  assert.equal(result.meta.complete, true)
  assert.equal(result.meta.pagination.pages, 2)
  assert.deepEqual(
    result.data.map((p) => p.id),
    [first.id, second.id]
  )
  assert.deepEqual(
    calls.map((v) => v.url.searchParams.get('cursor')),
    [null, first.id, first.id, first.id]
  )
})

test('three short responses preserve completed pages and the resume cursor', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send, res) => {
    if (!url.searchParams.has('cursor')) return send(page([first], first.id))
    sendShortReply(res)
  })
  const partial = await cli([...list, '--all', '--limit', '1'], { env, code: 11 })
  assert.equal(partial.meta.complete, false)
  assert.equal(partial.error.code, 'connection_failed')
  assert.equal(partial.meta.pagination.pages, 1)
  assert.equal(partial.meta.pagination.cursor, first.id)
  assert.deepEqual(
    partial.data.map((p) => p.id),
    [first.id]
  )
  assert.equal(calls.length, 4)
})

test('an interrupted error response cannot turn a permanent refusal into a retry', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, __, res) => sendShortReply(res, 403))
  const result = await cli(list, { env, code: 1 })
  assert.equal(result.error.code, 'connection_failed')
  assert.equal(calls.length, 1)
})

function mockPostWrite(t, handle) {
  return mock(t, ({ method }, send, res) => {
    if (method === 'GET') {
      return send({
        data: {
          workspaceId: 'workspace_' + suffix,
          principalId: 'principal_' + suffix,
          scopePrincipalId: null,
          keyKind: 'workspace',
          scopes: ['read:feedback', 'write:feedback'],
          capabilities: {},
        },
      })
    }
    handle(send, res)
  })
}

test('an unconfirmed post creation explains how to check the board without resubmitting', async (t) => {
  const { cli } = await sandbox(t)
  let reply
  const { env, calls } = await mockPostWrite(t, (send, res) => reply(send, res))
  const args = ['posts', 'create', '--board', board, '--title', 'Retry check', '--yes']
  for (reply of [
    (_, res) => sendShortReply(res, 201),
    (send) => send({ missing: 'data' }, 201),
    (send) => send({ data: null }, 201),
    (send) => send({}, 503, { 'x-request-id': 'request-1' }),
  ]) {
    const before = calls.length
    const { error } = await cli(args, { env, code: 12 })
    assert.equal(error.code, 'outcome_unknown')
    assert.equal(error.retryable, false)
    assert.match(error.message, /Do not submit it again/)
    assert.match(error.hint, /board.*quackback posts list.*empty list/i)
    assert.match(error.hint, /same profile or environment settings/)
    assert.match(error.hint, /cannot find the post.*ask a workspace administrator/)
    assert.match(error.hint, /Submit again only if.*confirm the post was not saved/)
    assert.doesNotMatch(JSON.stringify(error), /Retry check|qb_TEST|--yes/)
    assert.deepEqual(
      calls.slice(before).map((v) => v.method),
      ['GET', 'POST']
    )
  }
  const { stderr } = await cli([...args, '--human'], { env, code: 12 })
  assert.match(stderr, /Do not submit it again/)
  assert.match(stderr, /quackback posts list/)
  assert.equal(calls.filter((c) => c.method === 'POST').length, 5)
})

test('an unconfirmed post update points to a read without repeating the change', async (t) => {
  const { cli } = await sandbox(t)
  let reply
  const { env, calls } = await mockPostWrite(t, (send, res) => reply(send, res))
  const args = ['posts', 'update', first.id, '--data', '{"title":"Private update"}', '--yes']
  for (reply of [
    (_, res) => res.destroy(),
    (_, res) => sendShortReply(res),
    (send) => send({ data: null }),
    (send) => send({}, 408),
    (send) => send({}, 503),
  ]) {
    const before = calls.length
    const { error } = await cli(args, { env, code: 12 })
    assert.equal(error.code, 'outcome_unknown')
    assert.equal(error.retryable, false)
    assert.match(error.message, /Do not repeat/)
    assert.ok(error.hint.includes('quackback posts get "$POST_ID"'))
    assert.match(error.hint, /same workspace.*compare.*administrator.*Do not retry/)
    assert.doesNotMatch(JSON.stringify(error), /Private update|post_01|qb_TEST|--yes|posts list/)
    assert.deepEqual(
      calls.slice(before).map((v) => v.method),
      ['GET', 'PATCH']
    )
  }
  const { stderr } = await cli([...args, '--human'], { env, code: 12 })
  assert.match(stderr, /quackback posts get.*Do not retry/)
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 6)
})
