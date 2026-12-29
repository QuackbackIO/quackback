import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { mock, sandbox } from './helpers.mjs'
import { id } from './operation-inputs.mjs'

const store = { NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href }
const input = 'qb_SYNTHETIC_LOGIN\n'
const terminal = { ...store, TEST_LOGIN_TERMINAL: 'yes' }

async function workspace(t, name, hosting) {
  const data = {
    workspaceName: name,
    workspaceId: id('workspace').slice(0, -1) + (hosting === 'cloud' ? '1' : '2'),
    principalId: id('principal'),
    scopePrincipalId: null,
    keyKind: 'personal',
    scopes: ['read:feedback'],
    capabilities: {},
    deployment: {
      protocol: 1,
      hosting,
      browserLogin: true,
      billing: hosting === 'cloud',
      canUpgrade: false,
      canManageBilling: false,
      entitlements: {},
    },
  }
  const server = await mock(t, ({ method, url, headers }, send) => {
    if (url.pathname === '/api/cli') return send({}, 403)
    if (method === 'DELETE' && url.pathname === '/api/v1/posts/' + id('post'))
      return send(null, 204)
    assert.equal(url.pathname, '/api/v1/me')
    assert.equal(headers.authorization, 'Bearer qb_SYNTHETIC_LOGIN')
    send({ data })
  })
  return { ...server, data, login: ['auth', 'login', '--profile', name, '--url', server.origin] }
}

