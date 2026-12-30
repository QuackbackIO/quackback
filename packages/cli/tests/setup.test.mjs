import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { sandbox, mock } from './helpers.mjs'

const operator = 'operator-secret-' + 'x'.repeat(40)
const owner = 'qb_' + 'a'.repeat(48)
const email = 'admin@example.test'
const fields = { workspaceName: 'Blueprint', adminName: 'Ava Lee', adminEmail: email }
const id = (prefix) => prefix + '_01h455vb4pex5vsknk084sn02q'
const data = {
  workspace: { id: id('workspace') },
  admin: { email, principalId: id('principal') },
  apiKey: { id: id('api_key'), key: owner },
  reusedExistingAccount: false,
}
const args = (origin, path = 'first.key') => [
  'workspace',
  'setup',
  '--url',
  origin,
  '--workspace-name',
  fields.workspaceName,
  '--admin-name',
  fields.adminName,
  '--admin-email',
  email,
  '--out',
  path,
  '--json',
]
const flags = ['--yes', '--with-token']
const info = { protocol: 1, hosting: 'self-hosted', deviceLogin: true, operatorSetup: true }

test('setup requires a distinct operator token, explicit approval, private exclusive output and a specific origin', async (t) => {
  const { cli, cwd, file } = await sandbox(t)
  const { origin, calls, env } = await mock(t, (call, send) =>
    call.url.pathname === '/api/cli' ? send(info) : send({ data }, 201)
  )
  const preview = await cli([...args(origin), '--dry-run'], { env })
  const schema = await cli(['commands', 'workspace', 'setup'])
  assert.ok(schema.data.output.fields.includes('next'))
  assert.equal(preview.meta.sent, false)
  const refused = await cli([...args(origin), '--with-token'], { input: operator, code: 3 })
  assert.equal(refused.error.code, 'confirmation_required')
  assert.equal(refused.error.resource, fields.workspaceName)
  assert.equal(refused.error.origin, origin)
  assert.match(refused.error.warnings[0], /verified account.*signed out/)
  assert.match(refused.error.warnings[1], /Owner workspace key/)
  assert.deepEqual(preview.meta.warnings, refused.error.warnings)
  assert.equal(calls.length, 0)
  await cli([...args(origin), ...flags], { input: owner, env, code: 2 })
  await cli([...args(origin), ...flags], { input: 'short', code: 2 })
  await cli([...args(origin), ...flags, '--profile', 'team'], { input: operator, code: 2 })
  await cli([...args('http://unsafe.example.test'), ...flags], { input: operator, code: 2 })
  await file('existing', 'keep')
  await cli([...args(origin, 'existing'), ...flags], { input: operator, code: 1 })
  if (process.platform !== 'win32') {
    await symlink(join(cwd, 'existing'), join(cwd, 'alias'))
    await cli([...args(origin, 'alias'), ...flags], { input: operator, code: 1 })
  }
  assert.equal(calls.length, 0)
  const result = await cli([...args(origin), ...flags], { input: operator + '\n', env })
  assert.equal(result.data.workspaceId, data.workspace.id)
  if (process.platform === 'linux') {
    assert.match(result.data.next, /login --url .*--with-token < 'first.key'/)
    assert.match(result.meta.note, /default profile.*unset QUACKBACK_URL and QUACKBACK_API_KEY/)
  } else assert.match(result.data.next, /QUACKBACK_URL.*QUACKBACK_API_KEY/)
  assert.ok(![operator, owner].some((secret) => JSON.stringify(result).includes(secret)))
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url.pathname, '/api/cli')
  assert.equal(calls[0].headers.authorization, undefined)
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[1].url.pathname, '/api/v1/setup')
  assert.equal(calls[1].headers.authorization, 'Bearer ' + operator)
  assert.deepEqual(calls[1].body, fields)
  assert.equal(await readFile(join(cwd, 'first.key'), 'utf8'), owner + '\n')
  if (process.platform !== 'win32')
    assert.equal((await stat(join(cwd, 'first.key'))).mode & 0o777, 0o600)
  await cli([...args(origin), ...flags], { input: operator, code: 1 })
  await cli(['api', 'post', '/setup', '--yes', '--json'], { env, code: 2 })
  assert.equal(calls.length, 2)
})

test('a size refusal during setup points to the server and proxy limits and leaves no key', async (t) => {
  const { cli, cwd } = await sandbox(t)
  const { origin, calls } = await mock(t, (call, send) =>
    call.url.pathname === '/api/cli' ? send(info) : send({}, 413)
  )
  const { error } = await cli([...args(origin), ...flags], { input: operator, code: 1 })
  assert.equal(error.code, 'too_large')
  assert.equal(error.retryable, false)
  assert.deepEqual(
    calls.map((c) => c.method),
    ['GET', 'POST']
  )
  await assert.rejects(stat(join(cwd, 'first.key')), { code: 'ENOENT' })
  assert.match(error.hint, /server and any proxy/)
  assert.doesNotMatch(error.hint, /text|fewer items/)
})

