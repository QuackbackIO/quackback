import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readFile, stat, access, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { mock, sandbox } from './helpers.mjs'

const suffix = '01h455vb4pex5vsknk084sn02q'
const identity = {
  workspaceId: 'workspace_' + suffix,
  principalId: 'principal_' + suffix,
  scopePrincipalId: null,
  keyKind: 'workspace',
  scopes: ['read:settings', 'write:settings'],
  capabilities: { messengerChange: true },
}
const audit = 'audit_' + suffix
const revision = 'a'.repeat(32)
const nextRevision = 'b'.repeat(32)
const patch = { welcomeMessage: 'Hello' }
const changes = [{ path: ['welcomeMessage'], before: 'Welcome', after: 'Hello' }]

test('settings plan, apply and undo advertise the area grants before login', async (t) => {
  const { cli } = await sandbox(t)
  const { data } = await cli(['commands', 'settings'])
  for (const action of ['plan', 'apply', 'undo']) {
    const command = data.find(({ path }) => path[1] === action)
    for (const scope of ['settings', 'article', 'changelog', 'feedback', 'chat']) {
      assert.ok(command.scope.includes('write:' + scope), action + ' ' + scope)
    }
  }
  const docs = (await cli(['settings', 'describe', 'help_center'])).data
  assert.deepEqual(docs.scopes, ['write:settings', 'write:article'])
  assert.equal(docs.permission, 'help_center.manage')
  const messenger = (await cli(['settings', 'describe', 'messenger'])).data
  assert.deepEqual(messenger.scopes, ['write:settings'])
})

test('auth status and doctor distinguish a public spec from a verified key', async (t) => {
  const { cli } = await sandbox(t)
  let code = 404
  const { env, origin, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/openapi/json')
      return send({ openapi: '3.1.0', info: { version: '1' }, paths: {} })
    return send(
      code === 200
        ? { data: { ...identity, key: 'secret for internal use' } }
        : { error: { code: 'DENIED' } },
      code
    )
  })
  const legacy = await cli(['doctor'], { env })
  assert.equal(legacy.data.api.openapi, '3.1.0')
  assert.equal(legacy.meta.verified, false)
  assert.equal(legacy.data.status, 'configured')
  assert.equal(calls[0].headers.authorization, undefined)
  assert.equal(calls[1].headers.authorization, 'Bearer ' + env.QUACKBACK_API_KEY)
  code = 406
  const fallback = await cli(['auth', 'status'], { env })
  assert.equal(calls.at(-1).headers.accept, 'application/json')
  assert.equal(fallback.meta.verified, false)
  assert.equal(fallback.data.status, 'configured')
  assert.equal(fallback.data.identity, null)
  const human = await cli(['doctor', '--human'], { env })
  assert.match(human.stdout, /Access is unverified/)
  assert.match(human.stdout, /Profiles and changes need GET \/me/)
  const publicOnly = await cli(['doctor', '--url', origin])
  assert.equal(publicOnly.data.status, 'unconfigured')
  assert.equal(calls.at(-1).headers.authorization, undefined)
  code = 401
  const rejected = await cli(['auth', 'status'], { env, code: 4 })
  assert.equal(rejected.data.status, 'rejected')
  assert.equal(rejected.error.code, 'invalid_credentials')
  assert.match(rejected.error.hint, /QUACKBACK_API_KEY.*QUACKBACK_URL/)
  assert.doesNotMatch(rejected.error.hint, /auth status|auth list|auth login|qb_TEST/)
  const output = await cli(['auth', 'status', '--human'], { env, code: 4 })
  assert.ok(output.stdout.includes(origin))
  assert.match(output.stdout, /environment · rejected/)
  assert.doesNotMatch(output.stdout, /Hosting unknown/)
  const profiles = await cli(['auth', 'list', '--human'], { env })
  assert.match(
    profiles.stdout,
    /No saved profiles.*uses QUACKBACK_URL and QUACKBACK_API_KEY.*quackback auth status/
  )
  assert.doesNotMatch(profiles.stdout, /auth login|qb_TEST/)
  code = 200
  const valid = await cli(['auth', 'status'], { env })
  assert.equal(valid.meta.verified, true)
  assert.deepEqual(valid.data.identity, identity)
  assert.doesNotMatch(JSON.stringify(valid), /secret|qb_TEST/)
})

test('auth list explains incomplete and conflicting credentials without verifying them', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, (_, send) => send({ data: identity }))
  for (const partial of [
    { QUACKBACK_URL: env.QUACKBACK_URL },
    { QUACKBACK_API_KEY: env.QUACKBACK_API_KEY },
  ]) {
    const { stdout } = await cli(['auth', 'list', '--human'], { env: partial })
    assert.match(stdout, /Set both QUACKBACK_URL and QUACKBACK_API_KEY/)
    assert.doesNotMatch(stdout, /uses QUACKBACK|auth login|qb_TEST/)
  }
  const conflict = await cli(['auth', 'list', '--human'], {
    env: { ...env, QUACKBACK_PROFILE: 'private-name' },
  })
  assert.match(conflict.stdout, /Remove --profile and unset QUACKBACK_PROFILE/)
  assert.doesNotMatch(conflict.stdout, /private-name|qb_TEST|uses QUACKBACK/)
  assert.equal(calls.length, 0)
})

