import { strict as assert } from 'node:assert'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { mock, sandbox } from './helpers.mjs'
import { id } from './operation-inputs.mjs'

const ticket = id('ticket')
const conversation = id('conversation')
const content = 'Private message text'
const header = { name: 'Idempotency-Key', in: 'header' }

async function workspace(t, handle, supported = true) {
  const local = await sandbox(t)
  const { env, calls } = await mock(t, (call, send, res) => {
    if (call.url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId: id('workspace'),
          principalId: id('principal'),
          keyKind: 'personal',
          scopePrincipalId: null,
          scopes: ['read:chat', 'write:chat', 'write:feedback'],
          capabilities: {},
          api: { revision: 1 },
        },
      })
    if (call.url.pathname === '/api/v1/openapi/json') {
      if (supported === null) return send({}, 403)
      const post = { parameters: supported ? [header] : [] }
      return send({
        openapi: '3.1.0',
        info: { title: 'Quackback API' },
        paths: {
          '/tickets/{ticketId}/reply': { post },
          '/conversations/{conversationId}/reply': { post },
        },
      })
    }
    return handle(call, send, res)
  })
  return {
    ...local,
    env,
    calls,
    writes: () => calls.filter((call) => call.method !== 'GET'),
    lost: (args, input) => local.cli([...args, '--yes'], { env, code: 12, input }),
  }
}

for (const [group, thread] of [
  ['tickets', ticket],
  ['conversations', conversation],
]) {
  test(group + ' checks a committed reply and repeats it once with the printed key', async (t) => {
    const messages = []
    const receipts = new Map()
    const { cli, env, calls, file, writes, lost } = await workspace(t, (call, send, res) => {
      if (
        call.method === 'GET' &&
        call.url.pathname === '/api/v1/' + group + '/' + thread + '/messages'
      )
        return send({ data: messages, meta: { pagination: { hasMore: false, cursor: null } } })
      const key = call.headers['idempotency-key']
      const receipt = JSON.stringify([call.url.pathname, key, call.body])
      if (!key || !receipts.has(receipt)) {
        const message = { id: id('conversation_msg').slice(0, -1) + messages.length, ...call.body }
        messages.push(message)
        receipts.set(receipt, message)
      }
      if (writes().length === 1) return res.destroy()
      send({ data: receipts.get(receipt) }, 201)
    })
    await file('reply.md', content)
    const { error } = await lost([group, 'reply', thread, '--file', 'reply.md'])
    assert.equal(error.code, 'outcome_unknown')
    assert.equal(error.retryable, false)
    assert.equal(writes().length, 1)
    assert.match(
      error.retryKey,
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
    )
    assert.equal(error.checkCommand, 'quackback ' + group + ' messages ' + thread)
    assert.equal(
      error.retryCommand,
      'quackback ' +
        group +
        ' reply ' +
        thread +
        ' --file reply.md --retry-key ' +
        error.retryKey +
        ' --yes'
    )
    assert.match(error.hint, /24 hours.*repeat.*can send.*again/i)
    assert.doesNotMatch(JSON.stringify(error), /Private message|qb_/)
    const spec = calls.find((call) => call.url.pathname.endsWith('/openapi/json'))
    assert.equal(spec.headers.authorization, undefined)
    const run = (command) => cli(command.split(' ').slice(1), { env })
    const check = await run(error.checkCommand)
    assert.equal(check.data[0].content, content)
    const repeated = await run(error.retryCommand)
    assert.equal(repeated.data.id, check.data[0].id)
    assert.deepEqual(
      writes().map((call) => call.headers['idempotency-key']),
      [error.retryKey, error.retryKey]
    )
    assert.equal((await run(error.checkCommand)).data.length, 1)
  })

  test(group + ' notes carry a key but warn when only replies have receipts', async (t) => {
    const { lost, writes } = await workspace(t, (_, send) => send({}, 504))
    const { error } = await lost([group, 'note', thread, '--content', content])
    assert.ok(error.retryKey)
    assert.equal(writes()[0].headers['idempotency-key'], error.retryKey)
    assert.equal(
      error.checkCommand,
      'quackback ' + group + ' messages ' + thread + ' --include-internal true'
    )
    assert.match(error.retryCommand, /note .* --file - --retry-key /)
    assert.match(error.hint, /can send.*again/i)
    assert.doesNotMatch(JSON.stringify(error), /Private message|24 hours/)
  })
}

