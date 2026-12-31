// Child-process test adapter for interactive login. The real client still runs
// discovery, approval, identity verification and filesystem profile writes.
import { strict as assert } from 'node:assert'
import processTools from 'node:child_process'
import { EventEmitter } from 'node:events'
import files from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import prompts from 'node:readline/promises'

os.hostname = () => 'sample-device.private.test'
const origin = process.env.LOGIN_TEST_ORIGIN
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
const answers = JSON.parse(process.env.LOGIN_TEST_ANSWERS)
const request = globalThis.fetch
globalThis.fetch = (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input)
  assert.equal(url.origin, origin)
  assert.equal(options.redirect, 'manual')
  return request(input, options).then((reply) => {
    if (process.env.LOGIN_TEST_INTERRUPT && reply.status === 502)
      setTimeout(() => process.kill(process.pid, 'SIGINT'), 50)
    return reply
  })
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
const items = new Map()
processTools.execFile = (program, args, options, callback) => {
  assert.equal(program, '/usr/bin/secret-tool')
  assert.doesNotMatch(JSON.stringify([args, options.env]), /qb_SYNTHETIC_LOGIN/)
  const handle = args[args.indexOf('account') + 1]
  const stdin = new EventEmitter()
  stdin.end = (input) => {
    if (args[0] === 'lookup') return callback(null, items.get(handle))
    if (args[0] === 'clear') {
      if (!items.delete(handle)) {
        assert.equal(process.env.LOGIN_TEST_REPLACE, 'yes')
        process.stderr.write('Test keyring cleared one item\n')
      }
    } else {
      assert.equal(args[0], 'store')
      if (input === 'qb_SYNTHETIC_LOGIN') process.stderr.write('Test keyring saved one item\n')
      items.set(handle, input)
    }
    callback(null, '')
  }
  return { stdin }
}
syncBuiltinESMExports()
