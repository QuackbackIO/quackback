import { strict as assert } from 'node:assert'
import test from 'node:test'
import { mock, sandbox } from './helpers.mjs'
import { id } from './operation-inputs.mjs'

const a = id('post')
const b = a.slice(0, -1) + 'r'
const statusId = id('post_status')
const update = ['posts', 'update', a]
const single = [...update, '--status', statusId]
const many = ['posts', 'bulk-status', '--posts', a + ',' + b, '--status', statusId]
const rejected = { id: b, code: 'POST_NOT_FOUND', message: 'Post not found' }
const raw = ['api', 'post', '/posts/bulk-status', '--data']
const batch = { postIds: [a, b], statusId }

async function workspace(t) {
  const { cli } = await sandbox(t)
  const pending = []
  const { calls, env } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId: id('workspace'),
          keyKind: 'personal',
          principalId: id('principal'),
          scopePrincipalId: null,
          scopes: ['write:feedback'],
          capabilities: {},
        },
      })
    const data = pending.shift()
    if (data === null) return send({}, 503)
    send({ data })
  })
  return {
    calls,
    decline: (args) =>
      cli([...args, '--human'], {
        code: 3,
        env: {
          ...env,
          NODE_OPTIONS: '--import=' + new URL('./login-terminal.mjs', import.meta.url).href,
          LOGIN_TEST_ORIGIN: env.QUACKBACK_URL,
          LOGIN_TEST_ANSWERS: '["no"]',
        },
      }),
    run: (args, code = 0) => cli([...args, '--json'], { env, code }),
    writes: () => calls.filter(({ method }) => method !== 'GET'),
    reply: (data) => pending.push(data),
  }
}

test('post status changes require a notification choice offline and before --yes', async (t) => {
  const { calls, run } = await workspace(t)
  for (const args of [
    single,
    many,
    [...update, '--data', JSON.stringify({ statusId })],
    ['posts', 'bulk-status', '--data', JSON.stringify(batch)],
    ['api', 'patch', '/posts/' + a, '--data', JSON.stringify({ statusId })],
    [...raw, JSON.stringify(batch)],
  ]) {
    for (const flag of ['--dry-run', '--yes']) {
      const result = await run([...args, flag], 2)
      const named = args[0] === 'posts'
      assert.match(
        result.error.message,
        named ? /--notify true.*--notify false/ : /notifySubscribers/
      )
      assert.match(result.error.message, /followers/)
    }
  }
  assert.equal(calls.length, 0)
})

test('a preview gives the number of posts and notification choice without comment text', async (t) => {
  const { calls, run } = await workspace(t)
  for (const [args, notify, count] of [
    [single, false, 1],
    [many, true, 2],
  ]) {
    const preview = await run([
      ...args,
      '--comment',
      'Private draft text',
      '--notify',
      String(notify),
      '--dry-run',
    ])
    assert.equal(preview.data.records, count)
    assert.equal(preview.data.notifySubscribers, notify)
    assert.ok(preview.data.bodyFields.includes('comment'))
    assert.doesNotMatch(JSON.stringify(preview), /Private draft text/)
    assert.equal(preview.meta.sent, false)
  }
  const title = await run([...update, '--title', 'Correction', '--dry-run'])
  assert.deepEqual(title.data.bodyFields, ['title'])
  assert.equal(title.data.notifySubscribers, undefined)
  assert.equal(calls.length, 0)
})

test('the terminal confirms the follower choice and warns about publishing comments', async (t) => {
  const { decline, writes } = await workspace(t)
  const quiet = await decline([...single, '--notify', 'false'])
  assert.match(quiet.stderr, /Followers will not receive a status notification/)
  assert.doesNotMatch(quiet.stderr, /comment will be posted/)
  const loud = await decline([...many, '--notify', 'true', '--comment', 'Private draft'])
  assert.match(loud.stderr, /Followers can receive an email/)
  assert.match(loud.stderr, /comment will be posted on each selected post/)
  assert.doesNotMatch(loud.stderr, /Private draft/)
  assert.equal(writes().length, 0)
})

test('status IDs, related flags and bulk selection are validated before login', async (t) => {
  const { calls, run } = await workspace(t)
  const wrong = await run([...update, '--status', 'planned', '--notify', 'false', '--dry-run'], 2)
  assert.match(wrong.error.message, /post_status_.*quackback statuses list/)
  for (const args of [
    [...update, '--comment', 'Detail'],
    [...update, '--title', 'Edit', '--notify', 'false'],
    [...raw, JSON.stringify({ ...batch, postIds: [a, a], notifySubscribers: false })],
    [...single, '--notify', 'maybe'],
  ])
    await run([...args, '--yes'], 2)
  assert.equal(calls.length, 0)
})

