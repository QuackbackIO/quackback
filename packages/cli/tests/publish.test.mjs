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
  assert.equal(unknown.error.retryable, false)
  assert.equal(writes, 1)
  const replay = await cli(yes, { env })
  assert.equal(replay.data.id, receipt.id)
  assert.equal(writes, 2)
  assert.equal((await cli(yes, { env, code: 1 })).error.code, 'release_key_conflict')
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
