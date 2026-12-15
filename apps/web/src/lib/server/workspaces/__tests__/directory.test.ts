/**
 * The fleet directory: one pull, one swap, and what readiness makes of it.
 *
 * The control database is a stand-in here, so what is under test is the
 * directory's own decisions: which rows become which lookups, that a failed
 * pull keeps the last good directory, which failures readiness forgives, and
 * that a stuck pull cannot wedge the loop. The SQL itself is proven against
 * real Postgres in `directory.db.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const logError = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/logger', () => {
  const child = () => ({ info: vi.fn(), warn: vi.fn(), error: logError, debug: vi.fn() })
  return { logger: { child, info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }
})

vi.mock('@/lib/server/config', () => ({
  config: { controlDatabaseUrl: 'postgresql://u@localhost:5432/control' },
}))

import {
  __resetDirectoryForTests,
  __setDirectorySqlFactoryForTests,
  __setDirectorySqlForTests,
  directoryActive,
  directoryControlDown,
  directoryFirstSeenAt,
  directoryHost,
  directoryStatus,
  directoryWorkspace,
  isControlMisconfigured,
  refreshDirectory,
  startDirectory,
} from '../directory'

function registryRow(key: string, over: Record<string, unknown> = {}) {
  return {
    workspace_key: key,
    contract_version: 1,
    state: 'active',
    state_reason: null,
    primary_hostname: `${key}.example.com`,
    base_url: `https://${key}.example.com`,
    db_pooled_url: `postgresql://${key}@pooler.example.com/${key}?sslmode=require`,
    db_direct_url: `postgresql://${key}@db.example.com/${key}?sslmode=require`,
    db_name: key,
    db_role: key,
    db_credential_ref: `sealed+aead://v1/${key}/db/AAAAAAAAAAAAAAAA`,
    app_secrets_ref: `derived+hkdf://v1/${key}/app-secrets`,
    workspace_id: '019fe1ca-596e-7ff7-9edf-feecc2ce41b8',
    fingerprint_stamped_at: '2026-08-08T14:32:43.928Z',
    storage: {
      provider: 'r2',
      bucket: `qb-${key}`,
      endpoint: 'https://account.r2.cloudflarestorage.com',
      region: 'auto',
      forcePathStyle: false,
      publicUrl: `https://${key}.example.com/api/storage`,
    },
    email_from: 'Example <noreply@example.com>',
    mail_slug: key,
    ai_enabled: false,
    revision: 3,
    pg_database_oid: 4242,
    pg_cluster_id: 'fleet-a',
    hostnames: [`${key}.example.com`],
    last_active_at: '2026-12-01T00:00:00.000Z',
    ...over,
  }
}

interface Pull {
  workspaces: unknown[]
  hostnames: unknown[]
}

let pullResult: Pull | Error | (() => Promise<Pull>) = { workspaces: [], hostnames: [] }
const statements: string[] = []
const beginOptions: string[] = []

/** A postgres.js stand-in that answers the two directory queries in one transaction. */
const fakeSql = {
  end: vi.fn(async () => {}),
  begin: vi.fn(async (options: string, fn: (tx: unknown) => Promise<unknown>) => {
    beginOptions.push(options)
    const result = typeof pullResult === 'function' ? await pullResult() : pullResult
    if (result instanceof Error) throw result
    const tx = {
      unsafe: vi.fn(async (query: string) => {
        statements.push(query.replace(/\s+/g, ' ').trim())
        if (/FROM cp_workspace_hostnames h JOIN/.test(query)) return result.hostnames
        if (/FROM cp_workspace_registry r/.test(query)) return result.workspaces
        return []
      }),
    }
    return fn(tx)
  }),
}

function pgError(code: string, message = 'boom'): Error {
  return Object.assign(new Error(message), { code })
}

beforeEach(() => {
  vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
  vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
  vi.stubEnv('QUACKBACK_FLEET_BOOTSTRAP', '')
  __resetDirectoryForTests()
  __setDirectorySqlForTests(fakeSql as never)
  statements.length = 0
  beginOptions.length = 0
  vi.clearAllMocks()
  pullResult = {
    workspaces: [
      registryRow('ws1'),
      registryRow('ws2', { state: 'suspended', state_reason: 'admin' }),
      registryRow('ws3', { db_pooled_url: '' }),
    ],
    hostnames: [
      { hostname: 'ws1.example.com', workspace_key: 'ws1', requested_kind: 'primary' },
      { hostname: 'custom.example.org', workspace_key: 'ws1', requested_kind: 'custom' },
      {
        hostname: 'old.example.com',
        workspace_key: 'ws1',
        requested_kind: 'platform_redirect',
        redirect_to_hostname: 'ws1.example.com',
      },
      { hostname: 'ws2.example.com', workspace_key: 'ws2', requested_kind: 'primary' },
    ],
  }
})

