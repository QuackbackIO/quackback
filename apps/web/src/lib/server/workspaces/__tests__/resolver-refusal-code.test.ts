/**
 * The code a refused workspace carries decides what the request is told. An
 * error with a code keeps it; one without is `pool_unavailable`, unless it
 * says the database is briefly not there.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const acquireWorkspacePool = vi.fn()
vi.mock('../pool-cache', () => ({ acquireWorkspacePool }))
vi.mock('@/lib/server/logger', () => {
  const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() }
  return { logger: { ...log, child: () => log } }
})

const workspace = { workspaceKey: 'inst_a' } as never

async function refusalFor(error: unknown) {
  acquireWorkspacePool.mockRejectedValue(error)
  const { acquireWorkspaceScope } = await import('../resolver')
  return acquireWorkspaceScope(workspace, 'request')
}

describe('the code of a refused workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('omits bound values from the stored refusal detail', async () => {
    expect(
      await refusalFor(new Error('Failed query: select $1\nparams: private-9fb4'))
    ).toMatchObject({ detail: 'Failed query: select $1' })
  })

  it('names a database that is not there when the error has no code of its own', async () => {
    const refused = Object.assign(new Error('Failed query: select 1'), {
      name: 'DrizzleQueryError',
      cause: Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), {
        code: 'ECONNREFUSED',
        errno: -111,
        syscall: 'connect',
      }),
    })
    expect(await refusalFor(refused)).toMatchObject({
      kind: 'refused',
      workspaceKey: 'inst_a',
      code: 'database_unavailable',
    })
  })

  it("keeps an error's own code", async () => {
    const startingUp = Object.assign(new Error('the database system is starting up'), {
      name: 'PostgresError',
      code: '57P03',
      severity: 'FATAL',
    })
    expect(await refusalFor(startingUp)).toMatchObject({ kind: 'refused', code: '57P03' })
  })

  it('is pool_unavailable for anything else without a code', async () => {
    expect(await refusalFor(new Error('no credential'))).toMatchObject({
      kind: 'refused',
      code: 'pool_unavailable',
    })
  })
})
