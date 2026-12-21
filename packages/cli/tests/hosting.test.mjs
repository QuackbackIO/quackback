import test from 'node:test'
import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { sandbox, mock } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const me = {
  workspaceId: 'workspace_' + suffix,
  workspaceName: 'Pilot \n Δ \u202eExample',
  keyKind: 'personal',
  principalId: 'principal_' + suffix,
  scopePrincipalId: 'principal_' + suffix,
  scopes: ['read:settings', 'write:settings', 'read:billing', 'write:billing'],
  capabilities: {
    billingManage: true,
    billingRead: true,
    importPosts: false,
    importDrafts: true,
    exportCreate: false,
  },
}
const deployment = {
  protocol: 1,
  hosting: 'cloud',
  browserLogin: true,
  billing: true,
  canUpgrade: true,
  canManageBilling: false,
  entitlements: {
    webhooks: false,
    workflows: false,
    auditLog: false,
    aiDrafts: false,
    apiAccess: true,
  },
}
const self = {
  ...deployment,
  hosting: 'self-hosted',
  billing: false,
  canUpgrade: false,
  canManageBilling: false,
  entitlements: {},
}
const spec = { openapi: '3.1.0', info: { version: '1' }, paths: {} }
function basic(t, state) {
  return mock(t, ({ url }, send) => {
    switch (url.pathname) {
      case '/api/v1/openapi/json':
        return send(spec)
      case '/api/cli':
        return send(state.info ?? {}, state.code ?? 200)
      case '/api/v1/me':
        return send({ data: { ...me, ...state.me, deployment: state.deployment } })
      case '/api/v1/me/permissions':
        return send({
          data: ['settings.manage', 'audit.view', 'billing.manage'].map((permission) => ({
            permission,
            scopeHeld: true,
            permissionHeld: true,
            allowed: true,
          })),
        })
      default:
        return send({ error: { code: 'UNEXPECTED' } }, 404)
    }
  })
}

test('public doctor reports the selected origin, compatibility and fallback without a credential', async (t) => {
  const { cli } = await sandbox(t)
  const state = { info: { protocol: 1, hosting: 'cloud', deviceLogin: true, operatorSetup: false } }
  const { origin, calls, env } = await basic(t, state)
  const check = () => cli(['doctor', '--url', origin, '--json', '--no-input'])
  const result = await check()
  assert.equal(result.data.origin, origin)
  assert.equal(result.data.browserLogin, true)
  assert.equal(result.data.deployment.operatorSetup, false)
  assert.equal(result.meta.verified, false)
  state.info = { ...state.info, hosting: 'self-hosted', operatorSetup: true, deviceLogin: false }
  const own = await check()
  assert.equal(own.data.deployment.hosting, 'self-hosted')
  assert.equal(own.data.browserLogin, false)
  const words = (await cli(['doctor', '--url', origin, '--human'])).stdout
  assert.match(words, /Self-hosted/)
  assert.match(words, /setup token/)
  state.info = { ...state.info, protocol: 4, deviceLogin: true }
  assert.equal((await check()).data.browserLogin, false)
  for (const status of [404, 406]) {
    state.code = status
    const absent = await check()
    assert.equal(absent.data.browserLogin, false)
    assert.equal(absent.data.deployment, null)
    assert.equal(absent.data.discoveryError, 'browser_login_unavailable')
  }
  assert.ok(
    calls.every(
      (c) =>
        c.method === 'GET' &&
        c.headers.authorization === undefined &&
        ['/api/cli', '/api/v1/openapi/json'].includes(c.url.pathname)
    )
  )
  const before = calls.length
  await cli(['doctor', '--url', origin], { code: 2, env })
  await cli(['doctor', '--url', origin, '--profile', 'old'], { code: 2 })
  assert.equal(calls.length, before)
})

test('doctor explains a non-JSON 406 without asking to run doctor again', async (t) => {
  const { cli } = await sandbox(t)
  const { calls, origin } = await mock(t, (_, send, response) => {
    response.writeHead(406, { 'Content-Type': 'text/html' })
    response.end('<p>Private proxy details</p>')
  })
  const { error } = await cli(['doctor', '--url', origin], { code: 1 })
  assert.equal(error.code, 'unsupported_response')
  assert.match(error.hint, /workspace URL/)
  assert.doesNotMatch(JSON.stringify(error), /Private proxy details|quackback doctor/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].headers.authorization, undefined)
})

