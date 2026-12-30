// Subprocess fixture. Exercise the real profile metadata and HTTP paths
// without consulting the test runner's desktop or Secret Service.
import assert from 'node:assert/strict'
import processes from 'node:child_process'
import { EventEmitter } from 'node:events'
import files from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'

const access = files.access
files.access = async (path, mode) => {
  if (path !== '/usr/bin/secret-tool') return access(path, mode)
  if (process.env.TEST_MISSING_STORE) throw new Error('No test keychain')
}
if (process.env.TEST_PROFILE_RENAME_FAILURE)
  files.rename = async () => {
    throw new Error('Simulated profile save failure')
  }
if (process.env.TEST_PROFILE_WRITE_FAILURE) {
  const open = files.open
  files.open = async (path, flags, mode) => {
    if (flags === 'wx' && path.includes('profiles.json.') && !path.endsWith('.lock'))
      throw new Error('Simulated failure writing the temporary file')
    return open(path, flags, mode)
  }
}
const items = new Map()
processes.execFile = (file, args, options, done) => {
  const action = args[0]
  const handle = args[args.indexOf('account') + 1]
  assert.doesNotMatch(JSON.stringify([args, options.env]), /qb_SYNTHETIC_LOGIN/)
  assert.equal(file, '/usr/bin/secret-tool')
  assert.ok(['store', 'lookup', 'clear'].includes(action))
  const stdin = new EventEmitter()
  stdin.end = (input) => {
    if (process.env.TEST_MISSING_ITEM && action !== 'store')
      return done(Object.assign(new Error('No match'), { code: 1 }), '', '')
    const probe = process.env.TEST_STORE_FAILURE
    if (action === probe) return done(new Error('Locked store'))
    if (action === 'lookup' && probe === 'mismatch') return done(null, 'wrong')
    if (action === 'store') {
      if (process.env.TEST_PROFILE_FAILURE === action && input === 'qb_SYNTHETIC_LOGIN')
        return done(new Error('Test keyring error'))
      items.set(handle, input)
    }
    if (!items.has(handle) && process.env.TEST_PROFILE_FAILURE === action)
      return done(new Error('Test keyring error'))
    if (action === 'clear') items.delete(handle)
    done(null, action === 'lookup' ? (items.get(handle) ?? 'qb_SYNTHETIC_LOGIN') : '')
  }
  return { stdin }
}
if (process.env.TEST_LOGIN_TERMINAL)
  for (const stream of [process.stdin, process.stdout, process.stderr])
    Object.defineProperty(stream, 'isTTY', { value: true })
syncBuiltinESMExports()
