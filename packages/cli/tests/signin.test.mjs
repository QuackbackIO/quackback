import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { mock, sandbox } from './helpers.mjs'
import { id } from './operation-inputs.mjs'

const key = 'qb_SYNTHETIC_LOGIN'
const keyring = { NODE_OPTIONS: '--import=' + new URL('./profile-store.mjs', import.meta.url).href }
const hook = (code) => ({
  NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(code),
})
const posix = { skip: !process.getuid }
const linux = { skip: process.platform !== 'linux' }
const logout = ['auth', 'logout']
const revoke = [...logout, '--revoke']
const fileWarning = /profiles\.json.*plain text.*anyone who can read it can use (the|your) key/i

async function workspace(t, reply) {
  const { cli, cwd } = await sandbox(t)
  const dir = join(cwd, 'config', 'quackback')
  const profiles = join(dir, 'profiles.json')
  const me = {
    workspaceId: id('workspace'),
    principalId: id('principal'),
    scopePrincipalId: null,
    keyKind: 'personal',
    scopes: ['read:feedback'],
    capabilities: {},
  }
  const server = await mock(t, (call, send, response) => {
    if (call.url.pathname === '/api/v1/me')
      return me.status ? send({ error: { message: key } }, me.status) : send({ data: me })
    if (call.url.pathname === '/api/v1/openapi/json') return send({ openapi: '3.1.0', paths: {} })
    if (call.method === 'DELETE' && call.url.pathname === '/api/v1/me/key')
      return reply(call, send, response)
    send({}, 400)
  })
  const run = async (args, options) => {
    const result = await cli(args, { env: keyring, ...options })
    assert.doesNotMatch(JSON.stringify(result), /qb_SYNTHETIC/)
    return result
  }
  const login = (flags = [], options) =>
    run(['auth', 'login', '--url', server.origin, '--with-token', ...flags], {
      input: key,
      ...options,
    })
  return { ...server, run, login, dir, profiles, me }
}

test(
  'file login, selection and replacement keep keys private and bound to the original origin',
  posix,
  async (t) => {
    const { login, run, dir, profiles, calls } = await workspace(t)
    const env = hook('process.umask(0)')
    const profile = ['--profile', 'lab']
    const result = await login([...profile, '--store', 'file'], { env })
    assert.equal(result.data.store, 'file')
    assert.equal((await lstat(dir)).mode & 0o777, 0o700)
    assert.equal(JSON.parse(await readFile(profiles, 'utf8')).profiles[0].key, key)
    assert.deepEqual((await readdir(dir)).sort(), ['profiles.json'])
    const previous = await open(profiles)
    t.after(() => previous.close())
    const before = await previous.stat()
    assert.equal(before.mode & 0o777, 0o600)
    for (const args of [['auth', 'list'], ['auth', 'status'], ['doctor']]) {
      const { data } = await run([...args, '--json'])
      assert.equal((Array.isArray(data) ? data[0] : data).store, 'file')
      assert.match((await run([...args, '--human'])).stdout, /\bfile\b/)
    }
    await login([...profile, '--replace'], { env, input: 'qb_SYNTHETIC_NEW' })
    assert.notEqual((await lstat(profiles)).ino, before.ino)
    await run(['auth', 'status'])
    assert.equal(calls.at(-1).headers.authorization, 'Bearer qb_SYNTHETIC_NEW')
    assert.deepEqual(await readdir(dir), ['profiles.json'])
    const state = JSON.parse(await readFile(profiles, 'utf8'))
    assert.equal(state.profiles[0].key, 'qb_SYNTHETIC_NEW')
    assert.ok(!JSON.stringify(state).includes(key))
    const other = await mock(t, (_, send) => send({}, 401))
    const count = calls.length
    for (const change of [
      { origin: other.origin },
      { handle: 'changed' },
      { workspaceId: 'workspace_' + '0'.repeat(26) },
    ]) {
      const altered = { ...state, profiles: [{ ...state.profiles[0], ...change }] }
      await writeFile(profiles, JSON.stringify(altered))
      const denied = await run(['auth', 'status', '--json'], { code: 3 })
      assert.equal(denied.error.code, 'file_store_unavailable')
      assert.match(denied.error.message, /lab/)
      assert.match(denied.error.hint, /auth login --replace.*auth logout --local-only/)
    }
    assert.equal(calls.length, count)
    assert.equal(other.calls.length, 0)
  }
)