test('api post preserves a supplied key and stdin in human output after a gateway error', async (t) => {
  const { lost, writes } = await workspace(t, (_, send) => send({}, 502))
  const path = '/conversations/' + conversation + '/reply'
  const key = 'attempt_1:part.2-3'
  const { stderr } = await lost(
    ['api', 'post', path, '--data', '-', '--retry-key', key, '--human'],
    JSON.stringify({ content })
  )
  assert.equal(writes().length, 1)
  assert.equal(writes()[0].headers['idempotency-key'], key)
  assert.ok(stderr.includes('quackback conversations messages ' + conversation))
  assert.ok(stderr.includes('quackback api post ' + path + ' --data - --retry-key ' + key))
  assert.doesNotMatch(stderr, /Private message|qb_/)
})

test('old servers get fresh keys but no promise of protection', async (t) => {
  const { lost, file, writes } = await workspace(t, (_, send) => send({ data: null }), false)
  await file("my 'draft.json", JSON.stringify({ content }))
  const args = ['tickets', 'reply', ticket, '--data', "@my 'draft.json"]
  const first = await lost(args)
  const second = await lost(args)
  assert.notEqual(first.error.retryKey, second.error.retryKey)
  assert.equal(first.error.retryKey, writes()[0].headers['idempotency-key'])
  assert.ok(first.error.retryCommand.includes("--data '@my '\\''draft.json'"))
  assert.match(first.error.hint, /can send.*again/i)
  assert.doesNotMatch(JSON.stringify(first.error), /Private message|24 hours/)
})

test('inline attachments and text stay out of recovery commands', async (t) => {
  const { lost } = await workspace(t, (_, send) => send({}, 408))
  const { error } = await lost([
    'tickets',
    'reply',
    ticket,
    '--content',
    content,
    '--attachments',
    JSON.stringify([{ fileId: id('file'), name: 'private.png' }]),
  ])
  assert.match(error.retryCommand, /--data - --retry-key/)
  assert.match(error.hint, /JSON.*stdin/)
  assert.doesNotMatch(JSON.stringify(error), /Private message|private.png/)
})

test('retry keys are validated locally and restricted to replies and notes', async (t) => {
  const { cli } = await sandbox(t)
  const args = [
    'api',
    'post',
    '/tickets/' + ticket + '/note',
    '--data',
    JSON.stringify({ content }),
    '--dry-run',
    '--retry-key',
  ]
  await cli([...args, 'k'.repeat(128)])
  for (const key of ['', 'a b', 'k'.repeat(129), 'key\nother']) {
    const { error } = await cli([...args, key], { code: 2 })
    assert.match(error.message, /--retry-key/)
  }
  await cli(['api', 'post', '/posts', '--retry-key', 'k', '--dry-run'], { code: 2 })
})

test('help describes reply receipts and the risk of repeating a bulk macro', async (t) => {
  const { cli } = await sandbox(t)
  for (const command of [
    ['tickets', 'reply'],
    ['conversations', 'reply'],
    ['api', 'post'],
  ]) {
    const { stdout } = await cli([...command, '--help'])
    assert.match(
      stdout.replace(/\s+/g, ' '),
      /--retry-key.*same key, text and files.*24 hours.*Notes are not protected/i
    )
  }
  const { stdout } = await cli(['conversations', 'bulk', '--help'])
  assert.match(stdout.replace(/\s+/g, ' '), /macro.*can send.*again/i)
})