test('doctor reports a blocked public API check separately from a valid key', async (t) => {
  const { cli } = await sandbox(t)
  for (const status of [401, 403]) {
    const { env, origin, calls } = await mock(t, ({ url }, send) => {
      if (url.pathname === '/api/v1/me') return send({ data: identity })
      send({ error: { message: 'private message' } }, status)
    })
    const publicCheck = await cli(['doctor', '--url', origin], { code: 1 })
    assert.equal(publicCheck.error.code, 'public_api_unavailable')
    assert.match(publicCheck.error.message, /sends no API key/)
    assert.match(publicCheck.error.hint, /\/api\/v1\/openapi\/json/)
    const result = await cli(['doctor'], { env, code: 1 })
    assert.equal(result.meta.verified, true)
    assert.equal(result.data.status, 'verified')
    assert.equal(result.data.apiError, publicCheck.error.code)
    assert.doesNotMatch(JSON.stringify(result), /private message|QUACKBACK_API_KEY|qb_TEST/)
    assert.equal(calls[0].headers.authorization, undefined)
    assert.equal(calls[1].headers.authorization, undefined)
    assert.equal(calls[2].headers.authorization, 'Bearer ' + env.QUACKBACK_API_KEY)
  }
})

test('denied access suggests a key check without sending auth status back to itself', async (t) => {
  const { cli } = await sandbox(t)
  const { env } = await mock(t, (_, send) => send({}, 403))
  const denied = await cli(['posts', 'list'], { env, code: 1 })
  assert.equal(denied.error.code, 'forbidden')
  assert.match(denied.error.hint, /auth status.*workspace administrator/)
  const status = await cli(['auth', 'status'], { env, code: 1 })
  assert.doesNotMatch(status.error.hint, /auth status/)
  assert.match(status.error.hint, /administrator.*key scopes.*role/)
})

test('login and setup disable echo before prompting and restore it on cancellation', async (t) => {
  const { cli, file } = await sandbox(t)
  // Record the mode at the instant the prompt becomes visible, without
  // relying on a race between the terminal driver and a fast paste.
  const probe = await file(
    'terminal.mjs',
    `
    for (const stream of [process.stdin, process.stdout, process.stderr]) {
      Object.defineProperty(stream, 'isTTY', { value: true })
    }
    const input = process.stdin
    input.isRaw = false
    input.setRawMode = (mode) => { input.isRaw = mode }
    const write = process.stderr.write.bind(process.stderr)
    process.stderr.write = (text) => {
      if (text.includes(' (hidden)')) write(input.isRaw ? 'hidden-ready ' : 'echo-on ')
      return write(text)
    }
    process.on('exit', () => write(input.isRaw ? 'raw-left-on' : 'echo-restored'))
  `
  )
  if (process.platform === 'linux') {
    const store = new URL('./profile-store.mjs', import.meta.url).href
    const { stderr } = await cli(['auth', 'login', '--url', 'http://localhost', '--human'], {
      env: { NODE_OPTIONS: '--import=' + store + ' --import=' + pathToFileURL(probe).href },
      input: 'private-test-string\x03',
      code: 3,
    })
    assert.match(stderr, /hidden-ready API key \(hidden\)/)
    assert.match(stderr, /Login cancelled/)
    assert.match(stderr, /echo-restored/)
    assert.doesNotMatch(stderr, /private-test-string/)
  }

  const setup = await cli(
    [
      'workspace',
      'setup',
      '--url',
      'http://localhost',
      '--human',
      '--yes',
      '--workspace-name',
      'Synthetic',
      '--admin-name',
      'Example Person',
      '--admin-email',
      'example@example.test',
      '--out',
      'cancelled.key',
    ],
    {
      env: { NODE_OPTIONS: '--import=' + pathToFileURL(probe).href },
      input: 'private-test-string\x04',
      code: 3,
    }
  )
  assert.match(setup.stderr, /hidden-ready setup token \(hidden\)/)
  assert.match(setup.stderr, /Setup cancelled/)
  assert.match(setup.stderr, /echo-restored/)
  assert.doesNotMatch(setup.stderr, /private-test-string/)
})

test('noninteractive login never prompts or falls back to storing plaintext', async (t) => {
  const { cli, cwd } = await sandbox(t)
  const { origin, calls } = await mock(t, (_, send) => send({}, 401))
  const args = ['auth', 'login', '--profile', 'work', '--url', origin]
  const missing = await cli([...args, '--no-input'], { code: 3 })
  assert.equal(missing.error.code, 'token_required')
  if (process.platform !== 'linux') {
    const unsupported = await cli([...args, '--with-token'], { code: 3, input: 'qb_TEST_STDIN\n' })
    assert.equal(unsupported.error.code, 'keychain_unavailable')
    assert.equal(calls.length, 0)
    return
  }
  const invalid = await cli([...args, '--with-token'], {
    code: 4,
    input: 'qb_TEST_STDIN\n',
    env: { NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href },
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].headers.authorization, 'Bearer qb_TEST_STDIN')
  assert.doesNotMatch(JSON.stringify(invalid), /qb_TEST/)
  assert.doesNotMatch(invalid.error.hint, /QUACKBACK_API_KEY|auth list/)
  assert.match(invalid.error.hint, /workspace URL/)
  assert.deepEqual((await cli(['auth', 'list'])).data, [])
  await assert.rejects(access(join(cwd, 'config', 'quackback', 'profiles.json')))
  await cli([...args, '--token', 'qb_secret'], { code: 2 })
})

