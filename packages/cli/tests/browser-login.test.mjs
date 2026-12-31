import test from 'node:test'
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sandbox, mock } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const workspaceId = 'workspace_' + suffix
const key = 'qb_SYNTHETIC_LOGIN'
const approval = { status: 'approved', workspaceId, key }
const deployment = (hosting) => ({
  protocol: 1,
  hosting,
  browserLogin: true,
  billing: false,
  canUpgrade: false,
  canManageBilling: false,
  entitlements: {},
})
const deviceCode = 'D'.repeat(43)
const start = { protocol: 1, deviceCode, userCode: 'ABCDE-FGHJK', interval: 1, expiresIn: 120 }
const terminal = new URL('./login-terminal.mjs', import.meta.url).href

async function device(
  t,
  {
    hosting = 'self-hosted',
    challenge = start,
    identity = {},
    exchange,
    strict = false,
    redirect = false,
  } = {}
) {
  const { cli, cwd } = await sandbox(t)
  const { calls, origin } = await mock(t, ({ url, method, body }, send, response) => {
    if (url.pathname === '/api/cli') {
      if (redirect) return send({}, 302, { location: '/other' })
      if (method === 'GET')
        return send({ protocol: 1, hosting, deviceLogin: true, operatorSetup: false })
      if (body?.action === 'begin') {
        if (strict && Object.keys(body).some((k) => k !== 'action')) return send({}, 400)
        return send(challenge)
      }
      if (body?.action === 'exchange') {
        const step = (Array.isArray(exchange) ? exchange : [exchange])[calls.length - 3]
        if (step === 'disconnect') return response.destroy()
        if (typeof step === 'number') return send({ key }, step)
        if (step === 'pending') return send({ status: 'pending' }, 202)
        if (exchange?.body) return send(exchange.body, exchange.status ?? 200)
        return send(approval)
      }
    }
    if (url.pathname === '/api/v1/me/key' && method === 'DELETE')
      return send({ data: { revoked: true } })
    if (url.pathname === '/api/v1/me')
      return send({
        data: {
          workspaceId,
          workspaceName: 'Example',
          keyKind: 'personal',
          principalId: 'principal_' + suffix,
          scopePrincipalId: 'principal_' + suffix,
          scopes: ['read:feedback'],
          capabilities: {},
          deployment: deployment(hosting),
          ...identity,
        },
      })
    send({ error: { code: 'UNEXPECTED' } }, 404)
  })
  const list = async () => (await cli(['auth', 'list', '--json'])).data
  async function login({
    args = ['--url', origin],
    answers = ['yes'],
    code = 0,
    interrupt = false,
  } = {}) {
    const before = code !== 0 && args.includes('--replace') ? await list() : []
    const result = await cli(['auth', 'login', '--browser', '--manual', '--human', ...args], {
      code,
      env: {
        NODE_OPTIONS: '--import=' + terminal,
        LOGIN_TEST_ORIGIN: origin,
        ...(interrupt && { LOGIN_TEST_INTERRUPT: 'yes' }),
        LOGIN_TEST_ANSWERS: JSON.stringify(answers),
        ...(args.includes('--replace') && code === 0 ? { LOGIN_TEST_REPLACE: 'yes' } : {}),
      },
    })
    assert.ok(!JSON.stringify(result).includes(deviceCode))
    assert.ok(!JSON.stringify(result).includes(key))
    if (code !== 0) {
      assert.doesNotMatch(result.stderr, /Test keyring saved/)
      assert.deepEqual(await list(), before)
    }
    return result
  }
  return { login, list, origin, calls, cwd, cli }
}