test('a managed or incompatible server never receives the operator token or administrator details', async (t) => {
  const { cli, cwd } = await sandbox(t)
  let state = info,
    status = 200
  const { origin, calls } = await mock(t, (_, send) => send(state, status, { Location: '/moved' }))
  for (const [change, code] of [
    [{ hosting: 'cloud' }, 200],
    [{ operatorSetup: false }, 200],
    [{ protocol: 2 }, 200],
    [{ protocol: -1 }, 200],
    [{}, 302],
    [{}, 503],
  ]) {
    status = code
    state = { ...info, ...change }
    const count = calls.length
    const check = await cli([...args(origin), ...flags], { input: operator, code: 3 })
    assert.equal(calls.length, count + 1)
    assert.equal(calls[count].url.pathname, '/api/cli')
    assert.equal(calls[count].headers.authorization, undefined)
    assert.equal(calls[count].body, null)
    assert.ok(!JSON.stringify(check).includes(operator))
    await assert.rejects(stat(join(cwd, 'first.key')), { code: 'ENOENT' })
  }
})

if (process.platform === 'linux')
  test('the printed setup command reads the owner file and signs in to the same origin', async (t) => {
    const { cli, cwd } = await sandbox(t)
    const { origin, calls } = await mock(t, ({ url, headers }, send) => {
      if (url.pathname === '/api/cli') return send(info)
      if (url.pathname === '/api/v1/setup') return send({ data }, 201)
      assert.equal(url.pathname, '/api/v1/me')
      assert.equal(headers.authorization, 'Bearer ' + owner)
      send({
        data: {
          workspaceId: data.workspace.id,
          principalId: data.admin.principalId,
          scopePrincipalId: null,
          keyKind: 'workspace',
          scopes: ['read:feedback'],
          capabilities: {},
        },
      })
    })
    const file = "Ava's $owner file.key"
    const { stdout } = await cli([...args(origin, file).slice(0, -1), '--human', ...flags], {
      input: operator,
    })
    assert.ok(stdout.includes(data.apiKey.id))
    assert.ok(!stdout.includes(owner) && !stdout.includes(operator))
    const command = stdout.split('\n').find((s) => s.startsWith('quackback auth login '))
    assert.ok(command?.includes(origin))
    // Limit this synthetic shell to the CLI under test, with a stub keychain.
    const result = await promisify(execFile)(
      '/bin/sh',
      ['-c', 'quackback() { exec "$NODE" "$CLI" "$@" --json; }\n' + command],
      {
        cwd,
        env: {
          HOME: cwd,
          PATH: '',
          NODE: process.execPath,
          CLI:
            process.env.QB_TEST_BINARY ||
            fileURLToPath(new URL('../dist/quackback.js', import.meta.url)),
          NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href,
        },
      }
    )
    const login = JSON.parse(result.stdout)
    assert.equal(login.data.workspaceId, data.workspace.id)
    assert.equal(login.data.profile, 'owner')
    assert.equal(login.data.origin, origin)
    assert.equal(calls.length, 3)
  })

test('setup does not follow redirects or retry an uncertain creation. Rejected responses leave no key file', async (t) => {
  const { cli, cwd } = await sandbox(t)
  let status
  const { origin, calls } = await mock(t, (call, send) =>
    call.url.pathname === '/api/cli'
      ? send({}, 404)
      : send(
          status === 201
            ? { data: { ...data, apiKey: { key: operator } } }
            : { error: { message: 'Refused ' + operator } },
          status,
          { Location: '/admin' }
        )
  )
  for (const [http, code] of [
    [401, 4],
    [404, 3],
    [409, 3],
    [503, 12],
    [307, 12],
    [201, 12],
  ]) {
    status = http
    const before = calls.length
    const reply = await cli([...args(origin), ...flags], { input: operator, code })
    assert.equal(calls.length, before + 2)
    assert.equal(calls[before].headers.authorization, undefined)
    assert.equal(calls[before + 1].url.pathname, '/api/v1/setup')
    assert.ok(!JSON.stringify(reply).includes(operator))
    if (http >= 400 && http < 500) {
      assert.equal(reply.error.serverMessage, 'Refused [redacted]')
      assert.equal(reply.error.untrusted, true)
    }
    await assert.rejects(stat(join(cwd, 'first.key')), { code: 'ENOENT' })
  }
})

test('offline setup ends with the local preview notice', async (t) => {
  const { cli } = await sandbox(t)
  const { stdout } = await cli([
    ...args('https://setup.example.test').slice(0, -1),
    '--dry-run',
    '--human',
  ])
  assert.ok(stdout.trimEnd().endsWith('Nothing was sent. Access was not checked.'))
})
