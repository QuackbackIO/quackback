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
const fileWarning = /credentials\.json.*plain text.*anyone who can read it can use (the|your) key/i

async function workspace(t, reply) {
  const { cli, cwd } = await sandbox(t)
  const dir = join(cwd, 'config', 'quackback')
  const profiles = join(dir, 'profiles.json')
  const credentials = join(dir, 'credentials.json')
  const me = {
    workspaceId: id('workspace'),
    principalId: id('principal'),
    scopePrincipalId: null,
    keyKind: 'personal',
    scopes: ['read:feedback'],
    capabilities: {},
  }
  const server = await mock(t, (call, send, response) => {
    if (call.url.pathname === '/api/v1/me') return send({ data: me })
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
  return { ...server, run, login, dir, profiles, credentials, me }
}

test(
  'file login, selection and replacement keep keys private and bound to the original origin',
  posix,
  async (t) => {
    const { login, run, dir, credentials, profiles, calls } = await workspace(t)
    const env = hook(`
    import fs from 'node:fs/promises'
    import { join } from 'node:path'
    import { syncBuiltinESMExports } from 'node:module'
    import assert from 'node:assert/strict'
    const { open, rename, mkdir } = fs
    process.umask(0)
    fs.mkdir = async (path, opts) => {
      if (path.endsWith('quackback')) assert.equal(opts.mode, 0o700)
      return mkdir(path, opts)
    }
    fs.open = async (path, flags, mode) => {
      if (flags === 'wx') assert.equal(mode, 0o600)
      const file = await open(path, flags, mode)
      if (flags === 'wx') {
        const write = file.writeFile.bind(file)
        file.writeFile = async (data) => {
          if (String(data).includes('qb_SYNTHETIC'))
            assert.ok(path.startsWith(join(process.env.XDG_CONFIG_HOME, 'quackback', 'credentials.json.')))
          return write(data)
        }
      }
      return file
    }
    fs.rename = async (from, to) => {
      if (to.endsWith('credentials.json')) {
        assert.ok(from.startsWith(to + '.'))
        assert.equal((await fs.lstat(from)).mode & 0o777, 0o600)
      } else assert.doesNotMatch(await fs.readFile(from, 'utf8'), /qb_SYNTHETIC/)
      return rename(from, to)
    }
    syncBuiltinESMExports()
  `)
    const profile = ['--profile', 'lab']
    const result = await login([...profile, '--store', 'file'], { env })
    assert.equal(result.data.store, 'file')
    assert.equal((await lstat(dir)).mode & 0o777, 0o700)
    assert.deepEqual(Object.values(JSON.parse(await readFile(credentials, 'utf8'))), [key])
    assert.deepEqual((await readdir(dir)).sort(), ['credentials.json', 'profiles.json'])
    const previous = await open(credentials)
    t.after(() => previous.close())
    const before = await previous.stat()
    assert.equal(before.mode & 0o777, 0o600)
    for (const args of [['auth', 'list'], ['auth', 'status'], ['doctor']]) {
      const { data } = await run(args)
      assert.equal((Array.isArray(data) ? data[0] : data).store, 'file')
      assert.match((await run([...args, '--human'])).stdout, /\bfile\b/)
    }
    await login([...profile, '--replace'], { env, input: 'qb_SYNTHETIC_NEW' })
    assert.notEqual((await lstat(credentials)).ino, before.ino)
    await run(['auth', 'status'])
    assert.equal(calls.at(-1).headers.authorization, 'Bearer qb_SYNTHETIC_NEW')
    assert.deepEqual(Object.values(JSON.parse(await readFile(credentials, 'utf8'))), [
      'qb_SYNTHETIC_NEW',
    ])
    assert.deepEqual((await readdir(dir)).sort(), ['credentials.json', 'profiles.json'])
    assert.doesNotMatch(await readFile(profiles, 'utf8'), /qb_SYNTHETIC/)
    const state = JSON.parse(await readFile(profiles, 'utf8'))
    assert.equal(state.profiles[0].store, 'file')
    const other = await mock(t, (_, send) => send({}, 401))
    state.profiles[0].origin = other.origin
    await writeFile(profiles, JSON.stringify(state))
    const denied = await run(['auth', 'status'], { code: 3 })
    assert.equal(denied.error.code, 'file_store_unavailable')
    assert.equal(other.calls.length, 0)
  }
)

test('an explicit replace can move legacy keyring profiles to file and back', linux, async (t) => {
  const { login, run, profiles } = await workspace(t)
  const profile = ['--profile', 'lab']
  await login(profile)
  const state = JSON.parse(await readFile(profiles, 'utf8'))
  assert.equal(state.profiles[0].store, 'keyring')
  delete state.profiles[0].store
  await writeFile(profiles, JSON.stringify(state))
  assert.equal((await run(['auth', 'list'])).data[0].store, 'keyring')
  for (const store of ['file', 'keyring']) {
    await login([...profile, '--replace', '--store', store])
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

for (const problem of ['symlink', 'mode', 'owner']) {
  test(
    'file store refuses ' + problem + ' on credentials.json before login and on read',
    posix,
    async (t) => {
      const { login, dir, calls, run } = await workspace(t)
      await login(['--store', 'file'])
      const path = join(dir, 'credentials.json')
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
          if (path.endsWith('credentials.json')) stat.uid++
          return stat
        }
        syncBuiltinESMExports()
      `)
      const options = { env, code: 3 }
      for (const result of [
        await run(['auth', 'status'], options),
        await login(['--store', 'file', '--profile', 'other'], options),
      ])
        assert.equal(result.error.code, 'file_store_unavailable')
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

test(
  'a failed atomic credential replacement preserves the old login and cleans up',
  posix,
  async (t) => {
    const { dir, login, run, calls } = await workspace(t)
    await login(['--store', 'file'])
    const before = await readdir(dir)
    const env = hook(`
    import fs from 'node:fs/promises'
    import { syncBuiltinESMExports } from 'node:module'
    const { rename } = fs
    let count = 0
    fs.rename = async (from, to) => {
      if (to.endsWith('credentials.json') && ++count === 3) throw new Error('disk full')
      return rename(from, to)
    }
    syncBuiltinESMExports()
  `)
    await login(['--profile', 'default', '--replace'], { env, input: 'qb_SYNTHETIC_NEW', code: 3 })
    assert.deepEqual(await readdir(dir), before)
    await run(['auth', 'status'])
    assert.equal(calls.at(-1).headers.authorization, 'Bearer ' + key)
  }
)

for (const source of ['stdin', 'prompt', 'legacy']) {
  test('logout keeps a ' + source + ' key working on the server', posix, async (t) => {
    const { login, run, profiles, credentials, calls, origin } = await workspace(t, (_, send) =>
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
    assert.deepEqual(JSON.parse(await readFile(credentials, 'utf8')), {})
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
    const { calls, login, run, profiles } = await workspace(t, async (_, send) => {
      assert.equal(JSON.parse(await readFile(profiles, 'utf8')).profiles.length, 1)
      send(status === 200 ? { data: { revoked: true } } : { error: { message: key } }, status)
    })
    await login()
    const { data } = await run(revoke)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].url.pathname, '/api/v1/me/key')
    assert.equal(calls[1].method, 'DELETE')
    assert.equal(calls[1].headers.authorization, 'Bearer ' + key)
    assert.equal(calls[1].body, null)
    assert.equal(data.revoked, status === 200 || status === 401)
    if (status === 401) assert.match(data.message, /already/)
    if (status >= 404) assert.match(data.message, /still works.*settings/i)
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
      assert.equal(calls.length, 2)
      await run(['auth', 'status'])
      assert.equal(calls.at(-1).headers.authorization, 'Bearer ' + key)
      const { stdout } = await run([...logout, '--local-only', '--human'])
      assert.match(stdout, /still works.*settings/i)
      assert.equal(calls.length, 3)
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
      calls.slice(2).map((c) => c.headers.authorization),
      ['Bearer ' + key, 'Bearer qb_SYNTHETIC_TWO']
    )
    assert.deepEqual(
      (await run(['auth', 'list'])).data.map((p) => p.name),
      ['one']
    )
    const result = await run([...logout, '--all', '--local-only'])
    assert.equal(result.data[0].revoked, false)
    assert.equal(calls.length, 4)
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
      if (path.endsWith('credentials.json')) await fs.chmod(path, 0o644)
      return original(path, ...args)
    }
    syncBuiltinESMExports()
  `)
    const { error } = await run(['auth', 'status'], { env, code: 3 })
    assert.equal(error.code, 'file_store_unavailable')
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
  assert.equal(calls.length, 2)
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

test('the file probe refuses unrecognized entries without copying them', posix, async (t) => {
  const { calls, login, credentials } = await workspace(t)
  await login(['--store', 'file'])
  const malformed = JSON.stringify({ unknown: key })
  await writeFile(credentials, malformed)
  const { error } = await login(['--profile', 'other', '--store', 'file'], { code: 3 })
  assert.equal(error.code, 'file_store_unavailable')
  assert.equal(await readFile(credentials, 'utf8'), malformed)
  assert.equal(calls.length, 1)
})
