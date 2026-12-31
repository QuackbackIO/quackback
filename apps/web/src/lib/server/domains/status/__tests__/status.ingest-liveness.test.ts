/**
 * The ingest liveness a workspace's heartbeat checks read: with a fleet id it
 * is bounded by when the fleet directory first held the workspace; without
 * one it is the registry's answer, as before.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  since: new Date('2026-01-05T11:00:00.000Z') as Date | null,
  arrived: null as Date | null,
  queries: [] as string[],
}))

vi.mock('@/lib/server/workspaces/registry', () => ({
  getControlSql: () => async (strings: TemplateStringsArray) => {
    state.queries.push(strings.join('?'))
    return [{ since: state.since }]
  },
}))
vi.mock('@/lib/server/workspaces/directory', () => ({
  directoryFirstSeenAt: (key: string) => (key === 'ws_moved' ? state.arrived : null),
}))
vi.mock('@/lib/server/workspaces/workspace-context', () => ({
  getCurrentWorkspace: () => ({ workspaceKey: 'ws_moved' }),
}))

import { ingestLiveness } from '../status.ingest-liveness'

const NOW = new Date('2026-01-05T12:00:00.000Z')

describe('the ingest liveness a workspace reads', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    state.queries.length = 0
    state.arrived = null
  })

  it('with a fleet id, starts no earlier than the workspace arrived in the directory', async () => {
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', 'fleet-a')
    state.arrived = new Date('2026-01-05T11:58:00.000Z')
    expect(await ingestLiveness().aliveSince(NOW)).toEqual(state.arrived)
    expect(state.queries[0]).toContain('cp_status_fleet_ingest_liveness')
    // Arrived before ingest's run began: the run's start stands.
    state.arrived = new Date('2026-01-05T10:00:00.000Z')
    expect(await ingestLiveness().aliveSince(NOW)).toEqual(state.since)
    // Not in the directory: not alive.
    state.arrived = null
    expect(await ingestLiveness().aliveSince(NOW)).toBeNull()
  })

  it('without a fleet id, is the shared registry answer, whatever the directory says', async () => {
    vi.stubEnv('QUACKBACK_TENANCY', 'pooled')
    vi.stubEnv('QUACKBACK_FLEET_ID', '')
    state.arrived = new Date('2026-01-05T11:58:00.000Z')
    expect(await ingestLiveness().aliveSince(NOW)).toEqual(state.since)
    expect(state.queries[0]).toContain('cp_status_ingest_liveness')
    expect(state.queries[0]).not.toContain('fleet')
  })
})
