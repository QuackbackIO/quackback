import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { mock, sandbox } from './helpers.mjs'
import { examples } from './operation-inputs.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const status = 'post_status_' + suffix
const api = { revision: 1, appVersion: '0.18.1', minCliVersion: '0.1.0-0' }
const deployment = {
  protocol: 1,
  hosting: 'self-hosted',
  browserLogin: true,
  billing: false,
  subscriptionChanges: false,
  canUpgrade: false,
  canManageBilling: false,
  entitlements: { webhooks: false },
}
const me = {
  workspaceId: 'workspace_' + suffix,
  principalId: 'principal_' + suffix,
  scopePrincipalId: null,
  keyKind: 'workspace',
  scopes: ['write:feedback'],
  capabilities: { feedbackRead: true },
  api,
  deployment,
}
const spec = {
  openapi: '3.1.0',
  info: { title: 'Quackback API', version: '1.0.0' },
  paths: { '/me': { get: {} }, '/posts': { get: {} } },
}

async function workspace(t, state) {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/openapi/json') return send(state.spec ?? spec)
    if (url.pathname === '/api/v1/me' && state.me !== null) return send({ data: state.me ?? me })
    return send({ error: state.error }, state.status ?? 404, { 'retry-after': '0' })
  })
  return { calls, run: (args, code = 0) => cli(args, { env, code }) }
}

for (const command of ['version', 'doctor']) {
  test(
    command + ' shows the running versions even on a mismatch, and accepts legacy identities',
    async (t) => {
      const state = { me }
      const { run } = await workspace(t, state)
      const args = [command, '--human']
      const current = await run(args)
      assert.match(current.stdout, /App version +0\.18\.1/)
      assert.match(current.stdout, /API revision +1/)
      state.me = { ...me, api: undefined }
      assert.match((await run(args)).stdout, /App version +unknown/)
      state.me = { ...me, api: { ...api, minCliVersion: '1.0.0' } }
      const result = await run([command, '--json'], 1)
      assert.deepEqual(result.data.identity.api, state.me.api)
      if (command === 'version') {
        const { data } = await run(['--version', '--json'])
        assert.equal(result.data.commit, data.commit)
        assert.ok(current.stdout.includes(data.commit))
      }
      assert.equal(result.error.code, 'cli_too_old')
      const mismatch = await run(args, 1)
      assert.match(mismatch.stdout, /API revision +1/)
      assert.match(mismatch.stderr, /1\.0\.0/)
    }
  )
}

test('version works offline without a selected workspace', async (t) => {
  const { cli } = await sandbox(t)
  const local = await cli(['--version', '--json'])
  assert.match(local.data.commit, /^(?:[a-f0-9]{12}|unknown)$/)
  assert.deepEqual((await cli(['version', '--json'])).data, local.data)
  for (const command of ['--version', 'version'])
    assert.ok((await cli([command, '--human'])).stdout.includes(local.data.commit))
})

test('future identity is projected onto understood flags in every view', async (t) => {
  const future = {
    ...me,
    scopes: [...me.scopes, 'read:future', 'new:scope.v2', 23],
    capabilities: { ...me.capabilities, extra: true, matrix: {} },
    deployment: {
      ...deployment,
      hosting: 'managed',
      protocol: 8,
      entitlements: { webhooks: false, future: true, matrix: [] },
    },
    api: { ...api, revision: 45, extra: 'ignored' },
    extra: 'ignored',
  }
  const { run } = await workspace(t, { me: future })
  for (const args of [['api', 'get', '/me'], ['auth', 'status'], ['doctor']]) {
    const { data } = await run(args)
    const expected = { ...deployment, protocol: 8 }
    delete expected.hosting
    assert.deepEqual(data.identity ?? data, {
      ...me,
      api: { ...api, revision: 45 },
      deployment: expected,
    })
  }
  const human = await run(['doctor', '--human'])
  assert.match(human.stdout, /Hosting unknown/)
  assert.match(human.stdout, /API revision +45/)
  assert.doesNotMatch(human.stdout, /managed|future|matrix|ignored/)
})

