import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const publish = [
  'changelog',
  'publish',
  '--title',
  'Notes',
  '--key',
  'org/repo@v1',
  '--file',
  'body.md',
]
const identity = {
  workspaceId: 'workspace_' + suffix,
  principalId: 'principal_' + suffix,
  scopePrincipalId: null,
  keyKind: 'workspace',
  scopes: ['write:changelog'],
  capabilities: { changelogPublish: true },
}

test('release help explains first publication and the webhook effect', async (t) => {
  const { cli } = await sandbox(t)
  for (const action of ['create', 'update', 'publish']) {
    const { data } = await cli(['commands', 'changelog', action])
    const choice = data.flags.find((item) => item.flag.startsWith('--notify '))
    assert.match(choice.description, /email and in-app/)
    assert.match(choice.description, /changelog\.published.*webhook/)
    if (action === 'publish') assert.match(choice.description, /default true/)
    const { error } = await cli(['changelog', action, '--notify'], { code: 2 })
    assert.equal(error.message, 'Missing value for ' + choice.flag + '. ' + choice.description)
  }
})

test('release images are refused before approval, including uploaded and referenced images', async (t) => {
  const { cli, file } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send({ data: identity }))
  for (const image of [
    '![shot](https://example.test/shot.png)',
    '![shot](./shot.png)',
    '![shot](/api/storage/changelog-images/shot.png)',
    '![shot](data:image/png;base64,iVBORw0KGgo=)',
    '![shot][photo]\n\n[photo]: https://example.test/shot.png',
  ]) {
    await file('body.md', '# News\n\n' + image)
    const { error } = await cli([...publish, '--no-input'], { env, code: 2 })
    assert.match(error.message, /line 3.*remove.*changelog create/i)
    assert.doesNotMatch(error.message, /assets|shot.png|base64/)
  }
  assert.equal(calls.length, 0)
})

test('a release key requires approval and names both notification channels without private content', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('body.md', 'Private snippet')
  const { env, calls } = await mock(t, ({ url }, send) => {
    assert.equal(url.pathname, '/api/v1/me')
    return send({
      data: { ...identity, capabilities: { changelogPublish: true, changelogDelivery: true } },
    })
  })
  for (const choice of [[], ['--notify', 'true'], ['--notify', 'false']]) {
    const { error } = await cli([...publish, ...choice, '--no-input'], { env, code: 3 })
    assert.equal(error.code, 'confirmation_required')
    assert.equal(error.resource, 'org/repo@v1')
    const text = error.warnings.join(' ')
    assert.match(text, /new release.*immediately/i)
    assert.match(text, /email and in-app notifications/)
    assert.match(
      text,
      choice[1] === 'false' ? /changelog\.published.*will not run/ : /changelog\.published.*may run/
    )
    assert.doesNotMatch(text, /Private|Notes|repo|v1|body\.md/)
  }
  assert.ok(calls.every((call) => call.method === 'GET'))
})