if (process.platform === 'linux') {
  test('unattended writes require a workspace before contacting either saved server', async (t) => {
    const { cli } = await sandbox(t)
    const work = await workspace(t, 'work', 'self-hosted')
    const stage = await workspace(t, 'stage', 'cloud')
    for (const w of [work, stage]) {
      await cli([...w.login, '--with-token'], { input, env: store })
      w.calls.length = 0
    }
    const args = ['posts', 'delete', id('post')]
    for (const command of [args, ['api', 'delete', '/posts/' + id('post')], ['exports', 'start']]) {
      const { error } = await cli([...command, '--yes'], { env: store, code: 3 })
      assert.equal(error.code, 'workspace_required')
      assert.match(error.message, /--profile work, or set QUACKBACK_PROFILE/)
    }
    assert.equal((await cli([...args, '--dry-run'], { env: store })).meta.sent, false)
    assert.deepEqual([work.calls.length, stage.calls.length], [0, 0])
    assert.equal((await cli(['auth', 'status'], { env: store })).data.origin, work.origin)
    await cli([...args, '--yes', '--profile', 'stage'], { env: store })
    await cli([...args, '--yes'], { env: { ...store, QUACKBACK_PROFILE: 'work' } })
    assert.deepEqual(
      work.calls.map((c) => c.method),
      ['GET', 'GET', 'DELETE']
    )
    assert.deepEqual(
      stage.calls.map((c) => c.method),
      ['GET', 'DELETE']
    )
  })

  test('approval names the same record and verified workspace as the default prompt', async (t) => {
    const { cli } = await sandbox(t)
    const work = await workspace(t, 'work', 'self-hosted')
    work.data.workspaceName = 'Green\x1b\n\u202eRoom'
    await cli([...work.login, '--with-token'], { input, env: store })
    const args = ['posts', 'delete', id('post')]
    const { error } = await cli([...args, '--json'], { env: store, code: 3 })
    assert.equal(error.code, 'confirmation_required')
    assert.equal(error.action, 'Delete a post')
    assert.equal(error.resource, '/posts/' + id('post'))
    assert.ok(error.workspace.includes('Green Room'))
    assert.equal(error.origin, work.origin)
    assert.deepEqual(error.approvalArgs, ['--profile', 'work', '--yes'])
    const human = await cli([...args, '--human', '--no-input'], { env: store, code: 3 })
    assert.match(human.stderr, /Not sent\. This would delete a post.*post_.*Green Room/)
    assert.ok(human.stderr.includes(work.origin))
    assert.match(human.stderr, /Ask the workspace owner.*add --profile work --yes/)
    assert.doesNotMatch(JSON.stringify(error) + human.stderr, /qb_SYNTHETIC|\x1b|\u202e|\\u001b/)
    const prompt = await cli([...args, '--human'], { env: terminal, input: 'no\n', code: 3 })
    assert.ok(prompt.stderr.includes(error.workspace))
    assert.ok(prompt.stderr.includes(error.resource))
    assert.match(prompt.stderr, /Continue.*cancelled/s)
    assert.ok(work.calls.every((call) => call.method === 'GET'))
  })

  test('new logins keep the saved default unless explicitly changed', async (t) => {
    const { cli } = await sandbox(t)
    const work = await workspace(t, 'work', 'self-hosted')
    const stage = await workspace(t, 'stage', 'cloud')
    const options = { input, env: store }
    await cli([...work.login, '--with-token'], options)
    const saved = await cli([...stage.login, '--with-token'], options)
    assert.equal(saved.meta.savedDefault, 'work')
    assert.match(saved.meta.hint, /quackback auth switch stage/)
    await cli(['auth', 'logout', '--profile', 'work'], { env: store })
    const again = await cli([...work.login, '--with-token'], options)
    assert.equal(again.meta.savedDefault, 'work')
  })

  test('a key-like default stays out of workspace and approval advice', async (t) => {
    const { cli } = await sandbox(t)
    const work = await workspace(t, 'qb_PRIVATE', 'self-hosted')
    work.data.workspaceName = 'Sample'
    await cli([...work.login, '--with-token'], { input, env: store })
    const args = ['posts', 'delete', id('post')]
    for (const flags of [[], ['--yes']]) {
      const { error } = await cli([...args, ...flags], { env: store, code: 3 })
      assert.match(error.message, /--profile "<name>"/)
      assert.doesNotMatch(JSON.stringify(error), /qb_PRIVATE|qb_SYNTHETIC/)
    }
  })

  test('explicit profile approval only needs the missing flag', async (t) => {
    const { cli } = await sandbox(t)
    const work = await workspace(t, 'work', 'self-hosted')
    await cli([...work.login, '--with-token'], { input, env: store })
    const args = ['posts', 'delete', id('post'), '--profile', 'work']
    const { error } = await cli(args, { env: store, code: 3 })
    assert.deepEqual(error.approvalArgs, ['--yes'])
    assert.match(error.message, /add --yes/)
    assert.equal(work.calls.filter((c) => c.method === 'DELETE').length, 0)
  })

  test('a failed key or profile save keeps the old login and a cleanup error reports the new one', async (t) => {
    const { cli, cwd } = await sandbox(t)
    const work = await workspace(t, 'work', 'self-hosted')
    const env = store
    const read = () => readFile(join(cwd, 'config/quackback/profiles.json'), 'utf8')
    await cli([...work.login, '--with-token'], { input, env })
    const saved = await read()
    const args = [...work.login, '--with-token', '--replace']
    const err = await cli(args, { input, env: { ...env, TEST_PROFILE_FAILURE: 'store' }, code: 3 })
    assert.equal(err.error.code, 'keychain_unavailable')
    assert.equal(await read(), saved)
    for (const failure of ['TEST_PROFILE_WRITE_FAILURE', 'TEST_PROFILE_RENAME_FAILURE']) {
      const failed = await cli(args, { input, env: { ...env, [failure]: 'yes' }, code: 1 })
      assert.equal(failed.error.code, 'profile_save_failed')
      assert.match(failed.error.message, /free space and write access/)
      assert.equal(await read(), saved)
    }
    const result = await cli(args, { input, env: { ...env, TEST_PROFILE_FAILURE: 'clear' } })
    assert.equal(result.meta.replaced, true)
    assert.match(result.meta.warning, /new key is saved.*old local key/)
    const next = await read()
    assert.notEqual(JSON.parse(next).profiles[0].handle, JSON.parse(saved).profiles[0].handle)
    assert.doesNotMatch(next, /qb_SYNTHETIC/)
  })

  test('replacing a saved key keeps both the default and the shell selection', async (t) => {
    const { cli } = await sandbox(t)
    const work = await workspace(t, 'work', 'cloud')
    const stage = await workspace(t, 'stage', 'self-hosted')
    const options = { input, env: store }
    await cli([...work.login, '--with-token'], options)
    const saved = await cli([...stage.login, '--with-token', '--default'], options)
    assert.equal(saved.meta.savedDefault, 'stage')
    const args = [...work.login, '--replace', '--with-token']
    const replaced = await cli(args, { input, env: { ...store, QUACKBACK_PROFILE: 'work' } })
    assert.equal(replaced.data.profile, 'work')
    assert.equal(replaced.data.status, 'verified')
    assert.equal(replaced.meta.replaced, true)
    assert.equal(replaced.meta.savedDefault, 'stage')
    assert.equal(replaced.meta.effectiveProfile, 'work')
    const human = await cli([...args, '--human'], options)
    assert.match(human.stdout, /Replaced the key for profile work.*Cloud/)
    assert.match(human.stdout, /auth status --profile work/)
    assert.doesNotMatch(human.stdout, /Saved default profile|qb_SYNTHETIC/)
    assert.equal((await cli(['auth', 'status'], { env: store })).data.origin, stage.origin)
    const same = await cli([...stage.login, '--replace', '--with-token'], options)
    assert.equal(same.meta.savedDefault, 'stage')
    assert.equal(same.meta.effectiveProfile, 'stage')
    const list = await cli(['auth', 'list'])
    assert.deepEqual(
      list.data.map((p) => p.name),
      ['work', 'stage']
    )
  })

  test('replacement needs an explicit saved name, exact origin and verified workspace', async (t) => {
    const { cli } = await sandbox(t)
    const work = await workspace(t, 'work', 'self-hosted')
    const other = await workspace(t, 'other', 'cloud')
    await cli([...work.login, '--with-token'], { input, env: store })
    const options = { input, env: { ...store, QUACKBACK_PROFILE: 'work' } }
    const args = ['auth', 'login', '--replace', '--with-token']
    for (const extra of [['--url', work.origin], ['--profile', 'work'], ['--cloud']]) {
      const result = await cli([...args, ...extra], { ...options, code: 2 })
      assert.match(result.error.message, /--profile.*--url/)
    }
    const conflict = await cli([...work.login, '--with-token', '--replace', '--default'], {
      ...options,
      code: 2,
    })
    assert.match(conflict.error.message, /--default.*--replace/)
    const missing = await cli([...other.login, '--replace', '--with-token'], {
      ...options,
      code: 3,
    })
    assert.equal(missing.error.code, 'credentials_required')
    const wrong = await cli([...args, '--profile', 'work', '--url', other.origin], {
      ...options,
      code: 1,
    })
    assert.equal(wrong.error.code, 'wrong_workspace')
    assert.equal(other.calls.length, 0)
    assert.equal(work.calls.length, 1)
    const id = work.data.workspaceId
    work.data.workspaceId = other.data.workspaceId
    const moved = await cli([...work.login, '--replace', '--with-token'], { ...options, code: 1 })
    assert.equal(moved.error.code, 'wrong_workspace')
    work.data.workspaceId = id
    work.data.deployment.hosting = 'cloud'
    const changed = await cli([...work.login, '--replace', '--with-token'], { ...options, code: 1 })
    assert.equal(changed.error.code, 'hosting_mismatch')
    work.data.deployment.hosting = 'self-hosted'
    const status = await cli(['auth', 'status'], { env: store })
    assert.equal(status.data.identity.workspaceId, id)
    assert.equal(status.data.origin, work.origin)
  })

  test('replacement reports the saved labels when a legacy response omits them', async (t) => {
    const { cli } = await sandbox(t)
    const work = await workspace(t, 'work', 'self-hosted')
    const options = { input, env: store }
    await cli([...work.login, '--with-token'], options)
    delete work.data.deployment
    delete work.data.workspaceName
    const result = await cli([...work.login, '--replace', '--with-token'], options)
    const [profile] = (await cli(['auth', 'list'])).data
    assert.equal(result.data.hosting, 'self-hosted')
    assert.equal(result.data.hosting, profile.hosting)
    assert.equal(result.data.workspaceName, 'work')
    assert.equal(result.data.workspaceName, profile.workspaceName)
    assert.equal(result.meta.hostingSource, 'saved')
    const shown = await cli([...work.login, '--replace', '--with-token', '--human'], options)
    assert.match(shown.stdout, /Self-hosted/)
    assert.match(shown.stdout, /Showing the saved value/)
  })

  test('a saved default, shell override and one-command choice match actual requests', async (t) => {
    const { cli } = await sandbox(t)
    const prod = await workspace(t, 'production', 'cloud')
    const stage = await workspace(t, 'staging', 'self-hosted')
    const env = { ...store, QUACKBACK_PROFILE: 'production' }
    const first = await cli([...prod.login, '--with-token'], { input, env: store })
    assert.equal(first.meta.savedDefault, 'production')
    const login = await cli([...stage.login, '--with-token', '--human'], { input, env })
    assert.match(login.stdout, /Saved profile staging.*Self-hosted/)
    assert.match(login.stdout, /Saved default  production/)
    assert.match(login.stdout, /quackback auth switch staging/)
    assert.match(login.stdout, /QUACKBACK_PROFILE selects production/)
    await cli(['auth', 'switch', 'production'])
    const args = ['auth', 'switch', 'staging']
    const switched = await cli(args, { env })
    assert.equal(switched.meta.savedDefault, 'staging')
    assert.equal(switched.meta.effectiveProfile, 'production')
    assert.equal(switched.meta.selectionSource, 'QUACKBACK_PROFILE')
    assert.match(
      switched.meta.note,
      /QUACKBACK_PROFILE selects production.*unset QUACKBACK_PROFILE/
    )
    const human = await cli([...args, '--human'], { env })
    assert.ok(human.stdout.includes(switched.meta.note))
    assert.ok(human.stdout.includes(stage.origin))
    const list = await cli(['auth', 'list'], { env })
    assert.deepEqual(list.meta, switched.meta)
    assert.equal(list.data.find((p) => p.active).name, 'staging')
    const text = await cli(['auth', 'list', '--human'], { env })
    assert.match(text.stdout, /default/i)
    assert.ok(text.stdout.includes(list.meta.note))
    const flag = ['--profile', 'staging']
    const once = await cli(['auth', 'list', ...flag], { env })
    assert.equal(once.meta.selectionSource, '--profile')
    assert.equal(once.meta.effectiveProfile, 'staging')
    assert.equal(prod.calls.length, 1)
    assert.equal(stage.calls.length, 1)
    const status = ['auth', 'status']
    assert.equal((await cli(status, { env })).data.origin, prod.origin)
    assert.equal((await cli([...status, ...flag], { env })).data.origin, stage.origin)
    assert.equal((await cli(status, { env: store })).data.origin, stage.origin)
    assert.equal(prod.calls.length, 2)
    assert.equal(stage.calls.length, 3)
  })

  test('a duplicate name stops direct login before the key prompt and verification', async (t) => {
    const { cli } = await sandbox(t)
    const { login, calls } = await workspace(t, 'work', 'self-hosted')
    await cli([...login, '--with-token'], { env: store, input })
    const first = await cli([...login, '--human'], { env: terminal, code: 1 })
    assert.match(first.stderr, /profile_exists.*auth switch work/)
    assert.doesNotMatch(first.stderr, /API key \(hidden\)/)
    const next = await cli([...login, '--with-token'], { env: store, code: 1 })
    assert.equal(next.error.code, 'profile_exists')
    assert.equal(calls.length, 1)
  })
}