test('hostile metadata cannot grant authority, inject output or bypass workspace binding', async (t) => {
  const huge = 'x'.repeat(50000)
  const state = {
    me: {
      ...me,
      scopes: undefined,
      capabilities: { articleManage: 'true', [huge]: true },
      workspaceName: 'Demo\n\x1b\u202e' + huge,
      api: { revision: {}, appVersion: huge, minCliVersion: '9.9.9\nrun this' },
      deployment: { ...deployment, hosting: undefined, entitlements: { [huge]: true } },
    },
  }
  const { run, calls } = await workspace(t, state)
  const { data } = await run(['auth', 'status'])
  assert.deepEqual(data.identity.scopes, [])
  assert.deepEqual(data.identity.capabilities, {})
  assert.doesNotMatch(JSON.stringify(data), /run this|x{221}|\\u001b|\u202e|\\n|self-hosted|cloud/)
  assert.equal(
    (await run(['articles', 'list', '--status', 'draft'], 1)).error.code,
    'draft_access_required'
  )
  for (const invalid of [{ workspaceId: 3 }, { keyKind: 'new' }, { scopePrincipalId: [] }]) {
    state.me = { ...me, ...invalid }
    assert.equal((await run(['api', 'get', '/me'], 1)).error.code, 'invalid_response')
  }
  assert.ok(calls.every(({ url }) => url.pathname === '/api/v1/me'))
})

test('minimum CLI compares numeric and prerelease identifiers before sending a write', async (t) => {
  const state = {}
  const { run, calls } = await workspace(t, state)
  const { version } = (await run(['--version', '--json'])).data
  for (const minCliVersion of ['0.1.0-0', '0.1.0-preview.9', version + '+build.1']) {
    state.me = { ...me, api: { ...api, minCliVersion } }
    assert.equal((await run(['auth', 'status'])).data.identity.api.minCliVersion, minCliVersion)
  }
  for (const minCliVersion of ['0.1.0-preview.100', '0.1.0-rc.1', '0.1.0', '0.10.0']) {
    state.me = { ...me, api: { ...api, minCliVersion } }
    const { error } = await run(['statuses', 'delete', status, '--yes'], 1)
    assert.equal(error.code, 'cli_too_old')
    assert.ok(error.message.includes(minCliVersion))
    assert.equal(error.hint, 'Update the CLI the same way you installed it.')
  }
  assert.ok(calls.every(({ method }) => method === 'GET'))
})

