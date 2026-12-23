// Child-process test adapter for interactive login. The real client still runs
// discovery, approval, identity verification and filesystem profile writes.
import { strict as assert } from 'node:assert'
import processTools from 'node:child_process'
import { EventEmitter } from 'node:events'
import files from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import prompts from 'node:readline/promises'

const origin = process.env.LOGIN_TEST_ORIGIN
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
const answers = JSON.parse(process.env.LOGIN_TEST_ANSWERS)
const request = globalThis.fetch
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input)
  assert.equal(url.origin, origin)
  assert.equal(options.redirect, 'manual')
  return request(input, options)
}

for (const stream of [process.stdin, process.stdout, process.stderr])
  Object.defineProperty(stream, 'isTTY', { value: true })
prompts.createInterface = () =>
  Object.assign(new EventEmitter(), {
    async question(message) {
      process.stderr.write(message + '\n')
      assert.ok(answers.length, 'Unexpected prompt')
      return answers.shift()
    },
    close() {},
  })

// No desktop process, browser or real credential store is used.
const access = files.access
files.access = async (path, mode) => {
  if (path !== '/usr/bin/secret-tool') return access(path, mode)
}
processTools.spawn = () => assert.fail('Unexpected browser launch')
processTools.execFile = (program, args, options, callback) => {
  assert.equal(program, '/usr/bin/secret-tool')
  const clear = args[0] === 'clear' && process.env.LOGIN_TEST_REPLACE === 'yes'
  if (!clear) assert.equal(args[0], 'store')
  const stdin = new EventEmitter()
  stdin.end = (input) => {
    assert.equal(input, clear ? undefined : 'qb_SYNTHETIC_LOGIN')
    process.stderr.write(
      clear ? 'Test keyring cleared one item\n' : 'Test keyring saved one item\n'
    )
    callback(null, '')
  }
  return { stdin }
}
syncBuiltinESMExports()