test('a missing keychain stops direct login before prompting or sending a key', async (t) => {
  const { cli } = await sandbox(t)
  const { login, calls } = await workspace(t, 'work', 'self-hosted')
  const missing = { ...store, TEST_MISSING_STORE: 'yes' }
  const text = await cli([...login, '--human'], { env: { ...terminal, ...missing }, code: 3 })
  assert.match(text.stderr, /keychain_unavailable/)
  assert.doesNotMatch(text.stderr, /API key \(hidden\)/)
  const result = await cli([...login, '--with-token'], { env: missing, code: 3, input })
  if (process.platform !== 'win32') assert.match(result.error.hint, /--store file/)
  assert.match(result.error.hint, /QUACKBACK_URL and QUACKBACK_API_KEY/)
  if (process.platform !== 'linux') assert.doesNotMatch(result.error.hint, /secret-tool/)
  assert.equal(calls.length, 0)
})

test('offline selection reports unmatched names and conflicting credentials without echoing them', async (t) => {
  const { cli } = await sandbox(t)
  const env = { QUACKBACK_PROFILE: 'unsaved-private' }
  const miss = await cli(['auth', 'list'], { env })
  assert.equal(miss.meta.effectiveProfile, null)
  assert.match(miss.meta.note, /does not match a saved profile/)
  const firstLogin =
    process.platform === 'linux' ? /quackback auth login/ : /QUACKBACK_URL and QUACKBACK_API_KEY/
  const human = await cli(['auth', 'list', '--human'], { env })
  const flag = await cli(['auth', 'list', '--profile', 'unsaved-private'])
  for (const note of [miss.meta.note, flag.meta.note, human.stdout]) {
    assert.match(note, firstLogin)
    assert.doesNotMatch(note, /with a saved name|unsaved-private/)
  }
  const conflict = await cli(['auth', 'list'], {
    env: { ...env, QUACKBACK_URL: 'https://private.test', QUACKBACK_API_KEY: input.trim() },
  })
  assert.equal(conflict.meta.selectionSource, 'conflict')
  assert.match(conflict.meta.note, /unset QUACKBACK_PROFILE/)
  assert.doesNotMatch(JSON.stringify([miss, conflict]), /unsaved-private|private.test|qb_SYNTHETIC/)
})

if (process.platform === 'linux') {
  for (const failure of ['store', 'lookup', 'mismatch', 'clear']) {
    test('store check stops before approval or a key prompt on ' + failure, async (t) => {
      const { cli } = await sandbox(t)
      const { login, calls } = await workspace(t, 'work', 'self-hosted')
      const env = { ...terminal, TEST_STORE_FAILURE: failure }
      for (const flags of [['--browser', '--manual'], []]) {
        const { stderr } = await cli([...login, ...flags, '--human'], { env, code: 3 })
        assert.match(stderr, /keychain_unavailable/)
        assert.match(stderr, /[Uu]nlock.*--store file/)
        assert.doesNotMatch(stderr, /API key \(hidden\)/)
      }
      assert.equal(calls.length, 0)
    })
  }
}
