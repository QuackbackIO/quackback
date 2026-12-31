import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceLookup } from '@/lib/server/workspaces/registry'

// The route answers from the fleet directory alone. Every other way to resolve
// a host (the registry, the pool cache, a workspace scope) is mocked to fail
// the test if it is touched.
const directoryHost = vi.fn<(hostname: string) => WorkspaceLookup | undefined>()
const directoryFetchedAt = vi.fn<() => number | null>()
vi.mock('@/lib/server/workspaces/directory', () => ({
  directoryHost: (h: string) => directoryHost(h),
  directoryFetchedAt: () => directoryFetchedAt(),
}))
const forbidden = vi.hoisted(() => (name: string) => () => {
  throw new Error(`${name} must not be called by the host heartbeat`)
})
vi.mock('@/lib/server/workspaces/pool-cache', () => ({
  acquirePool: forbidden('acquirePool'),
  getPoolCacheStats: forbidden('getPoolCacheStats'),
}))
vi.mock('@/lib/server/workspaces/resolver', () => ({
  acquireScopeForHost: forbidden('acquireScopeForHost'),
  lookupWorkspaceByHost: forbidden('lookupWorkspaceByHost'),
}))

import {
  HOST_HEALTH_HEADER,
  HOST_ROUTE_ADVERTISED_HEADER,
  handleHostHealthProbe,
} from '../health.host'
import { resolveWorkspaceAndContinue } from '@/lib/server/workspaces/request-scope'

const POOLED = { QUACKBACK_TENANCY: 'pooled', QUACKBACK_FLEET_ID: 'fleet-a' }

function probe(host: string, env: NodeJS.ProcessEnv = POOLED): Promise<Response> {
  return handleHostHealthProbe(
    new Request(`https://${host}/api/health/host`, { headers: { host } }),
    env
  )
}

const workspace = { workspaceKey: 'ws_1' } as never

beforeEach(() => {
  vi.clearAllMocks()
  directoryFetchedAt.mockReturnValue(Date.now())
  directoryHost.mockReturnValue(undefined)
})

describe('GET /api/health/host', () => {
  it('answers ok for a host this fleet serves', async () => {
    directoryHost.mockReturnValue({ kind: 'ok', workspace })
    const res = await probe('Acme.Example.com:443')
    expect(res.status).toBe(200)
    expect(res.headers.get(HOST_HEALTH_HEADER)).toBe('served')
    expect(res.headers.get('cache-control')).toBe('no-store')
    await expect(res.json()).resolves.toEqual({ status: 'ok' })
    expect(directoryHost).toHaveBeenCalledWith('acme.example.com')
  })

  it('answers ok for a redirecting hostname this fleet holds', async () => {
    directoryHost.mockReturnValue({
      kind: 'redirect',
      workspaceKey: 'ws_1',
      hostname: 'old.example.com',
      location: 'https://new.example.com',
    } as WorkspaceLookup)
    const res = await probe('old.example.com')
    expect(res.status).toBe(200)
  })

  it('answers 503 with Retry-After for a host the directory does not hold', async () => {
    const res = await probe('elsewhere.example.com')
    expect(res.status).toBe(503)
    expect(res.headers.get('retry-after')).toBe('30')
    expect(res.headers.get(HOST_HEALTH_HEADER)).toBe('not_served')
    await expect(res.json()).resolves.toEqual({
      status: 'unavailable',
      reason: 'not_on_this_fleet',
    })
  })

  it('answers 503 before the directory has loaded', async () => {
    directoryFetchedAt.mockReturnValue(null)
    directoryHost.mockReturnValue({ kind: 'ok', workspace })
    const res = await probe('acme.example.com')
    expect(res.status).toBe(503)
    await expect(res.json()).resolves.toMatchObject({ reason: 'directory_not_loaded' })
  })

  it('answers 503 naming the state for a record this fleet holds but does not serve', async () => {
    directoryHost.mockReturnValue({
      kind: 'suspended',
      workspaceKey: 'ws_1',
      reason: 'billing',
    } as unknown as WorkspaceLookup)
    const res = await probe('acme.example.com')
    expect(res.status).toBe(503)
    expect(res.headers.get(HOST_HEALTH_HEADER)).toBe('not_served')
    await expect(res.json()).resolves.toEqual({ status: 'unavailable', reason: 'suspended' })
  })

  it('answers 404 marked unsupported without a fleet id, so a caller falls back', async () => {
    for (const env of [{ QUACKBACK_TENANCY: 'pooled' }, {}, { QUACKBACK_FLEET_ID: 'fleet-a' }]) {
      const res = await probe('acme.example.com', env)
      expect(res.status).toBe(404)
      expect(res.headers.get(HOST_HEALTH_HEADER)).toBe('unsupported')
    }
    expect(directoryHost).not.toHaveBeenCalled()
  })
})

describe('the request scope middleware', () => {
  it('treats /api/health/host as a fleet path, resolving no workspace', async () => {
    const next = vi.fn(async () => new Response('next'))
    const out = await resolveWorkspaceAndContinue({
      request: new Request('https://acme.example.com/api/health/host'),
      next,
    })
    expect(next).toHaveBeenCalledOnce()
    expect(out).toBeInstanceOf(Response)
  })
})

describe('GET /api/health advertises the host route', () => {
  it('with a fleet id, so a caller knows asking the route opens no workspace', async () => {
    const { handleHealthProbe } = await import('../health')
    const req = () => new Request('https://acme.example.com/api/health')
    expect(handleHealthProbe(req(), POOLED).headers.get(HOST_ROUTE_ADVERTISED_HEADER)).toBe('1')
    for (const env of [{ QUACKBACK_TENANCY: 'pooled' }, {}]) {
      expect(handleHealthProbe(req(), env).headers.get(HOST_ROUTE_ADVERTISED_HEADER)).toBeNull()
    }
  })
})
