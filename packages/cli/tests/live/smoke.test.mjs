import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { sandbox } from '../helpers.mjs'

test('built CLI against the seeded application', async (t) => {
  const { QUACKBACK_URL, QUACKBACK_API_KEY, QUACKBACK_READ_ONLY_API_KEY } = process.env
  assert.ok(QUACKBACK_URL, 'Set QUACKBACK_URL')
  assert.ok(
    ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(QUACKBACK_URL).hostname),
    'The live CLI test requires a loopback URL'
  )
  assert.ok(QUACKBACK_API_KEY && QUACKBACK_READ_ONLY_API_KEY, 'Set both test API keys')
  const { cli, file } = await sandbox(t)
  const env = { QUACKBACK_URL, QUACKBACK_API_KEY }
  const run = async (...args) => (await cli(args, { env })).data
  const write = (...args) => run(...args, '--yes')

  const { status, identity } = await run('auth', 'status')
  assert.equal(status, 'verified')
  const [board] = await run('boards', 'list')
  assert.ok(board.id.startsWith('board_'))

  await t.test('create a post, read it back and add a comment', async () => {
    const title = 'Keyboard shortcuts ' + randomUUID()
    const post = await write('posts', 'create', '--board', board.id, '--title', title)
    assert.equal((await run('posts', 'get', post.id)).title, title)
    const comment = await write('comments', 'create', post.id, '--content', 'Open search')
    const comments = await run('comments', 'list', post.id)
    assert.equal(comments.find((row) => row.id === comment.id)?.content, 'Open search')
  })

  await t.test('retrying a ticket reply delivers one message', async () => {
    const ticket = await write(
      'tickets',
      'create',
      '--title',
      'Search',
      '--requester',
      identity.principalId
    )
    const content = 'Try the new shortcut.'
    const reply = ['tickets', 'reply', ticket.id, '--content', content, '--retry-key', randomUUID()]
    await write(...reply)
    await write(...reply)
    const messages = await run('tickets', 'messages', ticket.id)
    assert.equal(messages.filter((row) => row.content === content).length, 1)
  })

  await t.test('check and apply a CSV import twice without duplicating posts', async () => {
    const tag = randomUUID().replaceAll('-', '')
    const title = 'Saved filters ' + tag
    await file('feedback/posts.csv', `source_id,title,author_name\n1,${title},Kit\n`)
    await file(
      'map.json',
      JSON.stringify({
        version: 1,
        source: 'csv:' + randomUUID(),
        targetBoardId: board.id,
        visibility: 'public',
        votes: 'none',
        columns: { source_id: 'source_id', title: 'title', author_name: 'author_name' },
      })
    )
    const plan = ['import', 'plan', 'feedback', '--map', 'map.json', '--out']
    const review = await run(...plan, 'plan.json')
    assert.deepEqual(review.totals, { rows: 1, create: 1, unchanged: 0 })
    const apply = ['import', 'apply', 'plan.json']
    const check = await cli(apply, { env, code: 3 })
    assert.equal(check.error.code, 'confirmation_required')
    const imported = () => run('posts', 'list', '--search', `"${tag}"`, '--fields', 'id,title')
    assert.deepEqual(await imported(), [])
    const receipt = await write(...apply)
    assert.equal(receipt.runId, review.planId)
    const verified = await run('import', 'verify', receipt.runId)
    assert.equal(verified.matched, 1)
    assert.deepEqual(await write(...apply), receipt)
    assert.deepEqual(await imported(), [{ id: verified.records[0].targetId, title }])
    const again = await run(...plan, 'again.json')
    assert.deepEqual(again.totals, { rows: 1, create: 0, unchanged: 1 })
  })

  await t.test('a read-only key reports the missing write grant', async () => {
    const { error } = await cli(
      ['posts', 'create', '--board', board.id, '--title', 'Denied', '--yes'],
      {
        env: { QUACKBACK_URL, QUACKBACK_API_KEY: QUACKBACK_READ_ONLY_API_KEY },
        code: 1,
      }
    )
    assert.equal(error.requiredPermission, 'post.create')
    assert.equal(error.requiredScope, 'write:feedback')
    assert.match(error.message, /write:feedback/)
  })

  await t.test('an invalid key exits with the authentication error', async () => {
    const { error } = await cli(['boards', 'list'], {
      env: { QUACKBACK_URL, QUACKBACK_API_KEY: 'qb_' + 'f'.repeat(48) },
      code: 4,
    })
    assert.equal(error.serverCode, 'UNAUTHORIZED')
  })
})
