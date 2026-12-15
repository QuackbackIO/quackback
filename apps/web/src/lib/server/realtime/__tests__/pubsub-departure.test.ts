/**
 * A workspace that leaves this fleet loses its realtime LISTEN connection at
 * the next pool sweep, even with streams still open on it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  left: new Set<string>(),
  closed: [] as string[],
  hook: null as (() => Promise<void>) | null,
  /** Each listener's onPayload, newest last. */
  deliver: [] as Array<(raw: string) => void>,
}))

vi.mock('../pg-listener', () => ({
  REALTIME_CHANNEL: 'quackback_realtime',
  openRealtimeListener: async (input: { label: string; onPayload: (raw: string) => void }) => {
    hoisted.deliver.push(input.onPayload)
    return {
      fetchOverflow: async () => null,
      close: async () => {
        hoisted.closed.push(input.label)
      },
      verify: async () => true,
    }
  },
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
  await closeSubscriber()
  hoisted.left.clear()
  hoisted.closed.length = 0
  hoisted.deliver.length = 0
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

  it('an old stream closing after a departure does not close the newer connection', async () => {
    // Suspended: the old stream's connection is closed under it.
    const unsubscribeOld = await withWorkspace('ws1', () => subscribe(['feed'], () => {}))
    hoisted.left.add('ws1')
    await hoisted.hook?.()
    expect(openListenerCount()).toBe(0)

    // Unsuspended, and a new tab opens a stream on a fresh connection.
    hoisted.left.clear()
    const heard: string[] = []
    await withWorkspace('ws1', () => subscribe(['feed'], (_c, message) => heard.push(message)))
    expect(openListenerCount()).toBe(1)

    // The old tab closes. The new connection must stay open and keep delivering.
    await unsubscribeOld()
    expect(openListenerCount()).toBe(1)
    expect(hoisted.closed).toEqual(['ws1'])
    const envelope = JSON.stringify({ t: 'ws1', c: 'feed', p: 'hello' })
    hoisted.deliver.at(-1)?.(envelope)
    expect(heard).toEqual(['"hello"'])
  })
})
