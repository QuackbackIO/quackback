import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { createServer } from 'node:http'

const executable =
  process.env.QB_TEST_BINARY || fileURLToPath(new URL('../dist/quackback.js', import.meta.url))

const cliTimeoutMs = 15_000

export async function sandbox(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'quackback-test-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  async function file(path, content) {
    const name = join(cwd, path)
    await mkdir(dirname(name), { recursive: true })
    await writeFile(name, content)
    return name
  }
  async function cli(args, { env = {}, input = '', code = 0, raw = false } = {}) {
    const started = performance.now()
    const child = spawn(process.execPath, [executable, ...args], {
      cwd,
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        TMPDIR: cwd,
        TEMP: cwd,
        TMP: cwd,
        USERPROFILE: cwd,
        XDG_CONFIG_HOME: join(cwd, 'config'),
        SystemRoot: process.env.SystemRoot,
        ...env,
      },
      timeout: cliTimeoutMs,
    })
    let stdout = '',
      stderr = ''
    child.stdout.setEncoding('utf8').on('data', (data) => {
      stdout += data
    })
    child.stderr.setEncoding('utf8').on('data', (data) => {
      stderr += data
    })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    const [exit, signal] = await once(child, 'close')
    if (signal) {
      const elapsed = Math.round(performance.now() - started)
      assert.fail(`CLI received ${signal} after ${elapsed} ms (test timeout ${cliTimeoutMs} ms)`)
    }
    assert.equal(
      exit,
      code,
      JSON.stringify({ args, stdout: stdout.slice(0, 1200), stderr: stderr.slice(0, 400) })
    )
    if (
      raw ||
      args.includes('--human') ||
      (!args.includes('--json') && (args.includes('--help') || args.includes('--version')))
    )
      return { stdout, stderr }
    assert.equal(stderr, '')
    assert.equal(stdout.trimEnd().split('\n').length, 1, stdout)
    const result = JSON.parse(stdout)
    assert.equal(result.schemaVersion, 1)
    assert.ok(
      Object.hasOwn(result, 'data') &&
        Object.hasOwn(result, 'error') &&
        Object.hasOwn(result, 'meta')
    )
    return result
  }
  return { cwd, file, cli }
}

export async function mock(t, handler) {
  const calls = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const url = new URL(req.url, 'http://localhost')
    const call = {
      method: req.method,
      url,
      headers: req.headers,
      body:
        req.headers['content-type'] === 'application/octet-stream'
          ? body
          : body.length
            ? JSON.parse(body.toString('utf8'))
            : null,
    }
    calls.push(call)
    const send = (data, status = 200, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
      res.end(JSON.stringify(data))
    }
    await handler(call, send, res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    calls,
    origin,
    env: { QUACKBACK_URL: origin, QUACKBACK_API_KEY: 'qb_TEST_SUPER_SECRET' },
  }
}
