/**
 * The e2e monitor target allowance as the probe client applies it: behind
 * the harness gate, the configured target name may connect to loopback and
 * nowhere else; with the gate closed, or for any other URL or redirect hop,
 * the normal address policy decides.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { probeHttp, type ProbeDeps } from '../probe-client'
import { ProbeLimiter } from '../probe-limiter'

const KEYS = ['E2E_HARNESS', 'BASE_URL', 'QUACKBACK_TENANCY', 'E2E_MONITOR_TARGETS'] as const
const saved: Record<string, string | undefined> = {}

let server: Server
let port = 0
let redirectTo: string | null = null

beforeAll(async () => {
  server = createServer((_req, res) => {
    if (redirectTo) res.writeHead(302, { location: redirectTo }).end()
    else res.writeHead(200).end('ok')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

function gate(open: boolean) {
  for (const key of KEYS) saved[key] = process.env[key]
  delete process.env.QUACKBACK_TENANCY
  process.env.BASE_URL = 'http://acme.localhost:3000'
  process.env.E2E_MONITOR_TARGETS = `monitor-target.localhost:${port}`
  if (open) process.env.E2E_HARNESS = '1'
  else delete process.env.E2E_HARNESS
}
afterEach(() => {
  redirectTo = null
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
})

const deps = (address: string): ProbeDeps => ({
  resolve: async () => [{ address, family: 4 }],
  limiter: new ProbeLimiter({ perProcess: 10, perHost: 10, perAddress: 10 }),
  privateCidrs: [],
  ownAddresses: new Set(),
})
const target = () => `http://monitor-target.localhost:${port}/t/abc`

describe('the e2e monitor target in the probe client', () => {
  it('reaches the target on loopback while the gate is open', async () => {
    gate(true)
    const result = await probeHttp({ url: target() }, deps('127.0.0.1'))
    expect(result).toMatchObject({ outcome: 'up', statusCode: 200 })
  })

  it('refuses loopback for the same name while the gate is closed', async () => {
    gate(false)
    const result = await probeHttp({ url: target() }, deps('127.0.0.1'))
    expect(result).toMatchObject({ outcome: 'down', cause: 'blocked_address' })
  })

  it('refuses the target name when it resolves anywhere but loopback', async () => {
    gate(true)
    const result = await probeHttp({ url: target() }, deps('10.0.0.5'))
    expect(result).toMatchObject({ outcome: 'down', cause: 'blocked_address' })
  })

  it('judges a redirect hop off the target by the normal policy', async () => {
    gate(true)
    redirectTo = `http://127.0.0.1:${port}/elsewhere`
    const result = await probeHttp({ url: target() }, deps('127.0.0.1'))
    expect(result).toMatchObject({ outcome: 'down', cause: 'blocked_address', redirects: 1 })
  })
})