test('request guidance matches the failed operation without repeating a write', async (t) => {
  const { file } = await sandbox(t)
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/api/client.ts', import.meta.url))],
    platform: 'node',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const entry = await file('client.mjs', bundle.outputFiles[0].contents)
  const { Client, uncertain } = await import(pathToFileURL(entry))
  const { origin, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname.endsWith('/me'))
      return send({ error: { message: "This API key is missing the 'read:feedback' scope" } }, 403)
    send(
      {},
      /\/posts(?:\/[^/]+)?$/.test(url.pathname) || url.pathname.endsWith('/openapi/json')
        ? 404
        : 409
    )
  })
  const client = new Client({ origin, key: 'qb_TEST_SUPPLIED' })
  function hasHint(expected) {
    return (e) => {
      assert.match(e.details.hint, expected)
      assert.doesNotMatch(e.details.hint, /QUACKBACK_API_KEY|--profile|qb_TEST/)
      return true
    }
  }
  await assert.rejects(
    client.request('/me'),
    hasHint(/Supply a key.*same workspace.*read:feedback/)
  )
  await assert.rejects(client.publicSpec(), hasHint(/workspace URL.*operator.*openapi/))
  assert.equal(calls.at(-1).headers.authorization, undefined)
  await assert.rejects(client.request('/imports/runs'), hasHint(/import status.*new plan/))
  await assert.rejects(
    client.request('/billing/reviews', { method: 'POST' }),
    hasHint(/billing status.*current subscription/)
  )
  await assert.rejects(
    client.request('/posts', { method: 'POST' }),
    hasHint(/boards list.*same workspace.*board ID/)
  )
  await assert.rejects(client.request('/posts/post_' + suffix, { method: 'PATCH' }), (e) => {
    assert.equal(e.code, 'not_found')
    assert.equal(e.details.retryable, false)
    assert.match(e.message, /404.*could not confirm the post update/)
    assert.ok(e.details.hint.includes('quackback posts get "$POST_ID"'))
    assert.ok(!e.details.hint.includes(suffix))
    return hasHint(
      /workspace URL and post ID.*same workspace.*compare.*administrator.*Do not retry/
    )(e)
  })
  await assert.rejects(
    client.request('/posts/post_' + suffix, { method: 'DELETE' }),
    hasHint(
      /any IDs you supplied.*access.*doctor.*Check the workspace for changes before trying again/
    )
  )
  assert.equal(calls.length, 7)

  // Only a direct post update can be checked by reading the post back.
  const post = '/posts/post_' + suffix
  for (const [method, path] of [
    ['DELETE', post],
    ['POST', post + '/comments'],
    ['POST', post + '/vote'],
    ['PATCH', post + '/comments/comment_' + suffix], // Synthetic nested path
    ['PATCH', '/boards/board_' + suffix],
  ]) {
    const error = uncertain(path, method)
    assert.equal(error.code, 'outcome_unknown')
    assert.equal(error.exit, 12)
    assert.equal(error.details.retryable, false)
    assert.match(error.details.hint, /selected workspace.*confirm/)
    assert.doesNotMatch(error.details.hint, /quackback posts (?:get|list)/)
    assert.ok(!error.details.hint.includes(suffix))
  }
})

