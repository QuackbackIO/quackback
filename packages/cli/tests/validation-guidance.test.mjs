import assert from 'node:assert/strict'
import test from 'node:test'
import { sandbox, mock } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const post = 'post_' + suffix
const board = 'board_' + suffix
const tag = 'post_tag_' + suffix
const identity = {
  workspaceId: 'workspace_' + suffix,
  principalId: 'principal_' + suffix,
  scopePrincipalId: null,
  keyKind: 'workspace',
  scopes: ['read:feedback', 'write:feedback'],
  capabilities: {},
}
const update = ['posts', 'update', post]
async function setup(t, errors, code = 'BAD_REQUEST') {
  const files = await sandbox(t)
  const api = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: identity })
    send(
      {
        error: {
          code,
          message: 'server-only text',
          details: { errors, private: 'other private text' },
        },
      },
      400
    )
  })
  return { ...files, ...api }
}

test('local timestamp errors explain UTC and refer to the supplied field without its value', async (t) => {
  const { cli, calls, env } = await setup(t, {})
  const id = 'changelog_' + suffix
  const schedule = ['changelog', 'update', id]
  const offset = '2030-01-15T09:00:00+01:00'
  const good = '2030-01-15T08:00:00Z'
  const data = JSON.stringify({ publishedAt: offset, notify: false })
  for (const [args, source] of [
    [[...schedule, '--published-at', offset, '--notify', 'false'], '--published-at'],
    [[...schedule, '--data', data], '--data'],
    [['api', 'patch', '/changelog/' + id, '--data', data], '--data'],
    [
      [
        'changelog',
        'create',
        '--title',
        'Test',
        '--content',
        'Test',
        '--published-at',
        offset,
        '--notify',
        'false',
      ],
      '--published-at',
    ],
  ]) {
    const { error } = await cli([...args, '--dry-run'], { env, code: 2 })
    assert.equal(error.code, 'invalid_usage')
    assert.ok(error.message.includes(source), error.message)
    assert.match(error.message, /UTC.*T\d\d:\d\d:\d\dZ/)
    assert.doesNotMatch(JSON.stringify(error), /09:00:00|\+01:00|Test/)
    if (source === '--data') {
      assert.match(error.message, /publishedAt/)
      assert.doesNotMatch(error.message, /--published-at/)
    }
  }
  const create = ['posts', 'create', '--board', board, '--title', 'Test', '--created-at']
  const missingZone = await cli([...create, '2030-01-15T09:00:00', '--dry-run'], { env, code: 2 })
  assert.match(missingZone.error.message, /--created-at.*UTC/)
  const revision = JSON.stringify({ updatedAt: offset, status: 'draft' })
  const workflow = [
    'workflows',
    'update',
    'workflow_' + suffix,
    '--name',
    'Test',
    '--revision',
    revision,
  ]
  const nested = await cli([...workflow, '--dry-run'], { env, code: 2 })
  assert.match(nested.error.message, /--revision\.updatedAt.*UTC/)
  for (const args of [
    [...schedule, '--published-at', good, '--notify', 'false'],
    [...schedule, '--published-at', 'null'],
    [...create, offset],
  ])
    assert.equal((await cli([...args, '--dry-run'], { env })).meta.sent, false)
  assert.equal(calls.length, 0)
})

test('local input checks distinguish flags, body fields, files and query fields', async (t) => {
  const { cli, env, file, calls } = await setup(t, {})
  const long = 'private'.repeat(80)
  await file('empty.md', '')
  for (const [args, expected] of [
    [[...update, '--title', long], /--title/],
    [[...update, '--data', JSON.stringify({ title: long })], /--data field title/],
    [[...update, '--attachments', '[{}]'], /--attachments\[0\]\.fileId/],
    [[...update, '--data', '{"attachments":[{}]}'], /--data field attachments\[0\]\.fileId/],
    [['changelog', 'update', 'changelog_' + suffix, '--file', 'empty.md'], /--file/],
    [[...update, '--data', JSON.stringify({ tagIds: [post] })], /--data field tagIds/],
    [['api', 'get', '/posts', '--query', '{"limit":500}'], /limit.*--query|--query.*limit/],
  ]) {
    const { error } = await cli([...args, '--dry-run'], { env, code: 2 })
    assert.match(error.message, expected)
    assert.doesNotMatch(JSON.stringify(error), /privateprivate|empty\.md/)
  }
  assert.equal(calls.length, 0)
})

