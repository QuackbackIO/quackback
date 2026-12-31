import test from 'node:test'
import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { mock, sandbox } from './helpers.mjs'

const executable =
  process.env.QB_TEST_BINARY || fileURLToPath(new URL('../dist/quackback.js', import.meta.url))

// A downstream program can exit before the CLI writes its result. The command
// must return the same status as when its consumer reads the entire response.
async function earlyClose(t, command, code, env = {}) {
  const { cli, cwd } = await sandbox(t)
  const args = [...command, '--no-input', '--json']
  await cli(args, { env, code })
  const child = spawn(process.execPath, [executable, ...args], {
    cwd,
    env: {
      PATH: process.env.PATH,
      HOME: cwd,
      USERPROFILE: cwd,
      SystemRoot: process.env.SystemRoot,
      ...env,
    },
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.destroy()
  let diagnostic = ''
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    diagnostic += chunk
  })
  const [status, signal] = await once(child, 'close')
  assert.equal(signal, null)
  assert.equal(diagnostic, '')
  assert.equal(status, code)
}

test('an early pipe close stays quiet on success', async (t) => {
  await earlyClose(t, ['commands'], 0)
})

test('an early pipe close preserves usage errors', async (t) => {
  await earlyClose(t, ['posts', 'list', '--limit', '101'], 2)
})

test('an early pipe close preserves an incomplete list status', async (t) => {
  const { env, calls } = await mock(t, (_, send) =>
    send({
      data: [{ id: 'post_01h455vb4pex5vsknk084sn02q', title: 'A longer list' }],
      meta: { pagination: { hasMore: true, cursor: 'next' } },
    })
  )
  await earlyClose(t, ['posts', 'list', '--all', '--max-pages', '1'], 11, env)
  assert.equal(calls.length, 2)
})
