/**
 * The app's side of the prober HTTP interface, without a database: who may
 * call it, what a caller can name, and the limits. What each method does is
 * the backend contract suite's (`prober-backend-contract.db.test.ts`).
 */
import { describe, expect, it, vi } from 'vitest'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { InboundRateBudget } from '../../monitor/inbound-alert'
import { createProberApi as create, FailureBudget, hashProberKey } from '../prober-api'
import { shardForWorkspace } from '../prober-schedule'
import type { LocalProberState } from '../prober-local'
import type { HeldGrant, LeaseGrant } from '../prober-lease'

const KEY = 'k'.repeat(48)
const createProberApi = (deps: Parameters<typeof create>[0]) =>
  create({ clientIp: (r) => r.headers.get('x-test-ip') ?? '', ...deps })
const TOKEN = '6f1c1a52-1c7b-4c43-9a4a-0b1f7f2c9d10'

function state(overrides: Partial<LocalProberState> = {}) {
  const sources = {
    loc_a: { keyHash: hashProberKey(KEY), enabled: true, kind: 'probe' },
    loc_off: { keyHash: hashProberKey(KEY), enabled: false, kind: 'probe' },
    pings: { keyHash: hashProberKey(KEY), enabled: true, kind: 'push' },
    loc_nokey: { keyHash: null, enabled: true, kind: 'probe' },
  } as const
  const held = vi.fn(async (_s: string, _g: readonly LeaseGrant[]): Promise<HeldGrant[]> => [])
  const scoped = vi.fn((_key: string, fn: () => Promise<unknown>) => fn())
  const s: LocalProberState = {
    pooled: false,
    leaseStore: {
      claim: vi.fn(async () => ({ shardCount: 1, grants: [{ shard: 0, epoch: 3, token: TOKEN }] })),
      renew: vi.fn(async () => []),
      release: vi.fn(async () => {}),
      liveSourceIds: vi.fn(async () => new Set<string>()),
      held,
    },
    registry: {
      listSources: vi.fn(async () => [
        {
          id: 'loc_a',
          kind: 'probe' as const,
          label: null,
          region: null,
          enabled: true,
          shardCount: 2,
          breakerOpenUntil: null,
        },
      ]),
      openBreaker: vi.fn(async () => null),
    },
    scoped: scoped as LocalProberState['scoped'],
    sourceKey: vi.fn(async (id: string) => sources[id as keyof typeof sources] ?? null),
    listWorkspaces: vi.fn(async () => [{ workspaceKey: SINGLE_WORKSPACE_KEY, configRevision: 0 }]),
    ...overrides,
  }
  return s
}