afterEach(() => {
  __resetDirectoryForTests()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('a pull', () => {
  it('reads in one read-only transaction with a statement timeout set inside it', async () => {
    await refreshDirectory()
    expect(fakeSql.begin).toHaveBeenCalledTimes(1)
    expect(beginOptions[0]).toMatch(/read only/)
    expect(statements[0]).toMatch(/^SET LOCAL statement_timeout = \d+$/)
    // Both queries are narrowed to this fleet.
    expect(statements.filter((s) => /pg_cluster_id = \$1/.test(s))).toHaveLength(2)
  })

  it('maps every hostname and every workspace, keeping each lookup kind', async () => {
    await refreshDirectory()
    expect(directoryHost('ws1.example.com')).toMatchObject({ kind: 'ok' })
    expect(directoryHost('custom.example.org')).toMatchObject({ kind: 'ok' })
    expect(directoryHost('old.example.com')).toEqual({
      kind: 'redirect',
      workspaceKey: 'ws1',
      hostname: 'old.example.com',
      location: 'https://ws1.example.com',
    })
    expect(directoryHost('ws2.example.com')).toEqual({
      kind: 'suspended',
      workspaceKey: 'ws2',
      hostname: 'ws2.example.com',
      reason: 'admin',
    })
    expect(directoryHost('nowhere.example.com')).toBeUndefined()
    expect(directoryWorkspace('ws1')).toMatchObject({ kind: 'ok' })
    expect(directoryWorkspace('ws3')).toMatchObject({ kind: 'invalid' })
    expect(directoryWorkspace('missing')).toBeUndefined()
  })

  it('lists active servable workspaces with their activity stamp, and refused ones apart', async () => {
    await refreshDirectory()
    const active = directoryActive()
    expect(active?.workspaces.map((w) => w.workspaceKey)).toEqual(['ws1'])
    expect(active?.workspaces[0]?.lastActiveAt).toEqual(new Date('2026-12-01T00:00:00.000Z'))
    expect(active?.workspaces[0]?.revision).toBe(3)
    expect(active?.refused.map((r) => r.workspaceKey)).toEqual(['ws3'])
  })

  it('swaps the whole directory, so a workspace gone from the registry is gone from it', async () => {
    await refreshDirectory()
    pullResult = {
      workspaces: [registryRow('ws9')],
      hostnames: [{ hostname: 'ws9.example.com', workspace_key: 'ws9', requested_kind: 'primary' }],
    }
    await refreshDirectory()
    expect(directoryHost('ws1.example.com')).toBeUndefined()
    expect(directoryHost('ws9.example.com')).toMatchObject({ kind: 'ok' })
    expect(directoryActive()?.workspaces.map((w) => w.workspaceKey)).toEqual(['ws9'])
  })

  it('remembers when each workspace first arrived, and starts again after it leaves', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    expect(directoryFirstSeenAt('ws1')).toBeNull()
    await refreshDirectory()
    expect(directoryFirstSeenAt('ws1')).toEqual(new Date(1_000_000))
    pullResult = { workspaces: [registryRow('ws1'), registryRow('ws9')], hostnames: [] }
    vi.setSystemTime(1_030_000)
    await refreshDirectory()
    // Still held: its first sighting stands. A newcomer is dated by this pull.
    expect(directoryFirstSeenAt('ws1')).toEqual(new Date(1_000_000))
    expect(directoryFirstSeenAt('ws9')).toEqual(new Date(1_030_000))
    // A failed pull changes nothing.
    pullResult = pgError('ECONNREFUSED')
    vi.setSystemTime(1_040_000)
    await refreshDirectory()
    expect(directoryFirstSeenAt('ws9')).toEqual(new Date(1_030_000))
    // Gone, then back: dated by its return.
    pullResult = { workspaces: [registryRow('ws1')], hostnames: [] }
    vi.setSystemTime(1_060_000)
    await refreshDirectory()
    expect(directoryFirstSeenAt('ws9')).toBeNull()
    pullResult = { workspaces: [registryRow('ws1'), registryRow('ws9')], hostnames: [] }
    vi.setSystemTime(1_090_000)
    await refreshDirectory()
    expect(directoryFirstSeenAt('ws9')).toEqual(new Date(1_090_000))
    expect(directoryFirstSeenAt('ws1')).toEqual(new Date(1_000_000))
  })

  it('keeps the last good directory when a pull fails, and says the control database is down', async () => {
    await refreshDirectory()
    expect(directoryControlDown()).toBe(false)
    pullResult = pgError('ECONNREFUSED')
    await refreshDirectory()
    expect(directoryHost('ws1.example.com')).toMatchObject({ kind: 'ok' })
    expect(directoryControlDown()).toBe(true)
    pullResult = { workspaces: [registryRow('ws1')], hostnames: [] }
    await refreshDirectory()
    expect(directoryControlDown()).toBe(false)
  })

  it('does not claim the control database is down before anything has loaded', async () => {
    pullResult = pgError('ECONNREFUSED')
    await refreshDirectory()
    expect(directoryControlDown()).toBe(false)
    expect(directoryActive()).toBeNull()
  })

  it('joins the running pull instead of starting a second one', async () => {
    let release: (value: Pull) => void = () => {}
    pullResult = () => new Promise<Pull>((resolve) => (release = resolve))
    const first = refreshDirectory()
    const second = refreshDirectory()
    await vi.waitFor(() => expect(fakeSql.begin).toHaveBeenCalledTimes(1))
    release({ workspaces: [], hostnames: [] })
    await Promise.all([first, second])
    expect(fakeSql.begin).toHaveBeenCalledTimes(1)
  })

  it('replaces a handle stuck on a hung pull, so later ticks do not queue behind it', async () => {
    // A one-connection handle runs one transaction at a time: a second begin
    // waits for the first. This fake queues the same way, so reusing the stuck
    // handle would leave every later pull waiting forever.
    vi.useFakeTimers()
    const handles: Array<{ ended: boolean }> = []
    __setDirectorySqlFactoryForTests(() => {
      let queue: Promise<unknown> = Promise.resolve()
      let calls = 0
      const handle = {
        ended: false,
        end: vi.fn(async () => {
          handle.ended = true
        }),
        begin: (_options: string, fn: (tx: unknown) => Promise<unknown>) => {
          calls += 1
          const hangs = handles.length === 1 && calls === 1
          const run = queue.then(() =>
            hangs
              ? new Promise(() => {})
              : fn({
                  unsafe: async (query: string) =>
                    /FROM cp_workspace_hostnames h JOIN/.test(query)
                      ? []
                      : /FROM cp_workspace_registry r/.test(query)
                        ? [registryRow('ws1')]
                        : [],
                })
          )
          queue = run.catch(() => {})
          return run
        },
      }
      handles.push(handle)
      return handle as never
    })
    const stuck = refreshDirectory()
    await vi.advanceTimersByTimeAsync(25_000)
    await stuck
    expect(directoryStatus().loaded).toBe(false)
    expect(handles[0]?.ended).toBe(true)

    const next = refreshDirectory()
    await vi.advanceTimersByTimeAsync(0)
    await next
    expect(handles).toHaveLength(2)
    expect(directoryStatus().loaded).toBe(true)
  })

  it('skips a malformed row and keeps the rest of the pull', async () => {
    pullResult = {
      workspaces: [registryRow('ws1'), null, registryRow('ws4', { storage: 'not json' })],
      hostnames: [{ hostname: 'ws1.example.com', workspace_key: 'ws1', requested_kind: 'primary' }],
    }
    await refreshDirectory()
    expect(directoryStatus()).toMatchObject({ loaded: true })
    expect(directoryHost('ws1.example.com')).toMatchObject({ kind: 'ok' })
    expect(logError).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('skipping a malformed registry row')
    )
  })

  it('skips a malformed hostname row and keeps the rest of the pull', async () => {
    pullResult = {
      workspaces: [registryRow('ws1')],
      hostnames: [
        { hostname: 'ws1.example.com', workspace_key: 'ws1', requested_kind: 'primary' },
        // A row the driver handed back in a shape nothing expects.
        Object.defineProperty(
          {
            hostname: 'old.example.com',
            workspace_key: 'ws1',
            requested_kind: 'platform_redirect',
          },
          'redirect_to_hostname',
          {
            get() {
              throw new Error('unreadable')
            },
          }
        ),
      ],
    }
    await refreshDirectory()
    expect(directoryHost('ws1.example.com')).toMatchObject({ kind: 'ok' })
    expect(logError).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('skipping a malformed hostname row')
    )
  })

  it('gives up on a pull that never answers, so the next tick can run', async () => {
    vi.useFakeTimers()
    pullResult = () => new Promise<Pull>(() => {})
    const stuck = refreshDirectory()
    await vi.advanceTimersByTimeAsync(25_000)
    await stuck
    expect(directoryStatus().loaded).toBe(false)
    pullResult = { workspaces: [registryRow('ws1')], hostnames: [] }
    await refreshDirectory()
    expect(directoryStatus().loaded).toBe(true)
  })
})