test('logout needs a named profile when several are saved', posix, async (t) => {
  const { login, run, calls } = await workspace(t)
  await login(['--store', 'file', '--profile', 'work'])
  await login(['--store', 'file', '--profile', 'stage'])
  const before = calls.length
  for (const flags of [[], ['--revoke'], ['--local-only']]) {
    const { error } = await run([...logout, ...flags], { code: 3 })
    assert.equal(error.code, 'workspace_required')
  }
  assert.equal(calls.length, before)
  assert.equal((await run(['auth', 'list'])).data.length, 2)
})

test('a bad binding only blocks use of that key', posix, async (t) => {
  const { login, run, profiles, calls } = await workspace(t)
  const lab = ['--profile', 'lab']
  await login(['--store', 'file', ...lab])
  await login(['--store', 'file', '--default'])
  const state = JSON.parse(await readFile(profiles, 'utf8'))
  state.profiles[0].binding = 'changed'
  await writeFile(profiles, JSON.stringify(state))
  assert.equal((await run(['auth', 'list'])).data.length, 2)
  await run(['auth', 'status'])
  await run(['auth', 'switch', 'lab'])
  const { error } = await run(['auth', 'status'], { code: 3 })
  assert.equal(error.code, 'file_store_unavailable')
  assert.equal(calls.length, 3)
  await login([...lab, '--replace'])
  await run(['auth', 'status'])
  await writeFile(profiles, JSON.stringify(state))
  await run([...logout, '--local-only', ...lab])
  assert.deepEqual(
    (await run(['auth', 'list'])).data.map((p) => p.name),
    ['default']
  )
})

test('switching upgrades a version 1 file key and preserves it in version 2', posix, async (t) => {
  const { login, run, profiles } = await workspace(t)
  await login(['--store', 'file'])
  const state = JSON.parse(await readFile(profiles, 'utf8'))
  await writeFile(profiles, JSON.stringify({ ...state, version: 1 }))
  await run(['auth', 'switch', 'default'])
  assert.equal(JSON.parse(await readFile(profiles, 'utf8')).version, 2)
  await run(['auth', 'status'])
})

test('an explicit replace can move legacy keyring profiles to file and back', linux, async (t) => {
  const { login, run, profiles } = await workspace(t)
  const profile = ['--profile', 'lab']
  await login(profile)
  const state = JSON.parse(await readFile(profiles, 'utf8'))
  assert.equal(state.version, 1)
  assert.equal(state.profiles[0].store, 'keyring')
  delete state.profiles[0].store
  await writeFile(profiles, JSON.stringify(state))
  assert.equal((await run(['auth', 'list'])).data[0].store, 'keyring')
  for (const store of ['file', 'keyring']) {
    await login([...profile, '--replace', '--store', store])
    assert.equal(JSON.parse(await readFile(profiles, 'utf8')).version, store === 'file' ? 2 : 1)
    assert.equal((await run(['auth', 'status'])).data.store, store)
  }
})

test('help explains plain text storage and when logout revokes keys', async (t) => {
  const { cli } = await sandbox(t)
  for (const args of [[], ['auth', 'login']]) {
    const { stdout } = await cli([...args, '--help'])
    assert.match(stdout.replace(/\s+/g, ' '), fileWarning)
  }
  const { stdout } = await cli([...logout, '--help'])
  assert.match(stdout, /browser/i)
  assert.match(stdout, /--revoke.*supplied/i)
})

test('file login warns in JSON and human output, including replacement', posix, async (t) => {
  const { login } = await workspace(t)
  const { meta } = await login(['--store', 'file'])
  assert.match(meta.warning, fileWarning)
  const { stdout } = await login(['--replace', '--profile', 'default', '--human'])
  assert.match(stdout, fileWarning)
})

test('profiles with owner-only permissions remain readable', posix, async (t) => {
  const { login, run, profiles } = await workspace(t)
  await login(['--store', 'file'])
  for (const mode of [0o400, 0o700]) {
    await chmod(profiles, mode)
    await run(['auth', 'status'])
  }
  await run(['auth', 'switch', 'default'])
  assert.equal((await lstat(profiles)).mode & 0o777, 0o600)
})