async function profileFixture(t) {
  const { file, cwd } = await sandbox(t)
  const bundle = await build({
    stdin: {
      contents: "export { Profiles } from './profiles'; export { verified } from './identity'",
      resolveDir: fileURLToPath(new URL('../src/api/', import.meta.url)),
    },
    platform: 'node',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const entry = await file('profiles.mjs', bundle.outputFiles[0].contents)
  const { Profiles, verified } = await import(pathToFileURL(entry))
  return { Profiles, verified, cwd }
}

test('key replacement commits one verified local entry and rejects an outdated selection', async (t) => {
  const { Profiles, cwd } = await profileFixture(t)
  const vault = new Map()
  const dir = join(cwd, 'saved')
  const events = []
  const profiles = new Profiles(dir, {
    get: async (p) => vault.get(p.handle),
    set: async (p, key) => {
      events.push('set')
      vault.set(p.handle, key)
    },
    delete: async (p) => {
      const saved = JSON.parse(await readFile(join(dir, 'profiles.json'), 'utf8'))
      events.push(
        saved.profiles.some((x) => x.handle === p.handle) ? 'still referenced' : 'removed'
      )
      vault.delete(p.handle)
    },
  })
  const origin = 'https://team.example'
  const first = { origin, workspaceId: identity.workspaceId, key: 'qb_SYNTHETIC_FIRST' }
  const second = { ...first, key: 'qb_SYNTHETIC_SECOND' }
  await profiles.saveLogin('team', first)
  await profiles.saveLogin('other', first)
  await profiles.forget('other')
  events.length = 0
  const selected = await profiles.forReplacement('team', origin)
  for (const change of [
    { origin: 'https://new.example' },
    { workspaceId: 'workspace_' + '0'.repeat(26) },
  ]) {
    await assert.rejects(profiles.saveLogin('team', { ...second, ...change }, selected), {
      code: 'wrong_workspace',
    })
  }
  assert.deepEqual(events, [])
  assert.deepEqual([...vault.values()], [first.key])
  const result = await profiles.saveLogin('team', second, selected)
  assert.equal(result.active, null)
  assert.equal(result.cleanupFailed, false)
  assert.deepEqual(events, ['set', 'removed'])
  assert.equal(vault.has(selected.handle), false)
  const active = await profiles.forReplacement('team', origin)
  assert.equal(vault.get(active.handle), second.key)
  await assert.rejects(profiles.saveLogin('team', first, selected), { code: 'config_busy' })
  assert.deepEqual(await profiles.forReplacement('team', origin), active)
  assert.deepEqual(events, ['set', 'removed'])
  assert.deepEqual([...vault.values()], [second.key])
})

test('a concurrent replacement during a read asks the user to recheck the profile', async (t) => {
  const { Profiles, cwd } = await profileFixture(t)
  const origin = 'https://team.example'
  const current = { origin, workspaceId: identity.workspaceId, key: 'qb_SYNTHETIC_FIRST' }
  const profiles = new Profiles(join(cwd, 'saved'), {
    get: async (p) => {
      // Simulate another process committing just before this keyring lookup.
      await profiles.saveLogin('work', { ...current, key: 'qb_SYNTHETIC_SECOND' }, p)
      throw new Error('The previous item has been removed')
    },
    set: async () => {},
    delete: async () => {},
  })
  await profiles.saveLogin('work', current)
  await assert.rejects(profiles.client('work'), { code: 'config_busy', message: /auth list/ })
})

test('named profiles switch and log out locally without storing API keys or retargeting', async (t) => {
  const { Profiles, verified, cwd } = await profileFixture(t)
  const vault = new Map()
  const storage = new Profiles(join(cwd, 'saved'), {
    get: async (p) => vault.get(p.handle),
    set: async (p, key) => vault.set(p.handle, key),
    delete: async (p) => vault.delete(p.handle),
  })
  const key = 'qb_PRIVATE_CREDENTIAL'
  let mode = 'ok'
  const { origin, calls } = await mock(t, (_, send) => {
    if (mode === 'missing') return send({}, 404)
    if (mode === 'rejected') return send({}, 401)
    if (mode === 'limited')
      return send({ error: { message: "This API key is missing the 'read:feedback' scope" } }, 403)
    if (mode === 'html') return send({}, 406)
    return send({
      data: mode === 'ok' ? identity : { ...identity, workspaceId: 'workspace_' + '0'.repeat(26) },
    })
  })
  await assert.rejects(storage.saveLogin('unverified', { origin, key }), { code: 'invalid_config' })
  await storage.saveLogin('check', { origin, key, workspaceId: identity.workspaceId })
  const saved = await storage.client('check')
  assert.equal((await verified(saved)).workspaceId, identity.workspaceId)
  mode = 'other'
  await assert.rejects(verified(saved), { code: 'wrong_workspace' })
  mode = 'missing'
  await assert.rejects(verified(saved), { code: 'identity_unavailable' })
  mode = 'html'
  await assert.rejects(verified(saved), { code: 'identity_unavailable' })
  assert.deepEqual(
    calls.map((c) => c.url.pathname),
    Array(4).fill('/api/v1/me')
  )
  mode = 'rejected'
  await assert.rejects(verified(saved), (e) => {
    assert.equal(e.code, 'invalid_credentials')
    assert.equal(e.exit, 4)
    assert.match(e.details.hint, /auth list.*--profile/)
    assert.match(e.details.hint, /auth login --replace --profile NAME --url ORIGIN$/)
    assert.doesNotMatch(e.details.hint, /QUACKBACK_API_KEY|qb_PRIVATE/)
    return true
  })
  mode = 'limited'
  await assert.rejects(saved.request('/posts'), (e) => {
    assert.equal(e.code, 'missing_scope')
    assert.match(e.details.hint, /--profile <name>.*same workspace.*read:feedback/)
    assert.match(e.details.hint, /auth login --replace --profile NAME --url ORIGIN$/)
    assert.doesNotMatch(e.details.hint, /QUACKBACK_API_KEY|qb_PRIVATE/)
    return true
  })
  await storage.forget('check')
  const workspaceId = identity.workspaceId
  await storage.saveLogin('a', { origin: 'https://first.example', key, workspaceId })
  await storage.saveLogin('b', { origin: 'https://second.example', key, workspaceId })
  assert.equal((await storage.client()).origin, 'https://second.example')
  assert.equal((await storage.client('a')).origin, 'https://first.example')
  await assert.rejects(
    storage.saveLogin('b', { origin: 'https://other.example', key, workspaceId }),
    {
      code: 'profile_exists',
    }
  )
  await storage.select('a')
  assert.equal((await storage.client()).origin, 'https://first.example')
  const path = join(cwd, 'saved', 'profiles.json')
  assert.doesNotMatch(await readFile(path, 'utf8'), /qb_PRIVATE/)
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)
  await storage.forget()
  assert.equal(vault.size, 1)
  await assert.rejects(storage.client(), {
    code: 'credentials_required',
    message: /quackback auth list.*--profile/,
  })
  assert.equal((await storage.client('b')).origin, 'https://second.example')
  await storage.forget('b')
  assert.equal(vault.size, 0)
})

async function settings(t) {
  const files = await sandbox(t)
  await files.file('patch.json', JSON.stringify(patch))
  const state = { mode: 'ok', workspace: identity.workspaceId, writes: 0 }
  const api = await mock(t, ({ method, url, body }, send, res) => {
    if (url.pathname === '/api/v1/me') {
      if (state.mode === 'old') return send({}, 404)
      return send({ data: { ...identity, workspaceId: state.workspace } })
    }
    const entry = {
      id: 'messenger',
      revision,
      locked: [],
      title: 'Messenger',
      value: { welcomeMessage: 'Welcome' },
    }
    const tag = state.tag ?? '"' + revision + '"'
    if (method === 'GET')
      return send({ data: url.pathname === '/api/v1/settings' ? [entry] : entry }, 200, {
        ETag: tag,
      })
    if (method === 'POST')
      return send({ data: { id: audit, area: 'messenger', undone: true, undoneAt: '2026-12-10' } })
    if (url.searchParams.has('dry_run')) {
      if (state.mode === 'stale') return send({ error: { code: 'STALE' } }, 412)
      if (state.mode === 'locked') return send({ error: { code: 'LOCKED' } }, 423)
      const diff =
        state.mode === 'noop'
          ? []
          : state.mode === 'altered'
            ? [{ ...changes[0], before: 'Edited' }]
            : state.mode === 'extra'
              ? [...changes, { path: ['enabled'], before: false, after: true }]
              : changes
      return send(
        { data: { status: 'dry_run', area: 'messenger', revision, changes: diff } },
        200,
        { ETag: tag }
      )
    }
    state.writes++
    if (state.mode === 'dropped') {
      res.destroy()
      return
    }
    if (state.mode === 'redirect') return send({}, 303, { Location: '/receipt' })
    if (state.mode === 'error') return send({ error: { requestId: 'req-456' } }, 503)
    if (state.mode === 'race') return send({ error: { code: 'STALE' } }, 412)
    send({
      data: {
        status: 'applied',
        receipt: {
          id: audit,
          area: 'messenger',
          revision: nextRevision,
          undoable: true,
          changes,
          before: {},
          after: body,
        },
      },
    })
  })
  return { ...files, ...api, state }
}

const plan = [
  'settings',
  'plan',
  'messenger',
  '--file',
  'patch.json',
  '--out',
  'plan.json',
  '--exit-code',
]
const apply = ['settings', 'apply', 'plan.json']
const undo = ['settings', 'undo', audit]

const supportNotice = /Support will also open in the portal.*AI agent/
const audienceNotice = /available to its configured audience/
const glossary = [{ term: 'SampleTerm', translations: {} }]
const glossaryChange = { path: ['glossary'], before: [], after: glossary }
for (const [name, area, diff, notices, patch] of [
  [
    'portal support and public modules',
    'modules',
    [
      {
        path: ['supportInbox'],
        before: false,
        after: true,
        effects: ['widget', 'messengerTab', 'messengerEnabled', 'portalSupport'],
      },
      { path: ['helpCenter'], before: false, after: true, effects: ['helpTab'] },
      { path: ['statusPage'], before: false, after: true, effects: ['statusEnabled'] },
    ],
    [supportNotice, audienceNotice],
  ],
  [
    'messenger activation',
    'messenger',
    [
      {
        path: ['enabled'],
        before: false,
        after: true,
        effects: ['messengerTab', 'widget', 'supportInbox', 'messengerEnabled', 'portalSupport'],
      },
    ],
    [supportNotice],
  ],
  [
    'the default language',
    'languages',
    [{ path: ['defaultLanguage'], before: 'en', after: 'de' }],
    [
      /If automatic translation is on.*existing posts and conversations/,
      /replace main articles with their translations/,
    ],
  ],
  [
    'changing the default language and turning off translation for posts',
    'languages',
    [
      { path: ['defaultLanguage'], before: 'en', after: 'de' },
      { path: ['translatePosts'], before: true, after: false },
    ],
    [
      /If automatic translation is on.*existing conversations/,
      /replace main articles with their translations/,
    ],
  ],
  [
    'changing the default language and enabling translation for posts',
    'languages',
    [
      { path: ['defaultLanguage'], before: 'en', after: 'de' },
      { path: ['translatePosts'], before: false, after: true },
    ],
    [
      /turns on automatic translation.*settings get languages.*existing posts and conversations/,
      /replace main articles with their translations/,
    ],
  ],
  [
    'the first language and automatic translation',
    'languages',
    [
      { path: ['extraLanguages'], before: [], after: ['de'] },
      { path: ['translateArticles'], before: false, after: true },
      { path: ['translateChangelog'], before: false, after: true },
    ],
    [/turns on automatic translation\. Check the languages and content types in the plan\.$/],
    { extraLanguages: ['de'] },
  ],
  [
    'the first language when all translation switches turn on',
    'languages',
    [
      { path: ['extraLanguages'], before: [], after: ['de'] },
      { path: ['translateArticles'], before: false, after: true },
      { path: ['translateChangelog'], before: false, after: true },
      { path: ['translatePosts'], before: false, after: true },
      { path: ['translateConversations'], before: false, after: true },
    ],
    [/turns on automatic translation.*existing posts and conversations/],
    { extraLanguages: ['de'] },
  ],
  [
    'another language with no change to translation settings',
    'languages',
    [{ path: ['extraLanguages'], before: ['de'], after: ['de', 'fr'] }],
    [/If automatic translation is on.*existing posts and conversations/],
  ],
  [
    'replacing one language with another',
    'languages',
    [{ path: ['extraLanguages'], before: ['de'], after: ['fr'] }],
    [/If automatic translation is on.*existing posts and conversations/],
  ],
  [
    'enabling translation for posts',
    'languages',
    [{ path: ['translatePosts'], before: false, after: true }],
    [/turns on automatic translation.*existing posts/],
  ],
  [
    'enabling translation for conversations',
    'languages',
    [{ path: ['translateConversations'], before: false, after: true }],
    [/turns on automatic translation.*existing conversations/],
  ],
  [
    'adding a language while enabling translation for another content type',
    'languages',
    [
      { path: ['extraLanguages'], before: ['de'], after: ['de', 'fr'] },
      { path: ['translateChangelog'], before: false, after: true },
    ],
    [/turns on automatic translation.*settings get languages.*existing posts and conversations/],
  ],
  [
    'adding a language while turning off translation for conversations',
    'languages',
    [
      { path: ['extraLanguages'], before: ['de'], after: ['de', 'fr'] },
      { path: ['translateConversations'], before: true, after: false },
    ],
    [/If automatic translation is on.*existing posts when people open them/],
  ],
  [
    'enabling translation for articles alone',
    'languages',
    [{ path: ['translateArticles'], before: false, after: true }],
    [/turns on automatic translation\. Check the languages and content types in the plan\.$/],
  ],
  [
    'turning off both on-read translations in a language change',
    'languages',
    [{ path: ['extraLanguages'], before: ['de'], after: ['de', 'fr'] }],
    [/If automatic translation is on, .*settings get languages"\.$/],
    { extraLanguages: ['de', 'fr'], translatePosts: false, translateConversations: false },
  ],
  [
    'adding a glossary term without changing the translation switches',
    'languages',
    [glossaryChange],
    [/settings get languages.*If post translation is on.*glossary.*existing posts.*AI model again/],
  ],
  [
    'a protected glossary term without a translations map',
    'languages',
    [glossaryChange],
    [/settings get languages.*glossary.*existing posts.*AI model again/],
    { glossary: [{ term: 'SampleTerm' }] },
  ],
  [
    'updating the glossary when adding a language without changing any switches',
    'languages',
    [glossaryChange, { path: ['extraLanguages'], before: ['de'], after: ['de', 'fr'] }],
    [/settings get languages.*existing posts and conversations.*glossary.*AI model again/],
  ],
  [
    'clearing the glossary',
    'languages',
    [{ path: ['glossary'], before: glossary, after: [] }],
    [/settings get languages.*glossary.*existing posts.*AI model again/],
  ],
  [
    'updating the glossary while turning post translation off',
    'languages',
    [glossaryChange, { path: ['translatePosts'], before: true, after: false }],
    [],
  ],
  [
    'updating the glossary while keeping post translation off',
    'languages',
    [glossaryChange],
    [],
    { glossary, translatePosts: false },
  ],
  [
    'updating the glossary while enabling conversation translation',
    'languages',
    [glossaryChange, { path: ['translateConversations'], before: false, after: true }],
    [
      /turns on automatic translation.*existing conversations when people open them\. If post translation is on, changing the glossary can send existing posts to the AI model again/,
    ],
  ],
  [
    'updating the glossary while enabling article translation',
    'languages',
    [glossaryChange, { path: ['translateArticles'], before: false, after: true }],
    [
      /turns on automatic translation.*settings get languages.*glossary.*existing posts.*AI model again/,
    ],
  ],
  [
    'updating the glossary as the server enables only article translation',
    'languages',
    [
      glossaryChange,
      { path: ['extraLanguages'], before: [], after: ['de'] },
      { path: ['translateArticles'], before: false, after: true },
    ],
    [/turns on automatic translation\. Check the languages and content types in the plan\.$/],
    { glossary, extraLanguages: ['de'] },
  ],
  [
    'updating the glossary and enabling post translation',
    'languages',
    [glossaryChange, { path: ['translatePosts'], before: false, after: true }],
    [/turns on automatic translation.*existing posts when people open them\.$/],
  ],
  [
    'updating the glossary and enabling post translation with a new language',
    'languages',
    [
      glossaryChange,
      { path: ['extraLanguages'], before: ['de'], after: ['de', 'fr'] },
      { path: ['translatePosts'], before: false, after: true },
    ],
    [
      /turns on automatic translation.*settings get languages.*existing posts and conversations when people open them\.$/,
    ],
  ],
  [
    'removing a language',
    'languages',
    [{ path: ['extraLanguages'], before: ['de', 'fr'], after: ['fr'] }],
    [],
  ],
  [
    'enabling the changelog',
    'modules',
    [{ path: ['changelog'], before: false, after: true }],
    [audienceNotice],
  ],
  [
    'enabling tickets',
    'modules',
    [{ path: ['supportTickets'], before: false, after: true }],
    [/Support tab.*portal/],
  ],
  [
    'status page access',
    'status',
    [
      { path: ['audience'], before: 'segments', after: 'public' },
      { path: ['allowedSegmentIds'], before: ['team-a'], after: [] },
    ],
    [/who can read the status page/],
  ],
  [
    'changelog access',
    'changelog',
    [{ path: ['audience'], before: 'authenticated', after: 'public' }],
    [/who can read the changelog/],
  ],
  [
    'help center indexing',
    'help_center',
    [{ path: ['seo', 'indexable'], before: false, after: true }],
    [/Search engines can index/],
  ],
  ['disabling a module', 'modules', [{ path: ['helpCenter'], before: true, after: false }], []],
  [
    'messenger without opening portal support',
    'messenger',
    [{ path: ['enabled'], before: false, after: true, effects: ['messengerTab'] }],
    [],
  ],
]) {
  test('settings warnings match the preview for ' + name, async (t) => {
    const { cli } = await sandbox(t)
    const { env, calls } = await mock(t, ({ url }, send) => {
      if (url.pathname === '/api/v1/me') return send({ data: identity })
      if (!url.searchParams.has('dry_run'))
        return send({
          data: {
            status: 'applied',
            receipt: { id: audit, area, revision: nextRevision, undoable: false, changes: diff },
          },
        })
      send({ data: { status: 'dry_run', area, revision, changes: diff } }, 200, {
        ETag: '"' + revision + '"',
      })
    })
    const input = JSON.stringify(
      patch ??
        Object.fromEntries(
          diff.map(({ path, after }) => [path[0], path.length === 1 ? after : { [path[1]]: after }])
        )
    )
    const args = ['settings', 'plan', area, '--data', '-', '--out', 'plan.json']
    const preview = await cli([...args, '--json'], { env, input })
    const refused = await cli([...apply, '--json'], { env, code: 3 })
    assert.equal(refused.error.code, 'confirmation_required')
    assert.doesNotMatch(
      JSON.stringify(refused.error),
      /"en"|"de"|"team-a"|"public"|"before"|"after"|"changes"|SampleTerm/
    )
    const warnings = preview.meta.warnings ?? []
    assert.equal(warnings.length, notices.length)
    assert.deepEqual(refused.error.warnings ?? [], warnings)
    notices.forEach((notice, i) => assert.match(warnings[i], notice))
    if (diff.includes(glossaryChange)) {
      assert.deepEqual(preview.data.patch.glossary, glossary)
      if (!diff.some((c) => ['extraLanguages', 'translateConversations'].includes(c.path[0])))
        assert.doesNotMatch(warnings.join(' '), /conversations/)
    }
    const { stdout } = await cli([...args.slice(0, -1), 'text.json', '--human'], { env, input })
    const { stderr } = await cli([...apply, '--human', '--no-input'], { env, code: 3 })
    for (const warning of warnings) {
      assert.equal(stdout.split(warning).length, 2)
      assert.equal(stderr.split(warning).length, 2)
    }
    const attempts = calls.filter((c) => c.method === 'PATCH')
    assert.equal(attempts.length, 4)
    for (const attempt of attempts) assert.equal(attempt.url.search, '?dry_run=true')
    const applied = await cli([...apply, '--human', '--yes'], { env })
    for (const warning of warnings) assert.equal(applied.stdout.split(warning).length, 2)
    const confirmed = await cli([...apply, '--json', '--yes'], { env })
    assert.equal(confirmed.meta.applied, true)
    assert.deepEqual(confirmed.meta.warnings ?? [], warnings)
  })
}

test('a glossary preview cannot replace a protected term with a translation', async (t) => {
  const { cli } = await sandbox(t)
  const { env, calls } = await mock(t, ({ url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: identity })
    const after = [{ term: 'SampleTerm', translations: { de: 'Beispiel' } }]
    const changes = [{ ...glossaryChange, after }]
    send({ data: { status: 'dry_run', area: 'languages', revision, changes } }, 200, {
      ETag: '"' + revision + '"',
    })
  })
  const args = ['settings', 'plan', 'languages', '--data', '-', '--out', 'plan.json']
  const input = JSON.stringify({ glossary: [{ term: 'SampleTerm' }] })
  const result = await cli(args, { env, input, code: 1 })
  assert.equal(result.error.code, 'unsupported_preview')
  assert.deepEqual(calls.at(-1).body.glossary, glossary)
  assert.equal(calls.at(-1).url.search, '?dry_run=true')
})

test('compressed previews accept the matching weak ETag and keep strong write preconditions', async (t) => {
  const { cli, env, calls, state } = await settings(t)
  const get = ['settings', 'get', 'messenger']
  state.tag = 'W/"' + revision + '"'
  assert.equal((await cli(get, { env })).data.revision, revision)
  await cli(plan, { env, code: 10 })
  for (const rejected of ['W/"' + nextRevision + '"', '"' + nextRevision + '"', revision, '*']) {
    state.tag = rejected
    assert.equal((await cli(get, { env, code: 1 })).error.code, 'invalid_response')
    const result = await cli([...apply, '--yes'], { env, code: 1 })
    assert.equal(result.error.code, 'unsupported_preview')
    assert.equal(state.writes, 0)
  }
  state.tag = 'W/"' + revision + '"'
  await cli([...apply, '--yes'], { env })
  assert.equal(state.writes, 1)
  for (const call of calls.slice(-2)) assert.equal(call.headers['if-match'], '"' + revision + '"')
})

test('welcome message plan, confirmed apply and trusted undo use the checked revision', async (t) => {
  const { cli, cwd, env, calls, state } = await settings(t)
  const areas = await cli(['settings', 'list'], { env })
  assert.equal(areas.data[0].id, 'messenger')
  const area = await cli(['settings', 'get', 'messenger'], { env })
  assert.equal(area.data.revision, revision)
  const preview = await cli(plan, { env, code: 10 })
  assert.deepEqual(preview.data.changes, changes)
  assert.equal(preview.meta.warnings, undefined)
  assert.equal(calls.at(-1).url.searchParams.get('dry_run'), 'true')
  assert.equal(calls.at(-1).method, 'PATCH')
  assert.equal(state.writes, 0)
  assert.equal(preview.data.destination.workspaceId, identity.workspaceId)
  const path = join(cwd, 'plan.json')
  assert.doesNotMatch(await readFile(path, 'utf8'), /qb_TEST/)
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600)
  assert.equal((await cli(undo, { env, code: 1 })).error.code, 'unknown_receipt')
  const refused = await cli(apply, { env, code: 3 })
  assert.equal(refused.error.code, 'confirmation_required')
  assert.equal(refused.error.warnings, undefined)
  assert.doesNotMatch(JSON.stringify(refused.error), /Welcome|Hello/)
  assert.equal(state.writes, 0)
  const result = await cli([...apply, '--yes'], { env })
  assert.equal(result.data.receipt.id, audit)
  assert.equal(result.meta.receiptSaved, true)
  assert.equal(state.writes, 1)
  const [check, commit] = calls.slice(-2)
  assert.equal(check.headers['if-match'], '"' + revision + '"')
  assert.equal(commit.headers['if-match'], check.headers['if-match'])
  assert.deepEqual(commit.body, patch)
  assert.equal(commit.url.search, '')
  assert.equal(check.url.search, '?dry_run=true')
  const previewUndo = await cli(undo, { env, code: 3 })
  assert.equal(previewUndo.error.code, 'confirmation_required')
  assert.match(previewUndo.error.warnings[0], /messenger\.welcomeMessage/)
  assert.doesNotMatch(JSON.stringify(previewUndo.error), /Welcome|Hello/)
  assert.ok(!calls.some((call) => call.method === 'POST'))
  const restored = await cli([...undo, '--yes'], { env })
  assert.equal(restored.data.undone, true)
  assert.equal(calls.at(-1).method, 'POST')
  assert.equal(calls.at(-1).url.pathname, '/api/v1/settings/receipts/' + audit + '/undo')
})