describe('directoryStatus (readiness)', () => {
  it('is not ready before the first pull', () => {
    expect(directoryStatus()).toMatchObject({ loaded: false, ready: false, ageMs: null })
  })

  it('is ready on a loaded directory and reports its age and size', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z'))
    await refreshDirectory()
    vi.setSystemTime(new Date('2026-12-10T00:00:07Z'))
    expect(directoryStatus()).toEqual({
      loaded: true,
      ready: true,
      ageMs: 7_000,
      workspaces: 3,
      problem: null,
    })
  })

  it('fails on an empty directory unless the fleet is bootstrapping', async () => {
    pullResult = { workspaces: [], hostnames: [] }
    await refreshDirectory()
    expect(directoryStatus()).toMatchObject({ loaded: true, ready: false, problem: 'empty' })
    vi.stubEnv('QUACKBACK_FLEET_BOOTSTRAP', '1')
    expect(directoryStatus()).toMatchObject({ ready: true, problem: null })
  })

  it('stays ready through a network error once a directory is loaded', async () => {
    await refreshDirectory()
    pullResult = pgError('CONNECT_TIMEOUT')
    await refreshDirectory()
    expect(directoryStatus()).toMatchObject({ ready: true })
  })

  it('keeps serving on an authentication or configuration error once a directory has loaded', async () => {
    vi.useFakeTimers()
    await refreshDirectory()
    pullResult = pgError('28P01', 'password authentication failed')
    await refreshDirectory()
    expect(directoryStatus()).toMatchObject({ loaded: true, ready: true, problem: null })
    expect(directoryHost('ws1.example.com')).toMatchObject({ kind: 'ok' })
    // Logged as an error, at most once a minute.
    const misconfigured = () =>
      logError.mock.calls.filter(([, msg]) => String(msg).includes('will not recover'))
    expect(misconfigured()).toHaveLength(1)
    await refreshDirectory()
    expect(misconfigured()).toHaveLength(1)
    vi.advanceTimersByTime(60_000)
    await refreshDirectory()
    expect(misconfigured()).toHaveLength(2)
  })

  it('is not ready on an authentication or configuration error before any directory has loaded', async () => {
    pullResult = pgError('28P01', 'password authentication failed')
    await refreshDirectory()
    expect(directoryStatus()).toMatchObject({
      loaded: false,
      ready: false,
      problem: 'control_misconfigured',
    })
  })
})