for (const problem of ['symlink', 'mode', 'owner']) {
  test(
    'file store refuses ' + problem + ' on profiles.json before login and on read',
    posix,
    async (t) => {
      const { login, dir, calls, run } = await workspace(t)
      await login(['--store', 'file'])
      const path = join(dir, 'profiles.json')
      let env = {}
      if (problem === 'mode') await chmod(path, 0o640)
      if (problem === 'symlink') {
        await rename(path, path + '.real')
        await symlink(path + '.real', path)
      }
      if (problem === 'owner')
        env = hook(`
        import fs from 'node:fs/promises'
        import { syncBuiltinESMExports } from 'node:module'
        const original = fs.lstat
        fs.lstat = async (path, ...args) => {
          const stat = await original(path, ...args)
          if (path.endsWith('profiles.json')) stat.uid++
          return stat
        }
        syncBuiltinESMExports()
      `)
      const options = { env, code: 1 }
      for (const result of [
        await run(['auth', 'status'], options),
        await login(['--store', 'file', '--profile', 'other'], options),
      ])
        assert.equal(result.error.code, 'invalid_config')
      assert.equal(calls.length, 1)
    }
  )
}

test('file login refuses a shared directory before sending a key', posix, async (t) => {
  const { dir, login, calls } = await workspace(t)
  await mkdir(dir, { recursive: true })
  await chmod(dir, 0o755)
  assert.equal((await login(['--store', 'file'], { code: 1 })).error.code, 'unsafe_config')
  assert.deepEqual(calls, [])
})

test('Windows refuses file login without user-only access controls', async (t) => {
  const { login, calls } = await workspace(t)
  const env = hook("Object.defineProperty(process, 'platform', { value: 'win32' })")
  const { error } = await login(['--store', 'file'], { env, code: 3 })
  assert.match(error.message, /Windows.*current user/)
  assert.deepEqual(calls, [])
})

const interruptSave = hook(`
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    const { rename } = fs
    fs.rename = async (from, to) => {
      if (to.endsWith('profiles.json')) process.kill(process.pid, 'SIGKILL')
      return rename(from, to)
    }
    syncBuiltinESMExports()
  `)

test(
  'interrupted file logout leaves a usable profile and a lock for manual removal',
  posix,
  async (t) => {
    const { dir, profiles, login, run, calls } = await workspace(t)
    await login(['--store', 'file'])
    await assert.rejects(run(logout, { env: interruptSave }), /CLI received SIGKILL/)
    await run(['auth', 'status', '--json'])
    assert.equal(calls.at(-1).headers.authorization, 'Bearer ' + key)
    const lock = profiles + '.lock'
    assert.ok((await lstat(lock)).isFile())
    assert.equal((await run(logout, { code: 1 })).error.code, 'config_busy')
    await unlink(lock)
    await writeFile(profiles + '.backup', 'keep')
    await login(['--profile', 'default', '--replace'], { input: 'qb_SYNTHETIC_NEW' })
    assert.deepEqual((await readdir(dir)).sort(), ['profiles.json', 'profiles.json.backup'])
    await run(['auth', 'status'])
    assert.equal(calls.at(-1).headers.authorization, 'Bearer qb_SYNTHETIC_NEW')
  }
)

test(
  'a killed replacement leaves no key in a stale temporary file after recovery',
  posix,
  async (t) => {
    const { dir, login, run, profiles } = await workspace(t)
    await login(['--store', 'file'])
    await assert.rejects(
      login(['--profile', 'default', '--replace'], {
        env: interruptSave,
        input: 'qb_SYNTHETIC_NEW',
      }),
      /CLI received SIGKILL/
    )
    await unlink(profiles + '.lock')
    await run(['auth', 'switch', 'default'])
    assert.deepEqual(await readdir(dir), ['profiles.json'])
    assert.ok(!(await readFile(join(dir, 'profiles.json'), 'utf8')).includes('qb_SYNTHETIC_NEW'))
  }
)