test('HTTP 400 uses only the submitted flag names and the error leads to offline help', async (t) => {
  const { cli, env, calls } = await setup(t, {
    title: ['Private post title'],
    tagIds: ['Private tag'],
    content: ['not supplied'],
    unknownValue: ['advice'],
    ['__proto__']: ['extra'],
  })
  const args = [...update, '--title', 'User-only text', '--tags', tag, '--yes']
  const { error } = await cli(args, { env, code: 1 })
  assert.equal(error.code, 'request_failed')
  assert.equal(error.serverCode, 'BAD_REQUEST')
  assert.equal(error.retryable, false)
  assert.deepEqual(error.invalidFields, ['title', 'tagIds'])
  assert.match(error.hint, /Check --title, --tags\./)
  assert.deepEqual(error.helpArgs, ['api', 'describe', 'PATCH', '/posts/{postId}', '--json'])
  assert.doesNotMatch(
    JSON.stringify(error),
    /private|unknownValue|__proto__|not supplied|--content|user-only|post_0|post_tag_/i
  )
  const description = await cli(error.helpArgs)
  assert.equal(description.data.template, '/posts/{postId}')
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 1)
  assert.deepEqual(calls.find((c) => c.method === 'PATCH').body, {
    title: 'User-only text',
    tagIds: [tag],
  })
  const human = await cli([...args, '--human'], { env, code: 1 })
  assert.match(human.stderr, /Check --title, --tags\./)
  assert.equal(error.serverMessage, 'server-only text')
  assert.equal(error.untrusted, true)
  assert.match(human.stderr, /Server \(untrusted\) +server-only text/)
  assert.doesNotMatch(human.stderr, /private|unknownValue|user-only/i)
})

test('validation points at the actual JSON, file or query input', async (t) => {
  const { file, cli, env, calls } = await setup(
    t,
    { title: ['a'], content: ['b'], boardId: ['c'] },
    'VALIDATION_ERROR'
  )
  const data = JSON.stringify({ title: 'Original' })
  await file('private-body.md', 'Private content')
  const { error } = await cli([...update, '--data', data, '--file', 'private-body.md', '--yes'], {
    env,
    code: 1,
  })
  assert.match(error.hint, /title in --data, --file/)
  assert.doesNotMatch(
    JSON.stringify(error),
    /--title|--content|private-body|Original|Private content|boardId/
  )
  const raw = await cli(['api', 'patch', '/posts/' + post, '--data', data, '--yes'], {
    env,
    code: 1,
  })
  assert.match(raw.error.hint, /Check title in --data\./)
  assert.deepEqual(raw.error.invalidFields, ['title'])
  const query = await cli(['api', 'get', '/posts', '--query', JSON.stringify({ boardId: board })], {
    env,
    code: 1,
  })
  assert.match(query.error.hint, /Check boardId in --query\./)
  assert.deepEqual(query.error.invalidFields, ['boardId'])
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 2)
  assert.equal(calls.filter((c) => c.url.pathname === '/api/v1/posts').length, 1)
})

test('malformed fields fall back to the pinned schema and specific errors keep their advice', async (t) => {
  const { cli, env } = await setup(t, { title: 'private', privateKey: ['note'], content: [] })
  const { error } = await cli([...update, '--title', 'Title', '--content', 'New text', '--yes'], {
    env,
    code: 1,
  })
  assert.equal(error.invalidFields, undefined)
  assert.match(error.hint, /quackback api describe PATCH \/posts\/\{postId\}/)
  assert.doesNotMatch(JSON.stringify(error), /private|--title|--content|note/)
  const specific = await setup(t, { title: ['private'] }, 'INVALID_CURSOR')
  const cursor = await specific.cli(['api', 'get', '/posts'], { env: specific.env, code: 1 })
  assert.equal(cursor.error.code, 'invalid_cursor')
  assert.equal(cursor.error.invalidFields, undefined)
  assert.match(cursor.error.hint, /Restart without --cursor/)
})

test('a rejected continuation keeps the first page and the offline schema command', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: identity })
    if (url.searchParams.get('cursor') !== post)
      return send({ data: [{ id: post }], meta: { pagination: { cursor: post, hasMore: true } } })
    send({ error: { code: 'BAD_REQUEST', details: { errors: { cursor: ['private'] } } } }, 400)
  })
  const start = post.slice(0, -1) + 'r'
  const partial = await cli(
    ['api', 'get', '/posts', '--all', '--query', JSON.stringify({ cursor: start })],
    { env, code: 11 }
  )
  assert.equal(partial.meta.complete, false)
  assert.deepEqual(partial.data, [{ id: post }])
  assert.equal(partial.error.invalidFields, undefined)
  assert.deepEqual(partial.error.helpArgs, ['api', 'describe', 'GET', '/posts', '--json'])
  assert.equal(calls.filter((c) => c.url.pathname === '/api/v1/posts').length, 2)
})