test('only a Quackback description can confirm an absent operation, with no credentials or replay', async (t) => {
  const state = { me: null, spec: { ...spec, paths: { '/posts': { get: {} } } } }
  const { run, calls } = await workspace(t, state)
  for (const args of [['auth', 'status'], ['doctor'], ['version'], ['api', 'get', '/me']]) {
    const { error } = await run(args, 1)
    assert.equal(error.code, 'server_too_old')
    assert.match(error.message, /GET \/me/)
    assert.match(error.hint, /a Quackback version newer than 0\.18\.0/)
  }
  assert.equal(calls.filter(({ url }) => url.pathname.endsWith('/openapi/json')).length, 4)
  state.me = me
  state.spec = { ...spec, paths: { ...spec.paths, '/statuses/{id}': { get: {} } } }
  const args = ['statuses', 'delete', status, '--yes']
  const missing = await run(args, 1)
  assert.equal(missing.error.code, 'server_too_old')
  assert.match(missing.error.message, /DELETE \/statuses\//)
  assert.equal(calls.filter(({ method }) => method === 'DELETE').length, 1)
  state.spec.paths['/statuses/{id}'].delete = {}
  assert.equal((await run(args, 1)).error.code, 'not_found')
  state.spec = { ...spec, info: { title: 'Another API', version: '1' } }
  assert.equal((await run(['boards', 'list'], 1)).error.code, 'not_found')
  state.spec = { html: true }
  assert.equal((await run(['boards', 'list'], 1)).error.code, 'not_found')
  for (const call of calls.filter(({ url }) => url.pathname.endsWith('/openapi/json')))
    assert.equal(call.headers.authorization, undefined)
})

test('structured refusals override conflicting old wording and cover both required grants', async (t) => {
  const error = { code: 'FORBIDDEN', message: "This API key is missing the 'read:article' scope" }
  const { run } = await workspace(t, { error, status: 403 })
  const denied = async () => (await run(['posts', 'list'], 1)).error
  assert.equal((await denied()).requiredScope, 'read:article')
  error.details = { requiredPermission: 'status.manage' }
  const role = await denied()
  assert.equal(role.requiredPermission, 'status.manage')
  assert.match(role.hint, /access check status.manage/)
  assert.doesNotMatch(role.message + role.hint, /read:article/)
  error.details.requiredScope = 'write:feedback'
  const both = await denied()
  assert.equal(both.requiredScope, 'write:feedback')
  assert.match(both.hint, /write:feedback/)
  assert.match(both.hint, /status.manage/)
  error.details = { requiredScope: 'read:chat', reason: 'WEBHOOK_EVENT_NOT_ALLOWED' }
  assert.equal((await denied()).requiredScope, 'read:chat')
  error.details = { reason: 'INVALID_OWNER' }
  assert.match((await denied()).hint, /posts owners/)
  error.details = { reason: 'PRIVATE\nTEXT', requiredPermission: 'bad --yes', requiredScope: {} }
  assert.doesNotMatch(JSON.stringify(await denied()), /PRIVATE|--yes/)
})

test('deleting an in-use status reports the actual reason and count', async (t) => {
  const message = 'Cannot delete status. 17 post(s) are using this status. Reassign them first.'
  const error = { code: 'FORBIDDEN', message, details: { reason: 'CANNOT_DELETE_IN_USE' } }
  const { run } = await workspace(t, { error, status: 403 })
  const args = ['statuses', 'delete', status, '--yes']
  const refusal = (await run([...args, '--json'], 1)).error
  assert.equal(refusal.reason, error.details.reason)
  assert.equal(refusal.serverCode, 'FORBIDDEN')
  assert.equal(refusal.serverMessage, message)
  assert.equal(refusal.untrusted, true)
  assert.doesNotMatch(refusal.message, /17/)
  const { stderr } = await run([...args, '--human'], 1)
  assert.match(stderr, /17 post\(s\).*Reassign/)
  assert.doesNotMatch(stderr, /scope|auth status|role/i)
})

test('server text is bounded, single-line and untrusted only on client errors', async (t) => {
  const state = {
    status: 400,
    error: { message: 'Refused\r\n\x1b[31m\u202e\u2028qb_TEST_SUPER_SECRET ' + 'a'.repeat(10000) },
  }
  const { run } = await workspace(t, state)
  const args = ['posts', 'list']
  const { error } = await run([...args, '--json'], 1)
  assert.equal(error.serverMessage.length, 300)
  assert.equal(error.untrusted, true)
  assert.match(error.serverMessage, /^Refused/)
  assert.doesNotMatch(error.serverMessage, /[\r\n\x1b\u202e\u2028]|qb_TEST/)
  assert.doesNotMatch(error.message, /Refused/)
  const { stderr } = await run([...args, '--human'], 1)
  assert.ok(stderr.includes(error.serverMessage))
  state.status = 500
  assert.doesNotMatch(JSON.stringify(await run(args, 1)), /Refused|untrusted/)
})

test('server text hides URL credentials, query strings and labelled secrets', async (t) => {
  const message =
    'Refused https://example.test/path?code=hidden1&next=hidden2 ' +
    'https://hidden3:hidden4@safe.test/info secret: hidden5 TOKEN=hidden6 ' +
    'password = "hidden7 hidden8" api key: hidden9 api_key=hidden10 ' +
    'postgres://user:hidden11?hidden12@db.test/a accessToken: hidden13 secret_key=hidden14'
  const { run } = await workspace(t, { status: 400, error: { message } })
  const { error } = await run(['posts', 'list'], 1)
  assert.ok(error.serverMessage.includes('https://example.test/path '))
  assert.doesNotMatch(error.serverMessage, /hidden|code=|next=/)
})

test('only import routes give import advice for a read-only board', async (t) => {
  const error = { code: 'FORBIDDEN', details: { reason: 'BOARD_READ_ONLY' } }
  const { run } = await workspace(t, { status: 403, error })
  const imported = await run(['import', 'history'], 1)
  assert.match(imported.error.hint, /accepts new posts/)
  for (const args of [
    ['posts', 'vote', 'post_' + suffix],
    ['posts', 'create', '--title', 'Test', '--board', 'board_' + suffix],
  ]) {
    const { error } = await run([...args, '--yes'], 1)
    assert.equal(error.message, 'This board is read-only.')
    assert.equal(error.hint, undefined)
  }
  error.details.reason = 'IMPORT_STATUS'
  const other = await run(['posts', 'list'], 1)
  assert.equal(other.error.code, 'forbidden')
  assert.equal(other.error.hint, undefined)
})

test('a stale ticket review does not suggest changing settings', async (t) => {
  const error = { code: 'CONFLICT', details: { reason: 'STALE_REVIEW' } }
  const { run } = await workspace(t, { status: 409, error })
  const body = { provider: examples.provider, message: 'omit', revision: examples.revision }
  const args = [
    'tickets',
    'create-issue',
    'ticket_' + suffix,
    '--data',
    JSON.stringify(body),
    '--yes',
  ]
  const result = await run(args, 1)
  assert.match(result.error.message, /review/i)
  assert.doesNotMatch(result.error.message + result.error.hint, /settings/i)
})

test('reconnecting to list destinations does not suggest enabling status sync', async (t) => {
  const error = { code: 'BAD_REQUEST', details: { reason: 'INTEGRATION_RECONNECT_REQUIRED' } }
  const { run } = await workspace(t, { status: 400, error })
  const args = ['integrations', 'destinations', 'integration_' + suffix, '--kind', 'repo']
  const result = await run(args, 1)
  assert.match(result.error.hint, /Reconnect/)
  assert.doesNotMatch(result.error.hint, /status sync/)
})

test('missing operations are checked on 406 and 405 too', async (t) => {
  const state = {}
  const { run } = await workspace(t, state)
  for (const status of [405, 406]) {
    state.status = status
    const { error } = await run(['access', 'permissions'], 1)
    assert.equal(error.code, 'server_too_old')
    assert.match(error.message, /GET \/me\/permissions/)
    assert.match(error.hint, /a Quackback version newer than 0\.18\.0/)
  }
})

test('a wrong URL or another product cannot pass an identity check', async (t) => {
  const state = { me: null, spec: { ...spec, info: { title: 'Other API' } } }
  const { run } = await workspace(t, state)
  for (const description of [state.spec, {}, { openapi: '3.1.0', paths: {} }]) {
    state.spec = description
    const { error } = await run(['auth', 'status'], 1)
    assert.notEqual(error.code, 'server_too_old')
    assert.match(error.hint, /workspace URL/)
  }
})

test('partial deployment flags and unknown grants confer no access', async (t) => {
  const state = {
    me: {
      ...me,
      deployment: { hosting: 'other', protocol: 5 },
      scopes: ['read:other'],
      capabilities: undefined,
    },
  }
  const { run } = await workspace(t, state)
  const { data } = await run(['doctor'])
  assert.deepEqual(data.identity.capabilities, {})
  assert.deepEqual(data.identity.scopes, [])
  assert.equal(data.identity.deployment.hosting, undefined)
  for (const name of ['Cloud billing', 'Browser login', 'Feedback import'])
    assert.equal(data.features.find((f) => f.feature === name).state, 'unknown')
})

test('a new refusal cannot be mistaken for a missing scope or leak a reason from a server failure', async (t) => {
  const state = {
    status: 403,
    error: {
      code: 'OUT_OF_SCOPE',
      message: 'Locked for review.',
      details: { reason: 'LOCKED_FOR_REVIEW' },
    },
  }
  const { run } = await workspace(t, state)
  const args = ['posts', 'list']
  const denied = (await run(args, 1)).error
  assert.equal(denied.code, 'forbidden')
  assert.equal(denied.reason, 'LOCKED_FOR_REVIEW')
  assert.equal(denied.hint, undefined)
  state.status = 500
  assert.equal((await run(args, 1)).error.reason, undefined)
})

test('an older status refusal still shows the count without guessing about grants', async (t) => {
  const error = {
    code: 'FORBIDDEN',
    message: 'Cannot delete status. 3 post(s) are using this status. Reassign them first.',
  }
  const { run } = await workspace(t, { status: 403, error })
  const { stderr } = await run(['statuses', 'delete', status, '--yes', '--human'], 1)
  assert.match(stderr, /3 post\(s\)/)
  assert.doesNotMatch(stderr, /scope|auth status|role/i)
})

test('explicit requirements also guide non-403 refusals and beat a generic code', async (t) => {
  const error = { code: 'BAD_REQUEST', details: { requiredPermission: 'status.manage' } }
  const { run } = await workspace(t, { status: 400, error })
  const { error: refusal } = await run(['posts', 'list'], 1)
  assert.match(refusal.hint, /access check status.manage/)
  assert.equal(refusal.requiredPermission, 'status.manage')
})

test('a known refusal explains the action even when the server omits prose', async (t) => {
  const error = { code: 'FORBIDDEN', details: { reason: 'CANNOT_DELETE_IN_USE' } }
  const { run } = await workspace(t, { status: 403, error })
  const args = ['statuses', 'delete', status, '--yes']
  const denied = (await run(args, 1)).error
  assert.match(denied.message, /in use/)
  assert.match(denied.hint, /Reassign/)
  error.details.reason = 'GRANT_CEILING'
  const grant = (await run(args, 1)).error
  assert.match(grant.hint, /access permissions/)
  assert.doesNotMatch(grant.hint, /billing/)
})

test('legacy access denials keep their guidance and a reason alone is visible to a human', async (t) => {
  const error = { code: 'FORBIDDEN', message: 'Access denied' }
  const { run } = await workspace(t, { status: 403, error })
  const args = ['posts', 'list', '--human']
  assert.match((await run(args, 1)).stderr, /auth status.*workspace administrator/)
  delete error.message
  error.details = { reason: 'REVIEW_PENDING' }
  const { stderr } = await run(args, 1)
  assert.match(stderr, /REVIEW_PENDING/)
  assert.doesNotMatch(stderr, /auth status|scope/)
})
