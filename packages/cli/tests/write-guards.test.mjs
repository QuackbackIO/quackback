import test from 'node:test'
import { strict as assert } from 'node:assert'
import { chmod, stat, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { sandbox, mock } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const key = 'qb_' + 'ab'.repeat(24)
const secret = 'issued-only-once'
const webhook = {
  id: 'webhook_' + suffix,
  name: 'Example',
  secret,
  url: 'https://hooks.example.test/private',
  lastError: 'private details',
}

async function workspace(t) {
  const { cli, file } = await sandbox(t)
  const { calls, origin } = await mock(t, ({ method, url }, send) => {
    const path = method + ' ' + url.pathname
    if (path === 'GET /api/v1/me')
      return send({
        data: {
          workspaceId: 'workspace_' + suffix,
          workspaceName: 'Example',
          keyKind: 'personal',
          principalId: 'principal_' + suffix,
          scopePrincipalId: 'principal_' + suffix,
          scopes: [
            'read:feedback',
            'write:feedback',
            'read:access',
            'write:access',
            'read:settings',
          ],
          capabilities: {},
        },
      })
    if (path === 'DELETE /api/v1/me/key')
      return send({ data: { id: 'api_key_' + suffix, revoked: true } })
    if (path === 'POST /api/v1/keys')
      return send({ data: { id: 'api_key_' + suffix, name: 'Example', secret } }, 201)
    if (path === 'GET /api/v1/webhooks') return send({ data: [webhook] })
    if (path === 'GET /api/v1/posts')
      return send({ error: { code: key, requestId: key, message: 'Invalid ' + key } }, 400)
    send({ error: { code: 'UNEXPECTED' } }, 404)
  })
  const env = { QUACKBACK_URL: origin, QUACKBACK_API_KEY: key }
  const run = (args, code = 0) => cli([...args, '--json'], { env, code })
  return { run, calls, cli, file }
}

test('noninteractive tag deletion requires confirmation before sending DELETE', async (t) => {
  const { run, calls } = await workspace(t)
  const result = await run(['tags', 'delete', 'post_tag_' + suffix, '--no-input'], 3)
  assert.equal(result.error.code, 'confirmation_required')
  assert.deepEqual(result.error.approvalArgs, ['--yes'])
  assert.ok(!calls.some((c) => c.method === 'DELETE'))
})

test('revoking the calling key sends DELETE only after confirmation', async (t) => {
  const { run, calls } = await workspace(t)
  const args = ['api', 'delete', '/me/key', '--no-input']
  const refused = await run(args, 3)
  assert.equal(refused.error.code, 'confirmation_required')
  assert.ok(!calls.some((c) => c.method === 'DELETE'))
  await run([...args, '--yes'])
  assert.deepEqual(
    calls.filter((c) => c.method === 'DELETE').map((c) => c.url.pathname),
    ['/api/v1/me/key']
  )
})

test('creating a key saves one-time credentials privately unless explicitly requested', async (t) => {
  const { run } = await workspace(t)
  const data = JSON.stringify({
    name: 'Example',
    roleId: 'role_' + suffix,
    scopes: ['read:feedback'],
  })
  const create = ['keys', 'create', '--data', data, '--yes']
  const result = await run(create)
  assert.ok(!JSON.stringify(result).includes(secret))
  const file = result.meta.secretFile
  if (process.getuid) {
    assert.equal((await stat(file)).mode & 0o777, 0o600)
    assert.equal((await stat(dirname(file))).mode & 0o777, 0o700)
  }
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.deepEqual(saved.secrets, [{ id: result.data.id, secret }])
  const visible = await run([...create, '--show-secrets'])
  assert.equal(visible.data.secret, secret)
  assert.equal(visible.meta.secretFile, undefined)
})

test('reading webhook details reports omitted private fields', async (t) => {
  const { run } = await workspace(t)
  const result = await run(['webhooks', 'list'])
  assert.equal(result.meta.privateFieldsOmitted, true)
  assert.deepEqual(result.data, [{ id: webhook.id, name: webhook.name }])
  assert.doesNotMatch(
    JSON.stringify(result),
    /issued-only-once|private details|hooks\.example\.test/
  )
})

test('server error fields cannot echo the supplied key', async (t) => {
  const { run, calls } = await workspace(t)
  const result = await run(['posts', 'list'], 1)
  assert.equal(calls.at(-1).url.pathname, '/api/v1/posts')
  assert.ok(!JSON.stringify(result).includes(key))
})

test(
  'profile commands require a private configuration directory',
  { skip: !process.getuid },
  async (t) => {
    const { cli, file, calls } = await workspace(t)
    const state = await file(
      'config/quackback/profiles.json',
      JSON.stringify({ version: 1, active: null, profiles: [] })
    )
    await chmod(state, 0o600)
    await chmod(dirname(state), 0o755)
    const result = await cli(['auth', 'list', '--json'], { code: 1 })
    assert.equal(result.error.code, 'unsafe_config')
    assert.deepEqual(calls, [])
  }
)

test('approval with no saved default explains how to select a workspace', async (t) => {
  const { cli } = await sandbox(t)
  const { origin, calls } = await mock(t, (_, send) => send({}, 401))
  const args = ['posts', 'delete', 'post_' + suffix, '--yes']
  for (const env of [
    {},
    { QUACKBACK_PROFILE: '' },
    { QUACKBACK_URL: origin },
    { QUACKBACK_API_KEY: key },
  ]) {
    const { error } = await cli(args, { env, code: 3 })
    assert.equal(error.code, 'workspace_required')
    assert.match(error.message, /QUACKBACK_URL and QUACKBACK_API_KEY/)
    assert.ok(!JSON.stringify(error).includes(key))
  }
  assert.deepEqual(calls, [])
})

test('experimental writes warn once in human output, except for quiet runs and previews', async (t) => {
  const { cli } = await sandbox(t)
  const conversation = 'conversation_' + suffix
  const { env } = await mock(t, ({ url, method }, send) => {
    if (url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId: 'workspace_' + suffix,
          principalId: 'principal_' + suffix,
          scopePrincipalId: null,
          keyKind: 'workspace',
          scopes: ['write:access', 'write:chat'],
          capabilities: {},
        },
      })
    if (method === 'POST' && url.pathname === '/api/v1/conversations/bulk')
      return send({ data: { succeeded: [conversation], failed: [], complete: true } })
    if (method === 'DELETE' && url.pathname.startsWith('/api/v1/tags/')) return send(null, 204)
    if (method === 'GET' && url.pathname === '/api/v1/roles') return send({ data: [] })
    if (method === 'POST' && url.pathname === '/api/v1/roles')
      return send({ data: { id: 'role_' + suffix, name: 'Example' } }, 201)
    send({}, 404)
  })
  const tag = 'post_tag_' + suffix
  const bulk = ['conversations', 'bulk', '--ids', conversation, '--action']
  for (const args of [
    ['roles', 'create', '--name', 'Example'],
    ['api', 'delete', '/tags/' + tag],
    [...bulk, JSON.stringify({ type: 'macro', macroId: 'macro_' + suffix })],
  ]) {
    const result = await cli([...args, '--yes', '--human'], { env })
    assert.match(result.stderr, /experimental/i)
    assert.equal(result.stderr.trim().split('\n').length, 1)
    assert.equal((await cli([...args, '--yes', '--human', '--quiet'], { env })).stderr, '')
    assert.equal((await cli([...args, '--dry-run', '--human'], { env })).stderr, '')
    await cli([...args, '--yes', '--json'], { env })
    await cli([...args, '--yes'], { env })
  }
  for (const args of [
    [...bulk, '{"type":"close"}', '--yes'],
    ['roles', 'list'],
    ['tags', 'delete', tag, '--yes'],
  ])
    assert.equal((await cli([...args, '--human'], { env })).stderr, '')
})