test('ticket and roadmap continuations do not blame a cursor or offset from the first page', async (t) => {
  const { cli } = await sandbox(t)
  const ticket = 'ticket_' + suffix
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: identity })
    if (url.searchParams.get('offset') === '1')
      return send({ data: { items: [{ id: post }], total: 3, hasMore: true } })
    if (url.searchParams.get('cursor') === ticket.slice(0, -1) + 'r')
      return send({
        data: [{ id: ticket }],
        meta: { pagination: { cursor: ticket, hasMore: true } },
      })
    send(
      {
        error: {
          code: 'BAD_REQUEST',
          details: { errors: { offset: ['private'], cursor: ['private'] } },
        },
      },
      400
    )
  })
  const tickets = await cli(['tickets', 'list', '--cursor', ticket.slice(0, -1) + 'r', '--all'], {
    env,
    code: 11,
  })
  const posts = await cli(['roadmaps', 'posts', 'roadmap_' + suffix, '--offset', '1', '--all'], {
    env,
    code: 11,
  })
  assert.equal(tickets.data[0].id, ticket)
  assert.deepEqual(posts.data.items, [{ id: post }])
  for (const partial of [tickets, posts]) {
    assert.equal(partial.meta.complete, false)
    assert.equal(partial.error.invalidFields, undefined)
    assert.equal(partial.error.code, 'request_failed')
    assert.doesNotMatch(partial.error.hint, /--offset|--cursor|private/)
  }
  assert.ok(calls.some((c) => c.url.searchParams.get('offset') === '2'))
  assert.ok(calls.some((c) => c.url.searchParams.get('cursor') === ticket))
})

test('a rejected roadmap filter points to the offset command', async (t) => {
  const { cli, env } = await setup(t, { offset: ['private'] })
  const { error } = await cli(['roadmaps', 'posts', 'roadmap_' + suffix, '--offset', '5'], {
    env,
    code: 1,
  })
  assert.deepEqual(error.invalidFields, ['offset'])
  assert.match(error.hint, /Check --offset\./)
  assert.deepEqual(error.helpArgs, [
    'api',
    'describe',
    'GET',
    '/roadmaps/{roadmapId}/posts',
    '--json',
  ])
})

test('the CLI never asks the user to fix an automatically generated publication time', async (t) => {
  const { cli, env } = await setup(t, { publishedAt: ['private'] })
  const { error } = await cli(['articles', 'publish', 'article_' + suffix, '--yes'], {
    env,
    code: 1,
  })
  assert.equal(error.invalidFields, undefined)
  assert.deepEqual(error.helpArgs, [
    'api',
    'describe',
    'PATCH',
    '/help-center/articles/{articleId}',
    '--json',
  ])
  assert.doesNotMatch(error.hint, /private|publishedAt|--published-at/)
})

test('ticket filters and subscriber files point to the supplied flags', async (t) => {
  const { cli, env, file, calls } = await setup(t, { sort: ['private'], emails: ['private'] })
  const list = await cli(['tickets', 'list', '--sort', 'recent'], { env, code: 1 })
  assert.deepEqual(list.error.invalidFields, ['sort'])
  assert.match(list.error.hint, /Check --sort\./)
  const source = await file('subscribers.csv', 'email\nmember@example.test\n')
  const result = await cli(
    ['changelog', 'import-subscribers', '--file', source, '--consent', '--yes'],
    { env, code: 1 }
  )
  assert.deepEqual(result.error.invalidFields, ['emails'])
  assert.deepEqual(calls.find((c) => c.method === 'POST').body, {
    emails: ['member@example.test'],
    consent: true,
  })
  assert.match(result.error.hint, /Check --file\./)
  assert.doesNotMatch(JSON.stringify(result.error), /subscribers\.csv|member@example|private/)
})

test('an incorrect status ID names the matching list command before sending a request', async (t) => {
  const { cli, env, calls } = await setup(t, {})
  for (const [args, expected] of [
    [update, 'quackback statuses list'],
    [['tickets', 'status', 'ticket_' + suffix], 'quackback tickets statuses'],
  ]) {
    const { error } = await cli([...args, '--status', 'planned', '--dry-run'], { env, code: 2 })
    assert.ok(error.message.includes(expected), error.message)
    const { data } = await cli(['commands', ...expected.split(' ').slice(1)])
    assert.equal(data.effect, 'read')
    assert.doesNotMatch(JSON.stringify(error), /planned/)
  }
  assert.equal(calls.length, 0)
})
