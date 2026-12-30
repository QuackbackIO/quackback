import test from 'node:test'
import { strict as assert } from 'node:assert'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const a = 'principal_' + suffix
const b = a.slice(0, -1) + 'r'
const c = a.slice(0, -1) + 's'
const user = (principalId) => ({ principalId, name: 'Same display name' })

for (const args of [
  ['posts', 'list'],
  ['api', 'get', '/posts'],
]) {
  test(args.join(' ') + ' discards the rejected cursor and keeps earlier rows', async (t) => {
    const { cli } = await sandbox(t)
    const post = { id: 'post_' + suffix, title: 'First page' }
    const { env } = await mock(t, ({ url }, send) => {
      if (url.searchParams.has('cursor')) return send({ error: { code: 'INVALID_CURSOR' } }, 400)
      send({ data: [post], meta: { pagination: { cursor: post.id, hasMore: true } } })
    })
    const options = { env, code: 11 }
    const partial = await cli([...args, '--all'], options)
    assert.equal(partial.error.code, 'invalid_cursor')
    assert.equal(partial.meta.complete, false)
    assert.equal(partial.meta.pagination.cursor, null)
    assert.equal(partial.meta.pagination.hasMore, null)
    assert.deepEqual(
      partial.data.map((row) => row.id),
      [post.id]
    )
    const human = await cli([...args, '--all', '--human'], options)
    assert.match(human.stderr, /Restart without --cursor/)
    if (args[0] === 'api') assert.match(human.stderr, /remove cursor or before from --query/)
    assert.doesNotMatch(human.stdout, /Next cursor|Continue with/)
  })

  test(args.join(' ') + ' does not suggest resuming at a page that repeated a post', async (t) => {
    const { cli } = await sandbox(t)
    const post = { id: 'post_' + suffix, title: 'First page' }
    const { env, calls } = await mock(t, ({ url }, send) => {
      const cursor = url.searchParams.has('cursor') ? post.id.slice(0, -1) + 'r' : post.id
      send({ data: [post], meta: { pagination: { cursor, hasMore: true } } })
    })
    const options = { env, code: 11 }
    const partial = await cli([...args, '--all'], options)
    assert.equal(calls.length, 2)
    assert.deepEqual(
      partial.data.map((row) => row.id),
      [post.id]
    )
    assert.equal(partial.meta.complete, false)
    assert.equal(partial.meta.pagination.cursor, null)
    assert.equal(partial.meta.pagination.hasMore, null)
    assert.equal(partial.error.code, 'incomplete_results')
    assert.match(partial.error.message, /Restart the list/)
    const human = await cli([...args, '--all', '--human'], options)
    assert.match(human.stderr, /Restart the list/)
    assert.doesNotMatch(human.stdout, /Next cursor|Continue with/)
  })

  test(args.join(' ') + ' keeps a valid cursor after a temporary rate limit', async (t) => {
    const { cli } = await sandbox(t)
    const post = { id: 'post_' + suffix }
    const older = { id: post.id.slice(0, -1) + 'r' }
    let limited = true
    const { env } = await mock(t, ({ url }, send) => {
      if (url.searchParams.has('cursor')) {
        assert.equal(url.searchParams.get('cursor'), post.id)
        return limited
          ? send({}, 429, { 'Retry-After': '90' })
          : send({ data: [older], meta: { pagination: { cursor: null, hasMore: false } } })
      }
      send({ data: [post], meta: { pagination: { cursor: post.id, hasMore: true } } })
    })
    const partial = await cli([...args, '--all'], { env, code: 11 })
    assert.equal(partial.error.code, 'rate_limited')
    assert.equal(partial.error.retryAfterSeconds, 90)
    assert.equal(partial.meta.pagination.cursor, post.id)
    assert.equal(partial.meta.pagination.hasMore, true)
    const resume =
      args[0] === 'api' ? ['--query', JSON.stringify({ cursor: post.id })] : ['--cursor', post.id]
    const hint = partial.error.hint
    assert.match(hint, /^Retry after 90 seconds\./)
    assert.ok(hint.includes(resume[0]) && hint.includes(resume[1]))
    assert.match(hint, /Keep your other (options|query fields)/)
    const human = await cli([...args, '--all', '--human'], { env, code: 11 })
    assert.ok(human.stderr.includes(hint))
    limited = false
    const continued = await cli([...args, '--all', ...resume], { env })
    assert.deepEqual(continued.data, [older])
    assert.equal(continued.meta.complete, true)
  })
}