for (const path of ['quackback', 'profiles.json'])
  test('file login checks write access to ' + path + ' before sending a key', posix, async (t) => {
    const { login, calls } = await workspace(t)
    await login(['--store', 'file'])
    const env = hook(`
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    const { access } = fs
    fs.access = async (path, mode) => {
      if (path.endsWith('${path}') && mode & fs.constants.W_OK) throw new Error('read only')
      return access(path, mode)
    }
    syncBuiltinESMExports()
  `)
    const { error } = await login(['--profile', 'other', '--store', 'file'], { env, code: 1 })
    assert.equal(error.code, 'profile_save_failed')
    assert.equal(calls.length, 1)
  })

test('a save cannot make profiles.json too large to read', posix, async (t) => {
  const { login, profiles, origin, dir, me } = await workspace(t)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const entries = Array.from({ length: 6000 }, (_, i) => ({
    name: 'saved-' + i,
    workspaceId: me.workspaceId,
    origin,
    handle: 'item-' + i,
  }))
  const before = JSON.stringify({ version: 1, active: null, profiles: entries })
  await writeFile(profiles, before, { mode: 0o600 })
  const { error } = await login(['--store', 'file'], { code: 1 })
  assert.equal(error.code, 'profile_save_failed')
  assert.equal(await readFile(profiles, 'utf8'), before)
})

for (const source of ['stdin', 'prompt', 'legacy']) {
  test('logout keeps a ' + source + ' key working on the server', posix, async (t) => {
    const { login, run, profiles, calls, origin } = await workspace(t, (_, send) =>
      send({ data: { revoked: true } })
    )
    if (source === 'prompt') {
      const env = hook(`
        for (const stream of [process.stdin, process.stdout, process.stderr])
          Object.defineProperty(stream, 'isTTY', { value: true })
        process.stdin.setRawMode = () => {}
      `)
      await run(['auth', 'login', '--url', origin, '--store', 'file', '--human'], {
        env,
        input: key + '\n',
      })
    } else await login(['--store', 'file'])
    if (source === 'legacy') {
      const state = JSON.parse(await readFile(profiles, 'utf8'))
      delete state.profiles[0].issued
      await writeFile(profiles, JSON.stringify(state))
    }
    const { data } = await run(logout)
    assert.equal(data.revoked, false)
    assert.match(data.message, /still works.*--revoke/i)
    assert.equal(calls.length, 1)
    assert.doesNotMatch(await readFile(profiles, 'utf8'), /qb_SYNTHETIC/)
    assert.deepEqual((await run(['auth', 'list'])).data, [])
  })
}

test('logout rejects --revoke with --local-only before removing anything', posix, async (t) => {
  const { login, run, calls } = await workspace(t)
  await login(['--store', 'file'])
  const { error } = await run([...revoke, '--local-only'], { code: 2 })
  assert.match(error.message, /--revoke.*--local-only/)
  assert.equal(calls.length, 1)
  assert.equal((await run(['auth', 'list'])).data.length, 1)
})

for (const status of [200, 401, 404, 405, 406]) {
  test('logout contacts the server before removing the profile on ' + status, linux, async (t) => {
    const { calls, login, run, profiles } = await workspace(t, async ({ url }, send) => {
      assert.equal(JSON.parse(await readFile(profiles, 'utf8')).profiles.length, 1)
      // An older server describes its own operations.
      if (url.pathname === '/api/v1/openapi/json')
        return send({
          openapi: '3.1.0',
          info: { title: 'Quackback API', version: '0.18.0' },
          paths: { '/me': { get: {} } },
        })
      send(status === 200 ? { data: { revoked: true } } : { error: { message: key } }, status)
    })
    await login()
    const { data } = await run(revoke)
    assert.equal(calls.length, status >= 404 ? 4 : 3)
    assert.equal(calls[1].url.pathname, '/api/v1/me')
    assert.equal(calls[2].url.pathname, '/api/v1/me/key')
    assert.equal(calls[2].method, 'DELETE')
    assert.equal(calls[2].headers.authorization, 'Bearer ' + key)
    assert.equal(calls[2].body, null)
    assert.equal(data.revoked, status === 200)
    if (status === 401)
      assert.match(
        data.message,
        /server rejected this key.*revocation could not be confirmed.*personal API keys in workspace settings/i
      )
    if (status >= 404) {
      assert.equal(calls[3].url.pathname, '/api/v1/openapi/json')
      assert.equal(calls[3].headers.authorization, undefined)
      assert.match(data.message, /still works.*settings/i)
    }
    assert.deepEqual((await run(['auth', 'list'])).data, [])
  })
}

