import test from 'node:test'
import { strict as assert } from 'node:assert'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const a = 'principal_' + suffix
const b = a.slice(0, -1) + 'r'
const c = a.slice(0, -1) + 's'
const user = (principalId) => ({ principalId, name: 'Same display name' })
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
  test(label + ' refuses an overlapping page identified by principalId', async (t) => {
    const run = await fixture(t, [page([a, b], 'two', 4), page([b, c], null, 4)])
    const result = await run(args, 11)
    assert.equal(result.meta.complete, false)
    assert.equal(result.meta.pages, 1)
    assert.equal(result.meta.pagination.cursor, 'two')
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