test('confirmed choices survive named flags and JSON, partial changes exit 11', async (t) => {
  const { reply, run, writes } = await workspace(t)
  reply({ id: a, statusId })
  await run([...single, '--notify', 'false', '--yes'])
  assert.deepEqual(writes()[0].body, { statusId, notifySubscribers: false })
  const partial = { succeeded: [a], failed: [rejected] }
  for (const args of [
    [...many, '--notify', 'true'],
    [...raw, JSON.stringify({ ...batch, notifySubscribers: true })],
  ]) {
    reply(partial)
    const result = await run([...args, '--yes'], 11)
    assert.deepEqual(result.data, partial)
    assert.equal(result.meta.complete, false)
    assert.equal(result.error.code, 'partial_result')
    assert.match(result.error.message, /failed/i)
    assert.deepEqual(writes().at(-1).body, { ...batch, notifySubscribers: true })
  }
  reply({ succeeded: [], failed: [{ ...rejected, id: a }, rejected] })
  const none = await run([...many, '--notify', 'false', '--yes'], 11)
  assert.equal(none.data.failed.length, 2)
  assert.equal(none.meta.complete, false)
  assert.match(none.error.message, /2 of 2 posts were not confirmed/)
  reply({ succeeded: [b, a], failed: [] })
  const all = await run([...many, '--notify', 'false', '--yes'])
  assert.equal(all.meta.complete, true)
  assert.equal(all.error, null)
  assert.equal(writes().length, 5)
})

test('a failed status change can have committed a comment before the error', async (t) => {
  const { reply, run, writes } = await workspace(t)
  const unknown = { id: a, code: 'INTERNAL_ERROR', message: 'Could not change status' }
  for (const data of [
    { succeeded: [b], failed: [unknown] },
    { succeeded: [], failed: [rejected, unknown] },
  ]) {
    reply(data)
    const result = await run([...many, '--comment', 'Shipped', '--notify', 'true', '--yes'], 11)
    assert.deepEqual(result.data, data)
    assert.equal(result.error.code, 'partial_result')
    assert.equal(result.meta.complete, false)
    assert.match(result.error.message, /check the status and comments.*before trying again/i)
    assert.doesNotMatch(result.error.message, /retry only/i)
  }
  assert.equal(writes().length, 2)
})

test('offline API descriptions distinguish the CLI requirement from the server default', async (t) => {
  const { calls, run } = await workspace(t)
  for (const [method, path] of [
    ['PATCH', '/posts/{postId}'],
    ['POST', '/posts/bulk-status'],
  ]) {
    const { data } = await run(['api', 'describe', method, path])
    assert.equal(data.body.properties.notifySubscribers.default, true)
    assert.deepEqual(data.cliBodyRules.dependentRequired.statusId, ['notifySubscribers'])
    assert.deepEqual(data.cliBodyRules.dependentRequired.comment, ['statusId'])
  }
  assert.equal(calls.length, 0)
})

test('missing, repeated and unexpected result IDs leave the outcome unknown without retry', async (t) => {
  const { reply, run, writes } = await workspace(t)
  const responses = [
    null,
    { succeeded: [a, b] },
    { succeeded: [a], failed: [] },
    { succeeded: [b], failed: [rejected] },
    { succeeded: [a, b.slice(0, -1) + 's'], failed: [] },
    { succeeded: [a], failed: [null] },
    { succeeded: [a], failed: [rejected], complete: true },
  ]
  for (const data of responses) {
    reply(data)
    const result = await run([...many, '--notify', 'false', '--yes'], 12)
    assert.equal(result.data, null)
    assert.equal(result.meta.complete, false)
    assert.equal(result.error.code, 'outcome_unknown')
    assert.equal(result.error.retryable, false)
    assert.match(result.error.hint, /status and comments on every requested post/)
    assert.match(result.error.hint, /quackback comments list/)
  }
  assert.equal(writes().length, responses.length)
  reply(null)
  const singleFailure = await run(
    [...single, '--notify', 'true', '--comment', 'Shipped', '--yes'],
    12
  )
  assert.match(singleFailure.error.hint, /quackback comments list/)
})

test('support batches still require a complete flag that agrees with the ID lists', async (t) => {
  const { reply, run, writes } = await workspace(t)
  for (const kind of ['ticket', 'conversation']) {
    const record = id(kind)
    const args = [
      kind + 's',
      'bulk',
      '--data',
      JSON.stringify({ [kind + 'Ids']: [record], action: { type: 'assign', assignTo: null } }),
      '--yes',
    ]
    for (const extra of [{}, { complete: false }]) {
      reply({ succeeded: [record], failed: [], ...extra })
      const unknown = await run(args, 12)
      assert.equal(unknown.error.code, 'outcome_unknown')
    }
    reply({ succeeded: [record], failed: [], complete: true })
    assert.equal((await run(args)).meta.complete, true)
    reply({ succeeded: [], failed: [{ ...rejected, id: record }], complete: false })
    assert.equal((await run(args, 11)).meta.complete, false)
  }
  assert.equal(writes().length, 8)
})
