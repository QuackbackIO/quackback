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
processes.execFile = (file, [action], _, done) => {
  assert.equal(file, '/usr/bin/secret-tool')
  assert.ok(['store', 'lookup', 'clear'].includes(action))
  const stdin = new EventEmitter()
  stdin.end = (input) => {
    if (action === 'store')
      assert.ok(['qb_SYNTHETIC_LOGIN', 'qb_' + 'a'.repeat(48)].includes(input))
    if (process.env.TEST_PROFILE_FAILURE === action) return done(new Error('Test keyring error'))
    done(null, action === 'lookup' ? 'qb_SYNTHETIC_LOGIN' : '')
  }
  return { stdin }
}
if (process.env.TEST_LOGIN_TERMINAL)
  for (const stream of [process.stdin, process.stdout, process.stderr])
    Object.defineProperty(stream, 'isTTY', { value: true })
syncBuiltinESMExports()