if (process.platform !== 'linux') {
  test('unsupported keychain stops approval before discovery', async (t) => {
    const { login, calls } = await device(t)
    assert.match((await login({ code: 3 })).stderr, /keychain_unavailable/)
    assert.deepEqual(calls, [])
  })
} else {
  for (const hosting of ['self-hosted', 'cloud']) {
    test('browser replacement keeps the saved ' + hosting + ' workspace', async (t) => {
      const exchange = { body: { ...approval } }
      const identity = {}
      const { login, origin, list, cwd } = await device(t, { hosting, identity, exchange })
      const args = ['--url', origin, '--profile', 'team']
      await login({ args })
      const replace = { args: [...args, '--replace'] }
      const { stdout, stderr } = await login(replace)
      assert.match(stderr, /Replace the key for profile team/)
      assert.match(stderr, /Test keyring saved one item\nTest keyring cleared one item/)
      assert.match(stdout, /Replaced the key for profile team/)
      assert.equal((await list())[0].workspaceId, workspaceId)
      const file = join(cwd, 'config/quackback/profiles.json')
      const saved = await readFile(file, 'utf8')
      const cancel = await login({ ...replace, code: 3, answers: ['no'] })
      assert.match(cancel.stderr, /cancelled/i)
      assert.equal(await readFile(file, 'utf8'), saved)
      identity.workspaceId = 'workspace_' + '0'.repeat(26)
      exchange.body.workspaceId = identity.workspaceId
      const moved = await login({ ...replace, code: 1 })
      assert.match(moved.stderr, /wrong_workspace/)
      assert.match(moved.stderr, /Revoke it/)
      assert.equal(await readFile(file, 'utf8'), saved)
    })

    test(
      'browser login saves verified ' + hosting + ' access after pending approval',
      async (t) => {
        const { login, calls, list, cwd, origin } = await device(t, {
          hosting,
          exchange: 'pending',
        })
        const cloud = hosting === 'cloud'
        const { stdout, stderr } = await login(
          cloud ? { args: [], answers: ['1', '3', origin + '/admin', 'yes'] } : undefined
        )
        assert.match(stderr, /ABCDE-FGHJK/)
        assert.ok(stderr.includes('Device  sample-device'))
        assert.ok(stderr.includes(origin + '/settings/api-keys?cli=1'))
        assert.equal(stderr.match(/Test keyring saved/g)?.length, 1)
        if (cloud) assert.doesNotMatch(stderr, /Cloud \(default\)/)
        else assert.doesNotMatch(stderr, /app\.quackback\.io/)
        assert.match(stdout, /read:feedback/)
        assert.deepEqual(
          calls.map((c) => [c.method, c.url.pathname, c.body]),
          [
            ['GET', '/api/cli', null],
            ['POST', '/api/cli', { action: 'begin', device: 'sample-device' }],
            ['POST', '/api/cli', { action: 'exchange', deviceCode }],
            ['POST', '/api/cli', { action: 'exchange', deviceCode }],
            ['GET', '/api/v1/me', null],
          ]
        )
        assert.deepEqual(
          calls.map((c) => c.headers.authorization),
          [undefined, undefined, undefined, undefined, 'Bearer ' + key]
        )
        const profiles = await list()
        assert.equal(profiles.length, 1)
        assert.equal(profiles[0].origin, origin)
        assert.equal(profiles[0].workspaceId, workspaceId)
        assert.equal(profiles[0].hosting, hosting)
        const config = await readFile(join(cwd, 'config', 'quackback', 'profiles.json'), 'utf8')
        assert.ok(!config.includes(key) && !config.includes(deviceCode))
        assert.equal(JSON.parse(config).version, 2)
        assert.equal(JSON.parse(config).profiles[0].issued, 'browser')
      }
    )
  }

  for (const exchange of [502, 429, 503, 504, 'disconnect']) {
    test('browser approval backs off and recovers from ' + exchange, async (t) => {
      const { login, origin, calls } = await device(t, { exchange })
      const started = performance.now()
      const name = exchange === 502 ? 'sample-device' : exchange === 429 ? 'Lab machine' : ''
      const { stderr } = await login(
        exchange === 502 ? {} : { args: ['--url', origin, '--device', name] }
      )
      assert.ok(performance.now() - started >= 2900)
      assert.deepEqual(
        calls[1].body,
        name ? { action: 'begin', device: name } : { action: 'begin' }
      )
      if (name) assert.ok(stderr.includes('Device  ' + name))
      else assert.doesNotMatch(stderr, /Device  /)
      assert.deepEqual(
        calls.slice(2, 4).map((c) => c.body),
        Array(2).fill({ action: 'exchange', deviceCode })
      )
      assert.equal(calls.at(-1).headers.authorization, 'Bearer ' + key)
    })
  }
  for (const [exchange, expected] of [
    [[502], 'login_outcome_unknown'],
    [['disconnect', 410], 'login_outcome_unknown'],
    [[504, 503, 403], 'login_outcome_unknown'],
    [[429], 'login_expired'],
    [[503, 400], 'login_outcome_unknown'],
    [[502, 'pending', 410], 'login_outcome_unknown'],
  ]) {
    test('browser approval reports ' + expected + ' after ' + exchange.join(', '), async (t) => {
      const { login, calls } = await device(t, {
        exchange,
        challenge: exchange.length === 1 ? { ...start, expiresIn: 2 } : start,
      })
      const uncertain = expected === 'login_outcome_unknown'
      const { stderr } = await login({ code: uncertain ? 12 : 3 })
      assert.ok(stderr.includes(expected), stderr)
      if (uncertain) assert.match(stderr, /key may have been created.*personal API keys/is)
      else assert.doesNotMatch(stderr, /login_outcome_unknown/)
      assert.equal(calls.length, 2 + exchange.length)
    })
  }
  test('an older strict server accepts one retry without the device name', async (t) => {
    const { login, calls } = await device(t, { strict: true })
    await login()
    assert.deepEqual(
      calls.filter((c) => c.body?.action === 'begin').map((c) => c.body),
      [{ action: 'begin', device: 'sample-device' }, { action: 'begin' }]
    )
  })
  test('Ctrl+C during backoff after a lost exchange reports an unknown outcome', async (t) => {
    const { login, calls } = await device(t, { exchange: 502 })
    const { stderr } = await login({ code: 12, interrupt: true })
    assert.match(stderr, /login_outcome_unknown.*key may have been created/is)
    assert.equal(calls.length, 3)
  })
  test('browser approval ends on a permanent rejection', async (t) => {
    const { login, calls } = await device(t, { exchange: 400 })
    assert.match((await login({ code: 3 })).stderr, /login_unavailable/)
    assert.equal(calls.length, 3)
  })
  test('browser login can save to the explicit file store', async (t) => {
    const { login, origin, list } = await device(t)
    const { stderr } = await login({ args: ['--url', origin, '--store', 'file'] })
    assert.doesNotMatch(stderr, /Test keyring/)
    assert.equal((await list())[0].store, 'file')
  })

  test('logout --all revokes only current browser keys after replacements', async (t) => {
    const { cli, login, origin, calls, cwd, list } = await device(t)
    const args = ['--url', origin, '--store', 'file']
    const supplied = (name, ...flags) =>
      cli(['auth', 'login', ...args, '--profile', name, '--with-token', ...flags], {
        input: 'qb_SYNTHETIC_SUPPLIED',
      })
    await login({ args: [...args, '--profile', 'one'] })
    await supplied('one', '--replace')
    await supplied('two')
    await login({ args: [...args, '--profile', 'two', '--replace'] })
    const config = JSON.parse(await readFile(join(cwd, 'config/quackback/profiles.json'), 'utf8'))
    assert.notEqual(config.profiles[0].issued, 'browser')
    assert.equal(config.profiles[1].issued, 'browser')
    const before = calls.length
    const { data } = await cli(['auth', 'logout', '--all'])
    assert.deepEqual(
      data.map((p) => [p.profile, p.revoked]),
      [
        ['one', false],
        ['two', true],
      ]
    )
    assert.match(data[0].message, /still works.*--revoke/i)
    assert.deepEqual(
      calls.slice(before).map((c) => [c.method, c.headers.authorization]),
      [
        ['GET', 'Bearer ' + key],
        ['DELETE', 'Bearer ' + key],
      ]
    )
    assert.deepEqual(await list(), [])
  })

  test('logout --local-only leaves a browser key on the server', async (t) => {
    const { cli, login, origin, calls, list } = await device(t)
    await login({ args: ['--url', origin, '--store', 'file'] })
    const before = calls.length
    const { data } = await cli(['auth', 'logout', '--local-only'])
    assert.equal(data.revoked, false)
    assert.equal(calls.length, before)
    assert.deepEqual(await list(), [])
  })

  test('an empty hosting choice asks again before any login request', async (t) => {
    const { login, calls } = await device(t)
    const { stderr } = await login({ args: [], answers: ['', 'q'], code: 3 })
    assert.equal(stderr.match(/Choose hosting/g)?.length, 2)
    assert.match(stderr, /Choose a listed option/)
    assert.doesNotMatch(stderr, /Cloud workspace|Cloud \(default\)/)
    assert.deepEqual(calls, [])
  })

  test('declining a browser approval ends login at discovery', async (t) => {
    const { login, calls } = await device(t)
    assert.match((await login({ answers: [''], code: 3 })).stderr, /cancelled/)
    assert.equal(calls.length, 1)
  })
  test('interactive self-hosting rejects a Cloud server before beginning login', async (t) => {
    const { login, calls, origin } = await device(t, { hosting: 'cloud' })
    const { stderr } = await login({ args: [], answers: ['2', origin], code: 3 })
    assert.match(stderr, /hosting_mismatch/)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'GET')
  })
  test('discovery refuses redirects', async (t) => {
    const { login, calls } = await device(t, { redirect: true })
    assert.match((await login({ code: 1 })).stderr, /redirect_refused/)
    assert.equal(calls.length, 1)
  })
  for (const [name, value] of Object.entries({
    userCode: 'bad',
    deviceCode: 'short',
    interval: 0,
    expiresIn: 601,
  })) {
    test('invalid ' + name + ' stops device login before polling', async (t) => {
      const { login, calls } = await device(t, { challenge: { ...start, [name]: value } })
      assert.match((await login({ code: 3 })).stderr, /browser_login_unavailable/)
      assert.equal(calls.length, 2)
    })
  }
  test('an expired approval never produces a saved profile', async (t) => {
    const { login, calls } = await device(t, { exchange: 410 })
    assert.match((await login({ code: 3 })).stderr, /login_expired/)
    assert.equal(calls.length, 3)
  })
  for (const [reason, exchange] of Object.entries({
    'a denied exchange with a key': { body: { ...approval, status: 'denied' } },
    'approval with a pending HTTP status': { body: approval, status: 202 },
    'approval without a key': { body: { ...approval, key: undefined } },
    'approval without a workspace': { body: { ...approval, workspaceId: undefined } },
    'approval with a principal ID': { body: { ...approval, workspaceId: 'principal_' + suffix } },
  })) {
    test('browser login stops before verifying ' + reason, async (t) => {
      const { login, calls } = await device(t, { exchange })
      const { stderr } = await login({ code: 12 })
      assert.match(stderr, /login_outcome_unknown/)
      assert.match(stderr, /Revoke any unused CLI key/)
      assert.equal(calls.length, 3)
      assert.equal(calls.at(-1).body.action, 'exchange')
    })
  }
  for (const [reason, reported, error] of [
    ['a change in hosting', deployment('cloud'), /hosting_mismatch/],
    ['missing deployment details', undefined, /invalid_response/],
  ]) {
    test('browser login rejects ' + reason + ' after approval', async (t) => {
      const { login, calls } = await device(t, { identity: { deployment: reported } })
      const { stderr } = await login({ code: 1 })
      assert.match(stderr, error)
      assert.match(stderr, /Revoke it/)
      assert.equal(calls.at(-1).url.pathname, '/api/v1/me')
    })
  }
  for (const [reason, identity] of Object.entries({
    'workspace key': { keyKind: 'workspace', scopePrincipalId: null },
    'empty scopes': { scopes: [] },
    'another workspace': { workspaceId: 'workspace_' + '0'.repeat(26) },
  })) {
    test('browser login requires verified personal access and rejects ' + reason, async (t) => {
      const { login, calls } = await device(t, { identity })
      const { stderr } = await login({ code: 1 })
      assert.match(stderr, /Revoke it/)
      assert.equal(calls.at(-1).url.pathname, '/api/v1/me')
    })
  }
}