for (const failure of ['disconnect', 403, 503, 'unconfirmed']) {
  test(
    'logout keeps the local key on ' + failure + ' and offers both next steps',
    linux,
    async (t) => {
      const { login, run, calls } = await workspace(t, (_, send, res) => {
        if (failure === 'disconnect') return res.destroy()
        if (failure === 'unconfirmed') return send({ data: { revoked: false } })
        send({ error: { code: key, message: key, requestId: key } }, failure)
      })
      await login()
      const { error } = await run(revoke, { code: 1 })
      assert.match(error.message, /kept.*local/i)
      assert.match(error.hint, /auth logout.*--revoke.*--local-only/)
      assert.equal(calls.length, 3)
      await run(['auth', 'status'])
      assert.equal(calls.at(-1).headers.authorization, 'Bearer ' + key)
      const { stdout } = await run([...logout, '--local-only', '--human'])
      assert.match(stdout, /still works.*settings/i)
      assert.equal(calls.length, 4)
      assert.deepEqual((await run(['auth', 'list'])).data, [])
    }
  )
}

test(
  'logout never sends environment credentials and handles each saved profile separately',
  posix,
  async (t) => {
    const { env, calls, login, run } = await workspace(t, ({ headers }, send) => {
      if (headers.authorization === 'Bearer ' + key) return send({}, 503)
      send({ data: { revoked: true } })
    })
    for (const name of ['one', 'two'])
      await login(['--store', 'file', '--profile', name], {
        input: name === 'one' ? key : 'qb_SYNTHETIC_TWO',
      })
    for (const args of [logout, [...logout, '--all']]) {
      const result = await run(args, { env, code: 2 })
      assert.ok(!JSON.stringify(result).includes(env.QUACKBACK_API_KEY))
    }
    await run([...logout, '--all', '--profile', 'one'], { code: 2 })
    assert.equal(calls.length, 2)
    const { data, error } = await run([...revoke, '--all'], { code: 1 })
    assert.ok(error)
    assert.deepEqual(
      data.map((p) => [p.profile, p.removed]),
      [
        ['one', false],
        ['two', true],
      ]
    )
    assert.match(data[0].error.hint, /--local-only/)
    assert.deepEqual(
      calls.filter((c) => c.method === 'DELETE').map((c) => c.headers.authorization),
      ['Bearer ' + key, 'Bearer qb_SYNTHETIC_TWO']
    )
    assert.deepEqual(
      (await run(['auth', 'list'])).data.map((p) => p.name),
      ['one']
    )
    const result = await run([...logout, '--all', '--local-only'])
    assert.equal(result.data[0].revoked, false)
    assert.equal(calls.length, 6)
    assert.deepEqual((await run(['auth', 'list'])).data, [])
  }
)

test('a workspace cannot echo the key in login output or profile metadata', linux, async (t) => {
  const { me, login } = await workspace(t)
  me.workspaceName = 'Example ' + key
  assert.equal((await login([], { code: 1 })).error.code, 'invalid_response')
})

test(
  'a permission change between checking and opening the credentials stops the read',
  posix,
  async (t) => {
    const { login, run, calls } = await workspace(t)
    await login(['--store', 'file'])
    const env = hook(`
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    const original = fs.open
    fs.open = async (path, ...args) => {
      if (path.endsWith('profiles.json')) await fs.chmod(path, 0o644)
      return original(path, ...args)
    }
    syncBuiltinESMExports()
  `)
    const { error } = await run(['auth', 'status'], { env, code: 1 })
    assert.equal(error.code, 'invalid_config')
    assert.equal(calls.length, 1)
  }
)

test('logout reports confirmed revocation even when keyring cleanup fails', linux, async (t) => {
  const { run, login, calls } = await workspace(t, (_, send) => send({ data: { revoked: true } }))
  await login()
  const env = { ...keyring, TEST_PROFILE_FAILURE: 'clear' }
  const { error } = await run(revoke, { env, code: 3 })
  assert.match(error.message, /Revoked the server key.*local/i)
  assert.match(error.hint, /[Uu]nlock/)
  assert.equal(calls.length, 3)
  assert.equal((await run(['auth', 'list'])).data.length, 1)
})