test('lost and partial bulk macro results warn about duplicate sends', async (t) => {
  const { cli, env, writes, lost } = await workspace(t, (_, send, res) => {
    if (writes().length === 1) return res.destroy()
    send({
      data: { complete: false, succeeded: [], failed: [{ id: conversation, code: 'CHECK_REPLY' }] },
    })
  })
  const body = { conversationIds: [conversation], action: { type: 'macro', macroId: id('macro') } }
  const args = ['conversations', 'bulk', '--data', JSON.stringify(body)]
  const preview = await cli([...args, '--dry-run'])
  assert.match(preview.data.warnings.join(' '), /can send.*again/i)
  const { error } = await lost(args)
  assert.match(error.hint, /can send.*again/i)
  assert.ok(error.hint.includes('quackback conversations messages'))
  const partial = await cli([...args, '--yes'], { code: 11, env })
  assert.match(partial.error.message, /can send.*again/i)
  assert.ok(writes().every((call) => !call.headers['idempotency-key']))
})

test('other writes suggest a catalog read for the affected collection or record', async (t) => {
  const { lost } = await workspace(t, (_, send) => send({}, 504))
  for (const [args, check] of [
    [
      ['boards', 'create', '--name', 'Test board', '--slug', 'test'],
      'boards list --fields id,name,slug',
    ],
    [
      ['tags', 'update', id('post_tag'), '--name', 'Test'],
      'tags get ' + id('post_tag') + ' --fields id,name',
    ],
    [['api', 'delete', '/boards/' + id('board')], 'boards get ' + id('board') + ' --fields id'],
    [['posts', 'delete', id('post')], 'posts get ' + id('post') + ' --fields id,deletedAt'],
    [
      ['comments', 'create', id('post'), '--content', content],
      'comments list ' + id('post') + ' --fields id,content,replies',
    ],
    [
      ['tickets', 'priority', ticket, '--priority', 'high'],
      'tickets get ' + ticket + ' --fields id,priority',
    ],
  ]) {
    const { error } = await lost(args)
    assert.equal(error.checkCommand, 'quackback ' + check)
    assert.ok(error.hint.includes(error.checkCommand))
    assert.doesNotMatch(JSON.stringify(error), /Private message|Test board|--yes/)
  }
})

test(
  'a lost reply prints the generated key and keeps the selected profile in both commands',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const { cwd, cli, env, writes } = await workspace(t, (_, __, res) => res.destroy())
    const local = {
      NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href,
    }
    const profile = ['--profile', 'work']
    const dir = join(cwd, 'config', 'quackback')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const saved = {
      name: 'work',
      origin: env.QUACKBACK_URL,
      workspaceId: id('workspace'),
      handle: 'test-work',
    }
    await writeFile(
      join(dir, 'profiles.json'),
      JSON.stringify({ version: 1, active: null, profiles: [saved] }),
      { mode: 0o600 }
    )
    const { stderr } = await cli(
      ['tickets', 'reply', ticket, '--file', '-', '--human', '--yes', ...profile],
      { env: local, code: 12, input: content }
    )
    const key = writes()[0].headers['idempotency-key']
    assert.ok(key)
    assert.ok(stderr.includes('quackback tickets messages ' + ticket + ' --profile work'))
    assert.ok(
      stderr.includes(
        'quackback tickets reply ' +
          ticket +
          ' --file - --retry-key ' +
          key +
          ' --profile work --yes'
      )
    )
    assert.doesNotMatch(stderr, /Private message|qb_/)
  }
)

test('a partial bulk macro result warns even when the failed action is unknown', async (t) => {
  const { cli, env } = await workspace(t, (_, send) =>
    send({
      data: { complete: false, succeeded: [], failed: [{ id: conversation, code: 'UNKNOWN' }] },
    })
  )
  const body = { conversationIds: [conversation], action: { type: 'macro', macroId: id('macro') } }
  const { error } = await cli(
    ['api', 'post', '/conversations/bulk', '--data', JSON.stringify(body), '--yes'],
    { env, code: 11 }
  )
  assert.match(error.message, /can send.*again/i)
})

