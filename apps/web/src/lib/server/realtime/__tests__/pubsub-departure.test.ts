/**
 * A workspace that leaves this fleet loses its realtime LISTEN connection at
 * the next pool sweep, even with streams still open on it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  left: new Set<string>(),
  closed: [] as string[],
  hook: null as (() => Promise<void>) | null,
}))

vi.mock('../pg-listener', () => ({
  REALTIME_CHANNEL: 'quackback_realtime',
  openRealtimeListener: async (input: { label: string }) => ({
    fetchOverflow: async () => null,
    close: async () => {
      hoisted.closed.push(input.label)
    },
    verify: async () => true,
  }),
}))
vi.mock('@/lib/server/db', () => ({ db: { execute: async () => [] } }))
vi.mock('../../workspaces/mode', () => ({ isPooledTenancy: () => true }))
vi.mock('../../workspaces/pool-cache', () => ({
  directConnection: async () => ({ url: 'postgresql://direct/x' }),
  workspaceLeftFleet: (key: string) => hoisted.left.has(key),
  onPoolSweep: (hook: () => Promise<void>) => {
    hoisted.hook = hook
    return () => {}
  },
}))

const { subscribe, closeSubscriber, openListenerCount } = await import('../pubsub')
const { withWorkspace } = await import('@/lib/server/__tests__/workspace-scope')

afterEach(async () => {
  hoisted.left.clear()
  hoisted.closed.length = 0
  await closeSubscriber()
})

describe('realtime connections on departure', () => {
  it('closes the connection of a workspace that left at the next sweep, and keeps the rest', async () => {
    await withWorkspace('ws_gone', () => subscribe(['feed'], () => {}))
    await withWorkspace('ws_kept', () => subscribe(['feed'], () => {}))
    expect(openListenerCount()).toBe(2)

    hoisted.left.add('ws_gone')
    await hoisted.hook?.()
    expect(hoisted.closed).toEqual(['ws_gone'])
    expect(openListenerCount()).toBe(1)
  })
})
