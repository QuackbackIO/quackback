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

test('post updates need post.view_private in addition to field permissions', async (t) => {
  const { cli } = await sandbox(t)
  let canRead = false
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: { ...me, scopes: ['write:feedback'] } })
    if (url.pathname === '/api/v1/me/permissions')
      return send({
        data: [
          { permission: 'post.edit', permissionHeld: true, scopeHeld: true, allowed: true },
          {
            permission: 'post.view_private',
            permissionHeld: canRead,
            scopeHeld: true,
            allowed: canRead,
          },
        ],
      })
    send({ error: { code: 'UNEXPECTED' } }, 404)
  })
  const args = ['access', 'explain', 'posts', 'update']
  const missing = await cli(args, { env, code: 3 })
  assert.equal(missing.data.status, 'denied')
  assert.deepEqual(missing.data.permissions, [{ requirement: 'post.view_private', held: false }])
  canRead = true
  const available = await cli(args, { env })
  assert.equal(available.data.status, 'conditional')
  assert.match(available.data.permission, /post\.edit/)
  assert.deepEqual(available.data.permissions, [{ requirement: 'post.view_private', held: true }])
  assert.ok(calls.every((c) => c.method === 'GET'))
})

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
  const conflict = await cli(['doctor', '--url', origin], { code: 2, env })
  assert.match(
    conflict.error.message,
    /Omit --url.*QUACKBACK_URL and QUACKBACK_API_KEY.*public check/
  )
  await cli(['doctor', '--url', origin, '--profile', 'old'], { code: 2 })
  assert.equal(calls.length, before)
})

test('older servers can return 406 for missing permission and API routes', async (t) => {
  const { cli } = await sandbox(t)
  const { calls, env } = await mock(t, (_, send) =>
    send(
      {
        error: { code: 'NOT_ACCEPTABLE', requestId: 'req-406', message: 'Internal proxy message' },
      },
      406
    )
  )
  const commands = [
    ['access', 'permissions'],
    ['access', 'check', 'billing.manage'],
    ['api', 'get', '/me/permissions'],
    ['api', 'get', '/me'],
    ['api', 'get', '/imports/runs'],
    ['boards', 'list'],
  ]
  for (const args of commands) {
    const { error } = await cli(args, { env, code: 1 })
    assert.equal(error.code, 'unsupported_response')
    assert.match(error.message, /HTTP 406/)
    assert.match(error.hint, /quackback doctor/)
    assert.equal(error.serverCode, 'NOT_ACCEPTABLE')
    assert.equal(error.requestId, 'req-406')
    assert.equal(error.retryable, false)
    assert.equal(error.serverMessage, 'Internal proxy message')
    assert.equal(error.untrusted, true)
    assert.doesNotMatch(error.message + error.hint, /Internal proxy message/)
    if (calls.at(-2).url.pathname === '/api/v1/me/permissions') {
      assert.match(error.hint, /GET \/me\/permissions/)
    }
  }
  const { stdout, stderr } = await cli(['access', 'permissions', '--human'], { env, code: 1 })
  assert.equal(stdout, '')
  assert.match(stderr, /HTTP 406/)
  assert.match(stderr, /GET \/me\/permissions/)
  assert.match(stderr, /quackback doctor/)
  assert.match(stderr, /Server \(untrusted\) +Internal proxy message/)
  assert.equal(calls.length, (commands.length + 1) * 2)
  for (const probe of calls.filter((_, i) => i % 2 === 1)) {
    assert.equal(probe.url.pathname, '/api/v1/openapi/json')
    assert.equal(probe.headers.authorization, undefined)
  }
})