test('a confirmed glossary undo repeats the translation warning when there was no prompt', async (t) => {
  const { cli, cwd } = await sandbox(t)
  const { env, origin, calls } = await mock(t, ({ method, url }, send) => {
    if (url.pathname === '/api/v1/me') return send({ data: identity })
    assert.equal(method, 'POST')
    assert.equal(url.pathname, '/api/v1/settings/receipts/' + audit + '/undo')
    send({ data: { id: audit, area: 'languages', undone: true } })
  })
  const receipts = join(cwd, 'config/quackback/receipts')
  await mkdir(receipts, { recursive: true, mode: 0o700 })
  await writeFile(
    join(receipts, audit + '.json'),
    JSON.stringify({
      kind: 'quackback.settings.receipt',
      version: 1,
      destination: { origin, workspaceId: identity.workspaceId },
      id: audit,
      area: 'languages',
      revision,
      fields: ['glossary'],
      undoable: true,
    }),
    { mode: 0o600 }
  )
  const refused = await cli(undo, { env, code: 3 })
  const warning = refused.error.warnings.find((line) => line.includes('AI model'))
  assert.match(warning, /If post translation is on.*existing posts.*AI model again/)
  assert.ok(!calls.some((call) => call.method === 'POST'))
  const restored = await cli([...undo, '--yes', '--json'], { env })
  assert.equal(restored.data.undone, true)
  assert.deepEqual(restored.meta.warnings, [warning])
  const { stdout } = await cli([...undo, '--yes', '--human'], { env })
  assert.equal(stdout.split(warning).length, 2)
  assert.equal(calls.filter((call) => call.method === 'POST').length, 2)
})