test('file replies with inline attachments keep the text file and read attachment JSON from stdin', async (t) => {
  const { file, lost } = await workspace(t, (_, send) => send({}, 502))
  await file('draft.md', content)
  const { error } = await lost([
    'tickets',
    'reply',
    ticket,
    '--file',
    'draft.md',
    '--attachments',
    JSON.stringify([{ fileId: id('file') }]),
  ])
  assert.match(error.retryCommand, /--data - --file draft.md/)
  assert.match(error.hint, /attachments.*stdin/)
  assert.doesNotMatch(JSON.stringify(error), /Private message|file_01/)
})

test('a lost post creation checks linked posts and warns about duplicate confirmation cards', async (t) => {
  const { lost } = await workspace(t, (_, send) => send({}, 502))
  const { error } = await lost([
    'conversations',
    'create-post',
    conversation,
    '--board',
    id('board'),
    '--title',
    'Private title',
  ])
  assert.equal(error.checkCommand, 'quackback conversations posts ' + conversation)
  assert.match(error.hint, /can send.*again/i)
  assert.match(error.hint, /Retry only if you confirm it was not saved\.$/)
})

for (const [args, check] of [
  [
    ['workflows', 'run', id('workflow'), '--conversation-id', conversation],
    'messages ' + conversation + ' --include-internal true',
  ],
  [
    ['conversations', 'share-post', conversation, '--post-id', id('post')],
    'messages ' + conversation,
  ],
  [
    ['conversations', 'suggest-post', conversation, '--board', id('board'), '--title', content],
    'messages ' + conversation + ' --include-internal true',
  ],
  [['conversations', 'track', conversation, '--post-id', id('post')], 'posts ' + conversation],
]) {
  test(args.slice(0, 2).join(' ') + ' checks the thread before another send', async (t) => {
    const { lost, writes } = await workspace(t, (_, send) => send({}, 504))
    const { error } = await lost(args)
    assert.equal(error.checkCommand, 'quackback conversations ' + check)
    assert.ok(error.hint.includes(error.checkCommand))
    assert.match(error.hint, /repeat.*can send.*again/i)
    if (args[1] === 'share-post') assert.match(error.hint, /card.*workspace/i)
    if (args[0] === 'workflows') assert.match(error.hint, /webhooks.*again/i)
    assert.doesNotMatch(error.hint, /Private message/)
    assert.equal(writes().length, 1)
  })
}

test('lost install instructions can only be checked with the recipient', async (t) => {
  const { lost } = await workspace(t, (_, send) => send({}, 504))
  const { error } = await lost(
    ['widget', 'send-instructions', '--data', '-'],
    JSON.stringify({ email: 'reader@example.test' })
  )
  assert.equal(error.checkCommand, undefined)
  assert.match(error.hint, /ask the recipient/i)
  assert.match(error.hint, /repeat.*can send.*again/i)
  assert.doesNotMatch(error.hint, /reader@|widget get/)
})

for (const [group, body] of [
  ['keys', { name: 'Test key', roleId: id('role'), scopes: ['read:feedback'] }],
  ['webhooks', { url: 'https://example.test/private', events: ['post.created'] }],
]) {
  test(group + ' creation checks for a record with a lost secret', async (t) => {
    const { lost } = await workspace(t, (_, send) => send({}, 502))
    const { error } = await lost([group, 'create', '--data', '-'], JSON.stringify(body))
    const fields =
      group === 'keys' ? 'id,name,role,scopes,createdAt,keyPrefix' : 'id,events,createdAt,status'
    assert.equal(error.checkCommand, 'quackback ' + group + ' list --fields ' + fields)
    assert.ok(error.hint.includes(error.checkCommand))
    assert.match(error.hint, /secret.*cannot be read back/i)
    assert.match(error.hint, group === 'keys' ? /revoke.*create/i : /delete.*create/i)
    assert.doesNotMatch(error.hint, /Test key|example.test/)
  })
}