describe('isControlMisconfigured', () => {
  it.each(['28P01', '28000', '3D000', '42P01', '42501'])(
    'treats %s as misconfiguration',
    (code) => {
      expect(isControlMisconfigured(pgError(code))).toBe(true)
    }
  )

  it.each([
    'ECONNREFUSED',
    'ETIMEDOUT',
    'CONNECTION_CLOSED',
    'CONNECT_TIMEOUT',
    '08006',
    '53300',
    '57014',
    '57P01',
    'XX000',
    '40001',
  ])('treats %s as transient', (code) => {
    expect(isControlMisconfigured(pgError(code))).toBe(false)
  })

  it('treats an error with no code as transient', () => {
    expect(isControlMisconfigured(new Error('something else'))).toBe(false)
    expect(isControlMisconfigured(undefined)).toBe(false)
  })
})

describe('startDirectory', () => {
  it('starts nothing without a fleet id', async () => {
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
    startDirectory()
    await Promise.resolve()
    expect(fakeSql.begin).not.toHaveBeenCalled()
    expect(directoryStatus().loaded).toBe(false)
  })

  it('logs an error when the directory is older than five minutes, at most once a minute', async () => {
    vi.useFakeTimers()
    startDirectory()
    await vi.advanceTimersByTimeAsync(0)
    pullResult = pgError('ECONNREFUSED')
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    const stale = () =>
      logError.mock.calls.filter(([, msg]) => String(msg).includes('fleet directory is stale'))
    expect(stale()).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(90_000)
    expect(stale()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(stale()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(stale()).toHaveLength(2)
  })

  it('names a misconfigured control database in the staleness error', async () => {
    vi.useFakeTimers()
    startDirectory()
    await vi.advanceTimersByTimeAsync(0)
    pullResult = pgError('28P01', 'password authentication failed')
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    const stale = logError.mock.calls.find(([, msg]) => String(msg).includes('stale'))
    expect(stale?.[0]).toMatchObject({ controlMisconfigured: true })
  })

  it('pulls at once and then every 30 seconds', async () => {
    vi.useFakeTimers()
    startDirectory()
    await vi.advanceTimersByTimeAsync(0)
    expect(fakeSql.begin).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(fakeSql.begin).toHaveBeenCalledTimes(2)
  })
})