test('undo shows only known fields from local receipts and still accepts older receipts', async (t) => {
  const { cli, calls, env, file } = await settings(t)
  await cli(plan, { env, code: 10 })
  const { field, ...receipt } = (await cli([...apply, '--yes'], { env })).data.receipt
  delete receipt.fields
  const path = 'config/quackback/receipts/' + audit + '.json'
  const preview = async (details) => {
    await file(path, JSON.stringify({ ...receipt, ...details }))
    const result = await cli(undo, { env, code: 3 })
    assert.equal(result.error.code, 'confirmation_required')
    return result.error.warnings.join(' ')
  }
  assert.match(await preview({ field }), /messenger\.welcomeMessage/)
  assert.match(
    await preview({ area: 'languages', fields: ['glossary'] }),
    /languages\.glossary.*If post translation is on.*existing posts.*AI model again/
  )
  assert.doesNotMatch(
    await preview({ area: 'languages', fields: ['translateArticles'] }),
    /glossary|AI model/
  )
  assert.match(
    await preview({ area: 'branding', fields: ['themeMode', 'dark.primary'] }),
    /branding\.themeMode, branding\.dark\.primary/
  )
  for (const fields of [['enabled', 'privateField'], ['constructor'], ['enabled.name']]) {
    const note = await preview({ fields })
    assert.doesNotMatch(note, /privateField|constructor|enabled/)
    assert.match(note, /Check the saved plan/)
  }
  assert.ok(!calls.some((call) => call.method === 'POST'))
  assert.equal((await cli([...undo, '--yes'], { env })).data.undone, true)
})