test('no guessed queue, overview, conversation or query can verify these writes', async (t) => {
  const { lost } = await workspace(t, (_, send) => send({}, 502))
  for (const args of [
    ['moderation', 'approve-post', id('post')],
    ['downtimes', 'dismiss', id('status_downtime')],
    ['macros', 'apply', id('macro'), '--conversation-id', conversation],
    [
      'apps',
      'link',
      '--post-id',
      id('post'),
      '--integration-type',
      'example',
      '--external-id',
      'private-reference',
    ],
  ]) {
    const { error } = await lost(args)
    assert.equal(error.checkCommand, undefined)
    assert.match(error.hint, /workspace/i)
    assert.doesNotMatch(error.hint, /quackback |private-reference|\$/)
  }
})

test('a timed out write still gives the key when the public contract is unavailable', async (t) => {
  const { cli, env, writes } = await workspace(t, () => {}, null)
  // Let the real request time out before the subprocess test deadline.
  const setup =
    'const timeout = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = ms => timeout(Math.min(ms, 1000))'
  const { error } = await cli(
    [
      'api',
      'post',
      '/tickets/' + ticket + '/reply',
      '--data',
      JSON.stringify({ content }),
      '--yes',
    ],
    {
      env: { ...env, NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(setup) },
      code: 12,
    }
  )
  assert.equal(error.code, 'outcome_unknown')
  assert.equal(writes().length, 1)
  assert.ok(error.retryKey)
  assert.equal(error.retryKey, writes()[0].headers['idempotency-key'])
  assert.match(error.retryCommand, /--data - --retry-key/)
  assert.match(error.hint, /can send.*again/i)
  assert.doesNotMatch(JSON.stringify(error), /Private message|24 hours/)
})

for (const [args, check] of [
  [['tickets', 'unwatch', ticket], 'tickets watch-status ' + ticket],
  [
    [
      'tickets',
      'create-issue',
      ticket,
      '--provider',
      'example',
      '--message',
      'omit',
      '--revision',
      'a'.repeat(64),
    ],
    'tickets issues ' + ticket,
  ],
  [
    ['downtimes', 'set-reply', id('status_downtime'), '--body', content],
    'downtimes conversations ' + id('status_downtime'),
  ],
]) {
  test('check the affected records after ' + args.slice(0, 2).join(' '), async (t) => {
    const { lost } = await workspace(t, (_, send) => send({}, 504))
    const { error } = await lost(args)
    assert.equal(error.checkCommand, 'quackback ' + check)
    assert.doesNotMatch(error.hint, /private-reference/)
  })
}

test('a vote check identifies voters instead of relying on the count', async (t) => {
  const { lost } = await workspace(t, (_, send) => send({}, 502))
  const { error } = await lost(['posts', 'vote', id('post')])
  assert.equal(error.checkCommand, 'quackback posts voters ' + id('post'))
})

test('a lost one-time code cannot be checked in the widget configuration', async (t) => {
  const { lost } = await workspace(t, (_, send) => send({}, 504))
  const { error } = await lost(['widget', 'pair'])
  assert.equal(error.code, 'outcome_unknown')
  assert.doesNotMatch(error.hint, /widget get/)
})

test('imported monitors can be checked even though their URLs are private', async (t) => {
  const { lost } = await workspace(t, (_, send) => send({}, 502))
  const { error } = await lost([
    'monitors',
    'import',
    '--format',
    'csv',
    '--content',
    'name\nExample',
  ])
  assert.equal(error.checkCommand, 'quackback monitors list --fields id,name,checkType')
})