test('API pagination distinguishes a page limit from an unusable cursor', async (t) => {
  const { cli } = await sandbox(t)
  let cursor = 'post_' + suffix
  const { env } = await mock(t, ({ url }, send) => {
    const id = 'post_' + suffix.slice(0, -1) + (url.searchParams.has('cursor') ? 'r' : 'q')
    send({ data: [{ id }], meta: { pagination: { cursor, hasMore: true } } })
  })
  const args = ['api', 'get', '/posts', '--all']
  const options = { env, code: 11 }
  const capped = await cli([...args, '--max-pages', '1'], options)
  assert.ok(capped.error.hint.includes(`--query '{"cursor":"${cursor}"}'`))
  assert.equal(capped.meta.pagination.cursor, cursor)
  const repeated = await cli(args, options)
  assert.equal(repeated.error.hint, undefined)
  assert.equal(repeated.meta.pagination.cursor, null)
  assert.equal(repeated.meta.pagination.hasMore, null)
  assert.match(repeated.error.message, /Restart the list/)
  cursor = 'opaque+/=='
  const opaque = await cli([...args, '--max-pages', '1'], options)
  assert.match(opaque.error.hint, /meta\.pagination\.cursor.*--json/)
  assert.equal(opaque.meta.pagination.cursor, cursor)
})

test('an API list without pagination tells users to update the server', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, (_, send) => send({ data: [{ id: 'post_' + suffix }] }))
  const result = await cli(['api', 'get', '/posts', '--all'], { env, code: 11 })
  assert.match(result.error.message, /Update the server/)
  assert.equal(result.meta.pagination.cursor, null)
  assert.equal(result.meta.pagination.hasMore, null)
  assert.equal(result.data.length, 1)
})

const page = (ids, cursor, total) => ({
  data: ids.map(user),
  meta: { pagination: { cursor, hasMore: cursor !== null, total } },
})

async function fixture(t, pages) {
  const { cli } = await sandbox(t)
  let read = 0
  const { env } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') {
      return send({
        data: {
          workspaceId: 'workspace_' + suffix,
          principalId: a,
          scopePrincipalId: null,
          keyKind: 'personal',
          scopes: ['read:feedback'],
        },
      })
    }
    const next = pages[read++]
    if (!next) return send({ error: { code: 'NO_PAGE' } }, 400)
    return send(next)
  })
  return async (args, code) => {
    const result = await cli([...args, '--all', '--json', '--no-input'], { env, code })
    assert.equal(read, pages.length)
    return result
  }
}

for (const [label, args] of [
  ['directory', ['users', 'list']],
  ['API directory', ['api', 'get', '/users']],
  ['voters', ['posts', 'voters', 'post_' + suffix]],
]) {
  test(label + ' uses the last accepted page on a temporary error', async (t) => {
    const { cli } = await sandbox(t)
    const { env } = await mock(t, ({ url }, send) => {
      if (url.searchParams.has('cursor')) return send({}, 429, { 'Retry-After': '90' })
      send(page([a], 'two', 2))
    })
    const partial = await cli([...args, '--all'], { env, code: 11 })
    assert.equal(partial.meta.pagination.cursor, 'two')
    assert.match(partial.error.hint, /^Retry after 90 seconds\./)
    assert.ok(
      partial.error.hint.includes(args[0] === 'api' ? `--query '{"cursor":"two"}'` : '--cursor two')
    )
  })

  test(label + ' refuses an overlapping page identified by principalId', async (t) => {
    const run = await fixture(t, [page([a, b], 'two', 4), page([b, c], null, 4)])
    const result = await run(args, 11)
    assert.equal(result.meta.complete, false)
    assert.equal(result.meta.pages, 1)
    assert.equal(result.meta.pagination.cursor, 'two')
    assert.equal(result.error.hint, undefined)
    assert.deepEqual(result.data, [user(a), user(b)])
    assert.equal(result.error.code, 'incomplete_results')
    assert.match(result.error.message, /restart/i)
  })
}

for (const n of [3, 5]) {
  test('stops if the directory total changes to ' + n, async (t) => {
    const run = await fixture(t, [page([a, b], 'two', 4), page([c], null, n)])
    const result = await run(['users', 'list'], 11)
    assert.equal(result.meta.complete, false)
    assert.deepEqual(result.data, [user(a), user(b)])
    assert.equal(result.error.code, 'incomplete_results')
    assert.match(result.error.message, /restart/i)
  })
}

test('keeps distinct users with the same name, including servers without totals', async (t) => {
  const run = await fixture(t, [page([a], 'one'), page([b, c], null)])
  const result = await run(['users', 'list'], 0)
  assert.equal(result.meta.complete, true)
  assert.deepEqual(result.data, [user(a), user(b), user(c)])
})