test('invalid switches and legacy servers are refused, a no-op requires no commit', async (t) => {
  const { file, cli, env, state, calls } = await settings(t)
  await file('patch.json', '{"enabled":"wrong"}')
  assert.equal((await cli(plan, { env, code: 2 })).error.code, 'invalid_usage')
  assert.equal(calls.length, 0)
  await file('patch.json', JSON.stringify(patch))
  state.mode = 'old'
  assert.equal((await cli(plan, { env, code: 1 })).error.code, 'identity_unavailable')
  state.mode = 'extra'
  assert.equal((await cli(plan, { env, code: 1 })).error.code, 'unsupported_preview')
  state.mode = 'noop'
  assert.deepEqual((await cli(plan, { env })).data.changes, [])
  assert.equal((await cli(apply, { env })).data.status, 'noop')
  assert.equal(state.writes, 0)
})

test('stale previews, locks and different workspaces block submission', async (t) => {
  const { cli, env, state } = await settings(t)
  await cli(plan, { env, code: 10 })
  const run = async () => cli([...apply, '--yes'], { env, code: 1 })
  state.workspace = state.workspace.slice(0, -1) + 'r'
  assert.equal((await run()).error.code, 'wrong_workspace')
  state.workspace = identity.workspaceId
  for (const [mode, error] of [
    ['stale', 'stale_plan'],
    ['altered', 'stale_plan'],
    ['locked', 'locked'],
  ]) {
    state.mode = mode
    assert.equal((await run()).error.code, error)
  }
  assert.equal(state.writes, 0)
  state.mode = 'race'
  assert.equal((await run()).error.code, 'stale_plan')
  assert.equal(state.writes, 1)
})

test('a lost, redirected or failed mutation response never triggers a retry', async (t) => {
  const { cli, env, state, calls } = await settings(t)
  await cli(plan, { env, code: 10 })
  for (const mode of ['dropped', 'redirect', 'error']) {
    const prev = state.writes
    state.mode = mode
    const r = await cli([...apply, '--yes'], { env, code: 12 })
    assert.equal(r.error.code, 'outcome_unknown')
    assert.match(r.error.hint, /quackback settings get messenger/)
    assert.equal(r.error.retryable, false)
    assert.equal(state.writes, prev + 1)
    assert.ok(!calls.some((call) => call.url.pathname === '/receipt'))
  }
})
