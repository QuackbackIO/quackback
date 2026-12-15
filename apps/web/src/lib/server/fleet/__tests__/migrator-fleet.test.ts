/**
 * A migrator with a fleet id works on its own fleet only: it lists, enrols,
 * claims and resolves this fleet's workspaces and never touches a row another
 * fleet owns. Claiming one would be worse than skipping it: the row is not in
 * this process's served list, so the pass would record it as failed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const A = { workspaceKey: 'ws_a', physical: { clusterId: 'fleet-a' } }
const B = { workspaceKey: 'ws_b', physical: { clusterId: 'fleet-b' } }

const listActiveWorkspaces = vi.fn(async (_sql?: unknown, fleet?: string | null) => ({
  workspaces: [A, B].filter((w) => !fleet || w.physical.clusterId === fleet),
  refused: [],
}))
const resolveWorkspaceById = vi.fn(async (key: string, _sql?: unknown, fleet?: string | null) => {
  const row = [A, B].find((w) => w.workspaceKey === key)
  if (!row) return { kind: 'unknown_workspace', workspaceKey: key }
  if (fleet && row.physical.clusterId !== fleet) {
    return { kind: 'other_fleet', workspaceKey: key, hostname: '' }
  }
  return { kind: 'ok', workspace: row }
})
vi.mock('@/lib/server/workspaces/registry', () => ({
  listActiveWorkspaces: (...args: [unknown?, (string | null)?]) => listActiveWorkspaces(...args),
  resolveWorkspaceById: (...args: [string, unknown?, (string | null)?]) =>
    resolveWorkspaceById(...args),
  resolveWorkspaceByHostname: vi.fn(),
  clustersOf: (ws: Array<{ physical?: { clusterId?: string | null } }>) =>
    new Set(ws.map((w) => w.physical?.clusterId).filter((c) => c)).size,
  getControlSql: () => ({}),
}))

// Rows behind their target, as the shared intent table holds them: both fleets'.
const intent = ['ws_a', 'ws_b']
const claimed: string[] = []
const failed: string[] = []
const enrolled: string[] = []
vi.mock('../schema-state', () => ({
  reapExpiredWorkspaceLeases: async () => 0,
  claimWorkspaces: async (input: { limit: number; workspaceKeys?: readonly string[] }) => {
    const take = intent
      .filter((k) => !claimed.includes(k))
      .filter((k) => !input.workspaceKeys || input.workspaceKeys.includes(k))
      .slice(0, input.limit)
    claimed.push(...take)
    return take.map((workspaceKey) => ({ id: workspaceKey, workspaceKey, leaseToken: 't' }))
  },
  failWorkspace: async (claim: { workspaceKey: string }) => {
    failed.push(claim.workspaceKey)
    return true
  },
  ensureSchemaStateRow: async (row: { workspaceKey: string }) => {
    enrolled.push(row.workspaceKey)
    return true
  },
  completeWorkspace: vi.fn(),
  heartbeatWorkspace: vi.fn(),
}))

beforeEach(() => {
  vi.resetModules()
  claimed.length = 0
  failed.length = 0
  enrolled.length = 0
  vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
  vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-b')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('a migrator on fleet-b', () => {
  it('never claims, and so never fails, a fleet-a row', async () => {
    const { runReconcilePass } = await import('../migrator')
    // ws_b has no real database here, so its own migration fails; the point is
    // what was claimed, not how it went.
    await runReconcilePass({ workerId: 'w', concurrency: 4 }).catch(() => {})
    expect(claimed).toEqual(['ws_b'])
    expect(failed).not.toContain('ws_a')
  })

  it('enrols only its own workspaces', async () => {
    const { enrolActiveWorkspaces } = await import('../migrator')
    await enrolActiveWorkspaces()
    expect(enrolled).toEqual(['ws_b'])
  })

  it('refuses to resolve a fleet-a workspace', async () => {
    const { requireWorkspace } = await import('../migrator')
    await expect(requireWorkspace('ws_a')).rejects.toThrow(/not servable: other_fleet/)
    await expect(requireWorkspace('ws_b')).resolves.toMatchObject({ workspaceKey: 'ws_b' })
  })
})

describe('a migrator with no fleet id over a registry that spans two clusters', () => {
  beforeEach(() => {
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
  })

  it('stops the pass with a clear error, having claimed and failed nothing', async () => {
    const { runReconcilePass } = await import('../migrator')
    await expect(runReconcilePass({ workerId: 'w', concurrency: 4 })).rejects.toThrow(
      /QUACKBACK_FLEET_ID is unset/
    )
    expect(claimed).toEqual([])
    expect(failed).toEqual([])
  })

  it('refuses to enrol, rather than enrolling nothing', async () => {
    const { enrolActiveWorkspaces } = await import('../migrator')
    await expect(enrolActiveWorkspaces()).rejects.toThrow(/more than one database cluster/)
    expect(enrolled).toEqual([])
  })
})
