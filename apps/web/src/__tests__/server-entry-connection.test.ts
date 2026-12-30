// @vitest-environment node
import { spawn } from 'node:child_process'
import { Agent, request } from 'node:http'
import { createInterface } from 'node:readline'
import { expect, it } from 'vitest'

const start = `
  import entry from './src/server.ts'
  const { serve } = await import(Bun.resolveSync('srvx/bun', require.resolve('nitro')))
  const server = serve({ fetch: entry.fetch, hostname: '127.0.0.1', port: 0, silent: true })
  process.stdout.write(server.url + '\\n')
`

function post(origin: string, agent: Agent, connection: string) {
  return new Promise<{ connection?: string; reused: boolean }>((resolve, reject) => {
    // Start normalizes a doubled slash with a 308 before it needs the built route manifest.
    const req = request(
      origin,
      { path: '//probe', method: 'POST', agent, headers: { connection } },
      (res) => {
        res.on('error', reject)
        res.on('end', () => {
          if (res.statusCode !== 308) {
            return reject(new Error(`Unexpected status ${res.statusCode}`))
          }
          resolve({ connection: res.headers.connection, reused: req.reusedSocket })
        })
        res.resume()
      }
    )
    req.on('error', reject)
    req.end()
  })
}

it('keeps a pooling client from reusing the socket after Connection: close', async () => {
  const server = spawn('bun', ['--no-env-file', '-e', start], {
    cwd: new URL('../../', import.meta.url),
    env: { ...process.env, QUACKBACK_BUILD: '1', LOG_LEVEL: 'silent' },
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: 50_000,
    killSignal: 'SIGKILL',
  })
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  try {
    const lines = createInterface({ input: server.stdout })
    const line = await lines[Symbol.asyncIterator]().next()
    if (line.done) throw new Error('Bun exited before listening')
    const origin = line.value
    await post(origin, agent, 'keep-alive')
    const closing = await post(origin, agent, 'close')
    const next = await post(origin, agent, 'keep-alive')
    expect(closing.reused).toBe(true)
    expect(closing.connection).toBe('close')
    expect(next.reused).toBe(false)
  } finally {
    agent.destroy()
    server.kill()
  }
}, 60_000)