test('compatibility hints keep missing resources and denied access distinct', async (t) => {
  const { cli } = await sandbox(t)
  let status = 404
  const { env, calls } = await mock(t, (_, send) => send({}, status))
  const run = async (...args) => (await cli(args, { env, code: 1 })).error
  const absent = await run('access', 'permissions')
  assert.equal(absent.code, 'not_found')
  assert.match(absent.hint, /GET \/me\/permissions/)
  const board = await run('boards', 'list')
  assert.equal(board.code, 'not_found')
  assert.match(board.hint, /workspace URL.*quackback doctor/)
  assert.doesNotMatch(board.hint, /GET \/me\/permissions|boards list/)
  status = 403
  const denied = await run('access', 'permissions')
  assert.equal(denied.code, 'forbidden')
  assert.match(denied.hint, /auth status.*workspace administrator/)
  assert.doesNotMatch(denied.hint, /doctor|GET \/me\/permissions/)
  status = 406
  const auth = await cli(['auth', 'status'], { env, code: 1 })
  assert.equal(auth.error.code, 'unsupported_response')
  assert.equal(auth.meta.verified, false)
  assert.equal(auth.data.identity, null)
  assert.equal((await run('access', 'explain', 'billing', 'upgrade')).code, 'identity_unavailable')
  assert.equal(calls.filter((call) => call.headers.authorization).length, 5)
  assert.equal(calls.filter((call) => !call.headers.authorization).length, 4)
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

const upgrade = ['upgrade', 'pro', '--period', 'monthly']
for (const [name, flags, action, feature] of [
  ['missing deployment', null, upgrade, 'Cloud billing'],
  ['unknown hosting', { hosting: 'managed' }, upgrade, 'Cloud billing'],
  ['missing hosting', { hosting: undefined }, upgrade, 'Cloud billing'],
  ['missing billing', { billing: undefined }, upgrade, 'Cloud billing'],
  ['unknown billing', { billing: 0 }, upgrade, 'Cloud billing'],
  ['trial', { canUpgrade: undefined }, ['trial', 'pro'], 'Upgrade'],
  ['portal', { canManageBilling: undefined }, ['portal', '--flow', 'card'], 'Manage subscription'],
  ['missing upgrade flag', { canUpgrade: undefined }, upgrade, 'Upgrade'],
  [
    'missing management flag',
    { canUpgrade: false, canManageBilling: undefined },
    upgrade,
    'Upgrade',
  ],
]) {
  test('unreported billing support stays unknown for ' + name, async (t) => {
    const { cli } = await sandbox(t)
    const { env, calls } = await basic(t, { deployment: flags && { ...deployment, ...flags } })
    const { error } = await cli(['billing', ...action, '--dry-run'], { env, code: 1 })
    assert.equal(error.code, 'billing_unavailable')
    assert.match(error.message, /did not report.*newer CLI/)
    const { data } = await cli(['access', 'explain', 'billing', action[0]], { env, code: 3 })
    assert.equal(data.restriction, error.message)
    const doctor = await cli(['doctor'], { env })
    const row = doctor.data.features.find((item) => item.feature === feature)
    assert.equal(row.state, 'unknown')
    assert.match(row.reason, /did not report.*newer CLI/)
    assert.ok(calls.every((call) => call.method === 'GET'))
  })
}

test('doctor distinguishes disabled subscription changes from key and plan restrictions', async (t) => {
  const { cli } = await sandbox(t)
  const state = { deployment: { ...deployment, canManageBilling: true } }
  const { env } = await basic(t, state)
  for (const flag of [false, true, undefined]) {
    state.deployment.subscriptionChanges = flag
    const { data } = await cli(['doctor', '--json'], { env })
    const billing = data.features.find((item) => item.feature === 'Cloud billing')
    assert.equal(billing.state, 'available')
    assert.equal(billing.reason.includes('Changes require a billing review'), flag !== false)
    for (const name of ['Upgrade', 'Manage subscription']) {
      const row = data.features.find((item) => item.feature === name)
      assert.equal(row.state, flag === false ? 'unavailable' : 'available')
      assert.equal(row.reason.includes('Plan & billing'), flag === false)
    }
    assert.equal(data.identity.deployment.subscriptionChanges, flag)
  }
})

test('invalid server claims fail before a command can act on them', async (t) => {
  const { cli } = await sandbox(t)
  const state = {}
  const { env, calls } = await basic(t, state)
  for (const bad of [
    { protocol: 0 },
    { protocol: -1 },
    { protocol: 0.5 },
    { subscriptionChanges: null },
    { subscriptionChanges: 'false' },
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

test('denied commands show full reasons without changing JSON, chosen columns or request count', async (t) => {
  const { cli } = await sandbox(t)
  const state = { deployment }
  const { env, calls } = await basic(t, state)
  const list = ['access', 'commands']
  const args = [...list, '--status', 'denied', '--search', 'webhooks create']
  const words = async (...extra) =>
    (await cli([...args, ...extra, '--human'], { env })).stdout.replace(/\s+/g, ' ')
  const rows = (await cli(args, { env })).data
  const row = rows.find((r) => r.command === 'webhooks create')
  assert.equal(row.status, 'denied')
  assert.match(row.restriction, /outside .*plan/)
  assert.ok(row.missing.length)
  const output = await words()
  assert.ok(output.includes(row.command))
  assert.ok(output.includes(row.restriction))
  assert.ok(output.includes('Missing ' + row.missing.join(', ')))
  assert.match(output, /quackback access explain/)
  assert.doesNotMatch(output, /…/)
  assert.equal(calls.length, 4)
  const columns = "Object.defineProperty(process.stdout,'columns',{value:24})"
  const narrow = await cli([...args, '--human'], {
    env: { ...env, NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(columns) },
  })
  assert.ok(narrow.stdout.replace(/\s+/g, ' ').includes(row.restriction))
  assert.match(narrow.stdout, /Missing\n/)
  assert.ok(narrow.stdout.includes('quackback access explain "$GROUP" "$ACTION" for details.'))
  const custom = await words('--fields', 'command,status')
  assert.match(custom, /webhooks create denied/)
  assert.doesNotMatch(custom, /Missing|outside/)
  const all = (await cli(list, { env })).data
  assert.ok(all.length > 100)
  assert.ok(all.every((row) => row.command.split(' ').length === 2))
  assert.deepEqual(
    all.find((entry) => entry.command === row.command),
    row
  )
  const denied = await cli([...list, '--status', 'denied', '--human'], { env })
  const count = all.filter((entry) => entry.status === 'denied').length
  assert.ok(denied.stdout.startsWith(count + ' denied commands. Use --search'))
  state.deployment = { ...deployment, entitlements: { webhooks: true } }
  const roleOnly = await words()
  assert.ok(roleOnly.includes('Missing ' + row.missing.join(', ')))
  assert.doesNotMatch(roleOnly, /outside|different key/)
  state.deployment = self
  const own = await cli([...list, '--status', 'denied', '--search', 'billing upgrade', '--human'], {
    env,
  })
  assert.match(own.stdout, /Cloud billing is unavailable on this workspace\./)
  assert.doesNotMatch(own.stdout, /Missing/)
  const noMatches = await cli(
    [...list, '--status', 'denied', '--search', 'does-not-exist', '--human'],
    { env }
  )
  assert.match(noMatches.stdout, /No results\./)
  assert.ok(
    calls.every(
      (c) => c.method === 'GET' && ['/api/v1/me', '/api/v1/me/permissions'].includes(c.url.pathname)
    )
  )
})

test('access checks apply plan restrictions only where the workspace actually requires them', async (t) => {
  const { cli } = await sandbox(t)
  const state = { deployment }
  const { env, calls } = await basic(t, state)
  for (const cmd of [
    'webhooks create',
    'workflows create',
    'audit list',
    'macros list',
    'macros create',
  ]) {
    const args = ['access', 'explain', ...cmd.split(' ')]
    const r = await cli(args, { env, code: 3 })
    assert.equal(r.data.status, 'denied')
    assert.match(r.data.restriction, /outside .*plan/)
    const words = await cli([...args, '--human'], { env, code: 3 })
    assert.match(words.stdout + words.stderr, /outside .*plan/)
  }
  const macros = () => cli(['access', 'commands', '--search', 'macros'], { env })
  const before = await macros()
  for (const action of ['get', 'update', 'delete', 'preview', 'apply']) {
    const row = before.data.find((entry) => entry.command === 'macros ' + action)
    assert.equal(row.restriction, null, action)
  }
  // Older servers omit aiDrafts. Do not invent a plan restriction.
  state.deployment = { ...deployment, entitlements: { webhooks: false } }
  assert.ok((await macros()).data.every((row) => row.restriction === null))
  state.deployment = deployment
  const list = await cli(['access', 'commands', '--search', 'webhooks'], { env })
  const row = (c) => list.data.find((x) => x.command === c)
  assert.match(row('webhooks create').restriction, /outside .*plan/)
  assert.equal(row('webhooks list').restriction, null)
  assert.ok(list.data.every((r) => r.missing.every((m) => !m.includes('outside'))))
  const filtered = await cli(
    ['access', 'commands', '--search', 'webhooks', '--fields', 'command,restriction'],
    { env }
  )
  assert.deepEqual(
    filtered.data,
    list.data.map(({ command, restriction }) => ({ command, restriction }))
  )
  state.deployment = self
  const blocked = await cli(['access', 'explain', 'billing', 'status'], { env, code: 3 })
  assert.match(blocked.data.note, /Cloud billing is unavailable/)
  const bill = await cli(
    ['billing', 'upgrade', 'pro', '--period', 'monthly', '--out', 'review.json'],
    { env, code: 1 }
  )
  assert.equal(bill.error.code, 'billing_unavailable')
  assert.ok(
    calls.every(
      (c) => c.method === 'GET' && ['/api/v1/me', '/api/v1/me/permissions'].includes(c.url.pathname)
    )
  )
})

test('subscription checks distinguish operator grants, available plan changes and saved reviews', async (t) => {
  const { cli } = await sandbox(t)
  const state = { deployment: { ...deployment, canUpgrade: false } }
  const { env, calls } = await basic(t, state)
  const current = async () =>
    (
      await cli(
        ['access', 'commands', '--search', 'billing', '--fields', 'command,status,restriction'],
        { env }
      )
    ).data
  await cli(['access', 'commands', '--fields', 'status,status'], { env, code: 2 })
  await cli(['access', 'commands', '--fields', 'wrong'], { env, code: 2 })
  assert.equal(calls.length, 0)
  const entry = (rows, verb) => rows.find((row) => row.command === 'billing ' + verb)
  for (const subscriptionChanges of [undefined, true, false]) {
    state.deployment.subscriptionChanges = subscriptionChanges
    const denied = await current()
    for (const verb of [
      'portal',
      'trial',
      'upgrade',
      'branding',
      'branding-remove',
      'switch',
      'downgrade',
      'cancel',
      'resume',
    ]) {
      assert.equal(entry(denied, verb).status, 'denied', verb)
      const reason =
        {
          portal: 'This subscription does not offer the billing portal.',
          trial: 'This subscription does not offer new trials.',
        }[verb] ?? 'This subscription does not accept new changes.'
      assert.equal(
        entry(denied, verb).restriction,
        subscriptionChanges === false
          ? 'This workspace does not accept subscription changes through the API. Open Plan & billing in your workspace settings.'
          : reason,
        verb
      )
    }
    for (const verb of ['apply', 'review', 'plans', 'usage', 'status', 'invoices']) {
      assert.equal(entry(denied, verb).restriction, null, verb)
    }
  }
  state.deployment.canManageBilling = true
  const attempt = await cli(['billing', 'upgrade', 'pro', '--period', 'monthly', '--dry-run'], {
    env,
    code: 1,
  })
  assert.equal(attempt.error.code, 'billing_unavailable')
  assert.match(attempt.error.message, /Open Plan & billing in your workspace settings/)
  state.me = { capabilities: { billingManage: false, billingRead: true }, scopes: ['read:billing'] }
  assert.equal(entry(await current(), 'upgrade').restriction, attempt.error.message)
  delete state.me
  state.deployment.subscriptionChanges = true
  const paid = await current()
  assert.equal(entry(paid, 'portal').status, 'eligible')
  assert.equal(entry(paid, 'upgrade').status, 'eligible')
  assert.equal(entry(paid, 'trial').status, 'denied')
  const info = await cli(
    ['access', 'commands', '--search', 'billing', '--fields', 'command,restriction', '--human'],
    { env }
  )
  assert.match(info.stdout, /does not offer new trials/)
  state.deployment = self
  state.me = { capabilities: { billingManage: false, billingRead: true }, scopes: ['read:billing'] }
  const readOnly = await cli(['billing', 'upgrade', 'pro', '--period', 'monthly', '--dry-run'], {
    env,
    code: 1,
  })
  assert.equal(readOnly.error.code, 'billing_unavailable')
  assert.match(readOnly.error.message, /Cloud billing is unavailable/)
  assert.doesNotMatch(JSON.stringify(readOnly), /billing\.manage|personal key/)
  assert.ok(
    calls.every(
      (c) => c.method === 'GET' && ['/api/v1/me', '/api/v1/me/permissions'].includes(c.url.pathname)
    )
  )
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
      'quackback auth login --cloud --new-workspace --profile import',
      'quackback auth login --cloud --profile import',
      'quackback auth login --url https://feedback.example.org --browser --profile import',
    ]
  )
  assert.ok(!JSON.stringify(offered.meta.destinations).includes(source))
  assert.equal(calls.length, 0)
})
