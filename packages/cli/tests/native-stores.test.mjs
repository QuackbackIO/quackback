import assert from 'node:assert/strict'
import processes from 'node:child_process'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { sandbox } from './helpers.mjs'
import { id } from './operation-inputs.mjs'

const fake = fileURLToPath(new URL('./credential-helper.mjs', import.meta.url))
const native = process.env.QB_TEST_NATIVE_STORE === '1'
if (native) assert.ok(['win32', 'darwin'].includes(process.platform))
const hostile = '-qb_PRIVATE_\'"\\`$(exit);&|<>%!${HOME}#=+/'
const replacement = 'qb_REPLACEMENT_' + 'x'.repeat(2000)
const credentials = { origin: 'https://team.example', workspaceId: id('workspace'), key: hostile }
const unavailable = { code: 'keychain_unavailable', exit: 3 }
const encoded = (key) => Buffer.from(key).toString('base64')

async function fixture(t, platform, root = 'C:\\Windows') {
  let profiles
  t.after(async () => {
    if (native && profiles) await profiles.forget('team', undefined, true).catch(() => {})
  })
  const { cwd, file } = await sandbox(t)
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../src/api/profiles.ts', import.meta.url))],
    define: native
      ? {}
      : {
          'process.platform': JSON.stringify(platform),
          'process.env.SystemRoot': JSON.stringify(root),
        },
    platform: 'node',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const { Profiles } = await import(
    pathToFileURL(await file('profiles.mjs', bundle.outputFiles[0].contents))
  )
  const dir = join(cwd, 'saved')
  profiles = new Profiles(dir)
  const calls = []
  const exec = processes.execFile
  processes.execFile = (program, args, options, callback) => {
    const child = native
      ? exec(program, args, options, callback)
      : exec(process.execPath, [fake, program, ...args], { ...options, cwd }, callback)
    calls.push({ program, argv: child.spawnargs, env: options.env, timeout: options.timeout })
    return child
  }
  syncBuiltinESMExports()
  t.after(() => {
    processes.execFile = exec
    syncBuiltinESMExports()
  })
  return {
    profiles,
    cwd,
    dir,
    file,
    calls,
    records: async () =>
      (await readFile(join(cwd, 'calls'), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
  }
}

for (const platform of native ? [process.platform] : ['darwin', 'win32']) {
  test(
    platform + ' checks the store and binds each saved key to its origin and handle',
    async (t) => {
      const { profiles, cwd, dir, calls, records } = await fixture(t, platform)
      await profiles.checkStore('keyring')
      assert.ok(calls.length >= 2)
      if (platform === 'win32') assert.deepEqual(await readdir(dir), [])
      await profiles.saveLogin('team', credentials)
      const first = await profiles.selected()
      assert.equal(first.store, 'keyring')
      const store = profiles.keyring
      assert.ok((await store.get(first)) === hostile)
      for (const change of [{ origin: 'https://other.example' }, { handle: 'other' }])
        await assert.rejects(store.get({ ...first, ...change }), unavailable)
      const files = await readdir(dir)
      for (const name of files) {
        const body = await readFile(join(dir, name), 'utf8')
        assert.ok(!body.includes(hostile) && !body.includes(encoded(hostile)))
      }
      assert.equal(files.length, platform === 'win32' ? 2 : 1)
      const blob = files.find((name) => name !== 'profiles.json')
      const original = blob && (await readFile(join(dir, blob)))
      const saved = await profiles.saveLogin('team', { ...credentials, key: replacement }, first)
      assert.equal(saved.cleanupFailed, false)
      const next = await profiles.selected()
      assert.notEqual(next.handle, first.handle)
      await assert.rejects(store.get(first), unavailable)
      assert.ok((await store.get(next)) === replacement)
      if (blob) {
        const current = (await readdir(dir)).find((name) => name !== 'profiles.json')
        assert.notEqual(current, blob)
        await writeFile(join(dir, current), original)
        await assert.rejects(store.get(next), unavailable)
      }
      await store.delete(next)
      await profiles.forget('team')
      await assert.rejects(store.get(next), unavailable)
      assert.deepEqual(await readdir(dir), ['profiles.json'])

      for (const { program, argv, env, timeout } of calls) {
        assert.ok(timeout > 0 && timeout <= 20000)
        assert.ok(env && !env.QUACKBACK_API_KEY && !env.PATH)
        for (const key of [hostile, replacement]) {
          const visible = [...argv, ...Object.values(env)].join(' ')
          assert.ok(!visible.includes(key) && !visible.includes(encoded(key).slice(0, 32)))
        }
        if (platform === 'darwin') {
          assert.equal(program, '/usr/bin/security')
          assert.ok(!argv.includes('-A'))
        } else {
          assert.equal(
            program.toLowerCase(),
            'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'.toLowerCase()
          )
          assert.ok(argv.includes('-NoProfile') && argv.includes('-NonInteractive'))
          assert.match(argv.at(-1), /System\.Security\.Cryptography\.ProtectedData/)
          assert.match(argv.at(-1), /CurrentUser/)
        }
      }
      if (!native) {
        const inputs = await records()
        if (platform === 'darwin') {
          assert.ok(
            inputs.some(({ args, input }) => args[0] === '-i' && input.includes(encoded(hostile)))
          )
          assert.ok(inputs.every(({ input }) => !input.includes(hostile)))
          assert.deepEqual((await readdir(cwd)).sort(), ['calls', 'profiles.mjs', 'saved'])
        } else assert.ok(inputs.some(({ input }) => input === hostile))
      }
    }
  )

  if (!native)
    test(platform + ' hides helper diagnostics and refuses a failed store check', async (t) => {
      const { profiles, file, calls } = await fixture(t, platform)
      await file('denied', '')
      await assert.rejects(profiles.checkStore('keyring'), unavailable)
      assert.ok(calls.length > 0)
      await assert.rejects(profiles.saveLogin('team', credentials), (error) => {
        assert.match(error.message, /denied/)
        const text = error.stack + JSON.stringify(error)
        return (
          error.code === unavailable.code &&
          !text.includes(hostile) &&
          !text.includes(encoded(hostile))
        )
      })
      assert.deepEqual((await profiles.read()).profiles, [])
    })
}

if (!native)
  test('a damaged Keychain item is a store error, with no credential in the error', async (t) => {
    const { profiles, file } = await fixture(t, 'darwin')
    await profiles.saveLogin('team', credentials)
    await file('corrupt', '')
    await assert.rejects(profiles.client(), unavailable)
  })

if (!native)
  test('an unexpected Windows system root cannot redirect the helper', async (t) => {
    const { profiles, calls } = await fixture(t, 'win32', 'C:\\Users\\Test')
    await assert.rejects(profiles.checkStore('keyring'), unavailable)
    assert.equal(calls.length, 0)
  })