test('publication requires a capability and confirmation and never replays a lost response', async (t) => {
  const { file, cli } = await sandbox(t)
  const content = 'Released a **feature**\n'
  const payloadDigest = createHash('sha256')
    .update(JSON.stringify(['v1', 'Notes', content]))
    .digest('hex')
  const receipt = {
    id: 'changelog_' + suffix,
    publishedAt: '2026-01-01T00:00:00.000Z',
    payloadDigest,
  }
  await file('body.md', content)
  let writes = 0,
    enabled = false
  const { env, calls } = await mock(t, ({ url, body }, send, res) => {
    if (url.pathname === '/api/v1/me')
      return send({ data: { ...identity, capabilities: { changelogPublish: enabled } } })
    assert.equal(url.pathname, '/api/v1/changelog/releases')
    assert.deepEqual(body, {
      workspaceId: identity.workspaceId,
      key: 'org/repo@v1',
      title: 'Notes',
      content,
    })
    if (++writes === 1) {
      res.destroy()
      return
    }
    if (writes === 2) return send({ data: receipt })
    return send({ error: { code: 'RELEASE_KEY_CONFLICT' } }, 409)
  })
  const yes = [...publish, '--yes']
  await cli(
    ['changelog', 'publish', '--key', 'untagged', '--file', 'body.md', '--title', 'X', '--yes'],
    { env, code: 2 }
  )
  assert.equal(calls.length, 0)
  assert.equal((await cli(yes, { env, code: 1 })).error.code, 'publish_unavailable')
  enabled = true
  await cli(publish, { env, code: 3 })
  assert.equal(writes, 0)
  const unknown = await cli(yes, { env, code: 12 })
  assert.equal(unknown.data.payloadDigest, payloadDigest)
  assert.equal(
    unknown.error.checkCommand,
    'quackback changelog list --fields id,title,content,publishedAt'
  )
  assert.ok(unknown.error.hint.includes(unknown.error.checkCommand))
  assert.match(unknown.error.hint, /different key.*can send.*again/i)
  assert.equal(unknown.error.retryable, false)
  assert.equal(writes, 1)
  const replay = await cli(yes, { env })
  assert.equal(replay.data.id, receipt.id)
  assert.equal(writes, 2)
  assert.equal((await cli(yes, { env, code: 1 })).error.code, 'release_key_conflict')
})

test('a lost response for a quiet release can be recovered with the same notification choice', async (t) => {
  const { file, cli } = await sandbox(t)
  const content = 'Quiet release\n'
  await file('body.md', content)
  const payloadDigest = createHash('sha256')
    .update(JSON.stringify(['v2', 'Notes', content, 'silent']))
    .digest('hex')
  const receipt = { id: 'changelog_' + suffix, publishedAt: '2026-01-01T00:00:00Z', payloadDigest }
  const writes = []
  const { env } = await mock(t, ({ url, body }, send, res) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: { ...identity, capabilities: { changelogPublish: true, changelogDelivery: true } },
      })
    assert.equal(url.pathname, '/api/v1/changelog/releases')
    writes.push(body)
    if (writes.length === 1) return res.destroy()
    send({ data: receipt })
  })
  const args = [...publish, '--notify', 'false', '--yes']
  const unknown = await cli(args, { env, code: 12 })
  assert.equal(writes.length, 1)
  assert.equal(writes[0].notify, false)
  assert.equal(unknown.data.payloadDigest, payloadDigest)
  assert.equal(unknown.error.retryable, false)
  assert.match(unknown.error.hint, /notification choice/)
  assert.doesNotMatch(unknown.error.hint, /send.*again/i)
  const recovered = await cli(args, { env })
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[1], writes[0])
  assert.equal(recovered.data.id, receipt.id)
  assert.equal(recovered.data.payloadDigest, payloadDigest)
})

test('older servers cannot receive an opt-out or a restricted audience as a best-effort write', async (t) => {
  const { file, cli } = await sandbox(t)
  await file('body.md', 'Release notes')
  const { env, calls } = await mock(t, ({ url }, send) => {
    assert.equal(url.pathname, '/api/v1/me')
    return send({ data: identity })
  })
  const now = new Date().toISOString()
  for (const [args, code] of [
    [[...publish, '--notify', 'false'], 'delivery_unavailable'],
    [
      [
        'changelog',
        'create',
        '--title',
        'Notes',
        '--content',
        'Body',
        '--notify',
        'false',
        '--published-at',
        now,
      ],
      'delivery_unavailable',
    ],
    [
      [
        'api',
        'patch',
        '/changelog/changelog_' + suffix,
        '--data',
        JSON.stringify({ segmentIds: ['segment_' + suffix] }),
      ],
      'delivery_unavailable',
    ],
    [
      [
        'categories',
        'create',
        '--name',
        'Private',
        '--segment-ids',
        JSON.stringify(['segment_' + suffix]),
      ],
      'targeting_unavailable',
    ],
  ]) {
    assert.equal((await cli([...args, '--yes'], { env, code: 1 })).error.code, code)
  }
  assert.equal(calls.length, 4)
  await cli([...publish, '--notify', 'maybe', '--yes'], { env, code: 2 })
  assert.equal(calls.length, 4)
})