test('logout leaves a replacement made during revocation intact', posix, async (t) => {
  const { login, run, calls } = await workspace(t, async (_, send) => {
    await login(['--profile', 'default', '--replace'], { input: 'qb_SYNTHETIC_NEW' })
    send({ data: { revoked: true } })
  })
  await login(['--store', 'file'])
  const { error } = await run(revoke, { code: 1 })
  assert.equal(error.code, 'config_busy')
  assert.match(error.message, /Revoked the server key.*profile changed/i)
  await run(['auth', 'status'])
  assert.equal(calls.at(-1).headers.authorization, 'Bearer qb_SYNTHETIC_NEW')
})

test('logout handles a rejected key during workspace verification', posix, async (t) => {
  const { login, run, me, calls } = await workspace(t, (_, send) => send({}, 401))
  await login(['--store', 'file'])
  me.status = 401
  const { data } = await run(revoke)
  assert.equal(data.revoked, false)
  assert.match(data.message, /server rejected this key.*personal API keys in workspace settings/i)
  assert.deepEqual((await run(['auth', 'list'])).data, [])
  assert.ok(calls.every((c) => c.method === 'GET'))
})

test('logout keeps the key when the origin serves another workspace', posix, async (t) => {
  const { login, run, me, calls, profiles } = await workspace(t, (_, send) =>
    send({ data: { revoked: true } })
  )
  await login(['--store', 'file'])
  me.workspaceId = 'workspace_' + '0'.repeat(26)
  const { error } = await run(revoke, { code: 1 })
  assert.equal(error.code, 'wrong_workspace')
  assert.match(error.hint, /--local-only/)
  assert.equal(JSON.parse(await readFile(profiles, 'utf8')).profiles[0].key, key)
  await run([...logout, '--local-only'])
  assert.ok(calls.every((c) => c.method === 'GET'))
})

test('a silent keyring failure keeps the profile unless logout is local only', linux, async (t) => {
  const { login, run, calls } = await workspace(t)
  const env = { ...keyring, TEST_MISSING_ITEM: 'yes' }
  await login()
  for (const args of [logout, revoke]) {
    const { error } = await run(args, { env, code: 3 })
    assert.equal(error.code, 'keychain_unavailable')
    assert.match(error.hint, /--local-only --profile default/)
    assert.equal((await run(['auth', 'list'])).data.length, 1)
  }
  const { data } = await run([...logout, '--local-only'], { env })
  assert.equal(data.revoked, false)
  assert.match(data.message, /key may still be in the keyring/i)
  assert.deepEqual((await run(['auth', 'list'])).data, [])
  assert.equal(calls.length, 1)
})

test('local logout warns if the keyring cannot clear the key', linux, async (t) => {
  const { login, run } = await workspace(t)
  await login()
  const env = { ...keyring, TEST_PROFILE_FAILURE: 'clear' }
  const { stdout } = await run([...logout, '--local-only', '--human'], { env })
  assert.match(stdout, /key may still be in the keyring/i)
  assert.deepEqual((await run(['auth', 'list'])).data, [])
})

test(
  'profile updates leave existing locks alone and explain how to remove old ones',
  posix,
  async (t) => {
    const { login, run, profiles } = await workspace(t)
    await login(['--store', 'file'])
    const lock = profiles + '.lock'
    await writeFile(lock, String(process.pid))
    const fresh = await run(logout, { code: 1 })
    assert.equal(fresh.error.code, 'config_busy')
    assert.doesNotMatch(fresh.error.hint ?? '', /delete/i)
    const old = new Date(Date.now() - 121000)
    await utimes(lock, old, old)
    const { error } = await run(logout, { code: 1 })
    assert.equal(error.code, 'config_busy')
    assert.match(error.hint, /interrupted.*delete/i)
    assert.ok(error.hint.includes(lock))
    assert.equal(await readFile(lock, 'utf8'), String(process.pid))
    await writeFile(lock, '2147483647')
    assert.equal((await run(logout, { code: 1 })).error.code, 'config_busy')
    assert.equal((await run(['auth', 'list'])).data.length, 1)
  }
)