function call(
  api: ReturnType<typeof createProberApi>,
  method: string,
  body: unknown,
  headers: Record<string, string> = {
    authorization: `Bearer ${KEY}`,
    'x-quackback-prober-source': 'loc_a',
  },
  ip = '203.0.113.7'
) {
  return api.handle(
    method,
    new Request(`http://localhost/api/internal/prober/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-ip': ip, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    })
  )
}

const scopedOf = (s: LocalProberState) => s.scoped as unknown as ReturnType<typeof vi.fn>

const auth = (source: string, key = KEY) => ({
  authorization: `Bearer ${key}`,
  'x-quackback-prober-source': source,
})

describe('prober API authentication', () => {
  it.each([
    ['no key and no source', {}],
    ['a key without a source', { authorization: `Bearer ${KEY}` }],
    ['a wrong key', auth('loc_a', 'x'.repeat(48))],
    ['a key too short to be one', auth('loc_a', 'short')],
    ['an unknown source', auth('loc_nowhere')],
    ['a disabled source', auth('loc_off')],
    ['a push source', auth('pings')],
    ['a source with no key set', auth('loc_nokey')],
    ['a source id that is not one', auth('LOC A')],
  ])('refuses %s with 401 and touches no lease', async (_, headers) => {
    const s = state()
    const res = await call(
      createProberApi({ state: s }),
      'lease',
      { op: 'claim', owner: 'o' },
      headers
    )
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
    expect(s.leaseStore.claim).not.toHaveBeenCalled()
  })

  it('acts for the source the key belongs to, never one named in the body', async () => {
    const s = state()
    const api = createProberApi({ state: s })
    const ok = await call(api, 'lease', { op: 'claim', owner: 'host:1' })
    expect(ok.status).toBe(200)
    expect(s.leaseStore.claim).toHaveBeenCalledWith('loc_a', 'host:1')
    const named = await call(api, 'lease', { op: 'claim', owner: 'o', sourceId: 'loc_b' })
    expect(named.status).toBe(400)
  })

  it('stops looking keys up for an address after 20 failures', async () => {
    const s = state()
    const api = createProberApi({ state: s, failures: new FailureBudget(20, 3_000) })
    for (let i = 0; i < 20; i++) {
      expect(
        (await call(api, 'lease', { op: 'claim', owner: 'o' }, auth('loc_a', 'y'.repeat(40))))
          .status
      ).toBe(401)
    }
    const lookups = vi.mocked(s.sourceKey).mock.calls.length
    const blocked = await call(api, 'lease', { op: 'claim', owner: 'o' })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('retry-after')).toBe('3')
    expect(vi.mocked(s.sourceKey).mock.calls.length).toBe(lookups)
    // Another address is not held back.
    const other = await call(api, 'lease', { op: 'claim', owner: 'o' }, undefined, '198.51.100.9')
    expect(other.status).toBe(200)
  })

  it("limits each source's calls", async () => {
    const api = createProberApi({ state: state(), sourceBudget: new InboundRateBudget(2, 60_000) })
    expect((await call(api, 'breaker', { op: 'read' })).status).toBe(200)
    expect((await call(api, 'breaker', { op: 'read' })).status).toBe(200)
    expect((await call(api, 'breaker', { op: 'read' })).status).toBe(429)
  })
})

describe('prober API requests', () => {
  it('answers 404 for a method it does not have', async () => {
    expect((await call(createProberApi({ state: state() }), 'drop-tables', {})).status).toBe(404)
  })

  it('refuses a body that is not JSON, or over the cap', async () => {
    const api = createProberApi({ state: state() })
    expect((await call(api, 'lease', '{nope')).status).toBe(400)
    expect((await call(api, 'breaker', { op: 'read', pad: 'x'.repeat(8_000) })).status).toBe(413)
    expect((await call(api, 'breaker', { op: 'open', holdMs: -1 })).status).toBe(400)
  })

  it('hands out no assignments for a grant the store does not hold', async () => {
    const s = state()
    const res = await call(createProberApi({ state: s }), 'assignments', {
      shardCount: 1,
      grants: [{ shard: 0, epoch: 99, token: TOKEN }],
    })
    expect(await res.json()).toEqual({ results: [] })
    expect(scopedOf(s)).not.toHaveBeenCalled()
  })

  it('writes no verdict under a lease of another shard', async () => {
    const s = state()
    const other = 1 - shardForWorkspace(SINGLE_WORKSPACE_KEY, 2)
    vi.mocked(s.leaseStore.held).mockResolvedValue([
      { shard: other, epoch: 3, token: TOKEN, live: true },
    ])
    const res = await call(createProberApi({ state: s }), 'verdict', {
      workspaceKey: SINGLE_WORKSPACE_KEY,
      grant: { shard: other, epoch: 3, token: TOKEN },
      verdict: {
        componentId: 'status_component_01h455vb4pex5vsknk084sn02q',
        verdict: 'down',
        epoch: 3,
        configRevision: 0,
        observedAt: new Date().toISOString(),
        firstFailedAt: new Date().toISOString(),
        rootCause: 'HTTP 503',
        sample: null,
        leaseLive: true,
      },
    })
    expect(await res.json()).toEqual({ written: false, reason: 'stale_epoch' })
    expect(scopedOf(s)).not.toHaveBeenCalled()
  })

  it('refuses a workspace this deployment does not have', async () => {
    const res = await call(createProberApi({ state: state() }), 'flush', {
      workspaceKey: 'ws_elsewhere',
      retry: false,
      batch: {
        epoch: 1,
        through: new Date().toISOString(),
        rollups: [],
        lastChecks: [],
        failures: [],
      },
    })
    expect(res.status).toBe(404)
  })

  it('lists no workspaces to a caller that holds no shard', async () => {
    const res = await call(createProberApi({ state: state() }), 'workspaces', { grants: [] })
    expect(await res.json()).toEqual({ pooled: false, workspaces: [] })
  })
})