test('doctor distinguishes authority, personal key policy and subscription from server support', async (t) => {
  const { cli } = await sandbox(t)
  const state = { deployment }
  const { env, calls } = await basic(t, state)
  const check = async () => (await cli(['doctor', '--json'], { env })).data
  const cloud = await check()
  assert.equal(cloud.identity.workspaceName, 'Pilot Δ Example')
  assert.deepEqual(cloud.identity.deployment, deployment)
  const feature = (d, f) => d.features.find((x) => x.feature === f)?.state
  for (const f of ['Cloud billing', 'Draft import', 'Upgrade', 'Browser login'])
    assert.equal(feature(cloud, f), 'available', f)
  for (const f of [
    'Manage subscription',
    'Audit log',
    'Macro library',
    'Feedback import',
    'Webhook creation',
    'Workflow creation',
    'Workspace export',
  ])
    assert.equal(feature(cloud, f), 'unavailable', f)
  state.me = { capabilities: { billingRead: true, billingManage: false }, scopes: ['read:billing'] }
  const readOnly = await check()
  assert.equal(feature(readOnly, 'Cloud billing'), 'available')
  assert.equal(feature(readOnly, 'Upgrade'), 'unavailable')
  delete state.me
  state.deployment = { ...self, browserLogin: false }
  const own = await check()
  assert.equal(own.identity.deployment.hosting, 'self-hosted')
  assert.equal(feature(own, 'Cloud billing'), 'unavailable')
  assert.equal(feature(own, 'Browser login'), 'unavailable')
  assert.equal(feature(own, 'Upgrade'), undefined)
  state.deployment = undefined
  const legacy = await check()
  assert.equal(feature(legacy, 'Cloud billing'), 'unknown')
  assert.equal(feature(legacy, 'Browser login'), 'unknown')
  assert.equal(legacy.status, 'verified')
  state.deployment = { ...deployment, protocol: 9 }
  assert.equal(feature(await check(), 'Browser login'), 'unknown')
  assert.ok(
    calls.every((c) =>
      c.url.pathname === '/api/v1/me'
        ? c.headers.authorization === 'Bearer ' + env.QUACKBACK_API_KEY
        : c.headers.authorization === undefined
    )
  )
})

test('invalid server claims fail before a command can act on them', async (t) => {
  const { cli } = await sandbox(t)
  const state = {}
  const { env, calls } = await basic(t, state)
  for (const bad of [
    { hosting: 'managed' },
    { protocol: 0 },
    { protocol: -1 },
    { protocol: 0.5 },
    { billing: 0 },
    { browserLogin: null },
    { entitlements: { webhooks: 'yes' } },
    { entitlements: [] },
  ]) {
    state.deployment = { ...deployment, ...bad }
    const result = await cli(['auth', 'status'], { env, code: 1 })
    assert.equal(result.error?.code, 'invalid_response')
    assert.equal(result.meta.verified, false)
  }
  assert.ok(calls.every((c) => c.url.pathname === '/api/v1/me'))
})

test('browser login and cloud selection require explicit interaction and never consume scripted keys', async (t) => {
  const { cli, cwd } = await sandbox(t)
  const { origin, env, calls } = await basic(t, { deployment })
  const url = ['--url', origin]
  for (const args of [
    [],
    ['--cloud'],
    ['--cloud', '--new-workspace'],
    ['--cloud', ...url],
    ['--manual', ...url],
    ['--new-workspace'],
    ['--browser', '--with-token', ...url],
    ['--manual', '--with-token', ...url],
  ]) {
    const r = await cli(['auth', 'login', ...args, '--no-input', '--json'], {
      input: 'unused',
      code: 2,
    })
    assert.ok(!JSON.stringify(r).includes('unused'))
  }
  for (const args of [['--json'], ['--no-input'], ['--manual', '--no-input']]) {
    const r = await cli(['auth', 'login', ...url, '--browser', ...args], {
      input: 'unused',
      code: 3,
    })
    assert.equal(r.error.code, 'interaction_required')
  }
  await cli(['auth', 'login', ...url, '--browser'], { env, code: 2 })
  await assert.rejects(access(join(cwd, 'config', 'quackback', 'profiles.json')), {
    code: 'ENOENT',
  })
  assert.equal(calls.length, 0)
})

test('local import inspection works without a profile and suggests destinations without opening one', async (t) => {
  const { cli, file } = await sandbox(t)
  const { env, calls } = await basic(t, {})
  const source = await file(
    'posts.csv',
    'source_id,title,content,author_name\nidea-1,First item,Body text,Avery\n'
  )
  const args = ['import', 'inspect', source, '--json', '--no-input']
  const offline = await cli(args)
  assert.ok(!Object.hasOwn(offline.meta, 'destinations'))
  const offered = await cli([...args, '--destinations'], { env: { ...env, CI: '1' } })
  assert.deepEqual(offered.data, offline.data)
  assert.equal(offered.meta.uploaded, false)
  assert.deepEqual(
    offered.meta.destinations.map((x) => x.command),
    [
      'quackback auth login --cloud --new-workspace',
      'quackback auth login --cloud',
      'quackback auth login --url https://feedback.example.org --browser',
    ]
  )
  assert.ok(!JSON.stringify(offered.meta.destinations).includes(source))
  assert.equal(calls.length, 0)
})
