/** Reading an oversized preview is asynchronous. A teammate can answer
 * before that read completes. The late preview must not displace the reply. */
import { afterEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  overflow: vi.fn<() => Promise<unknown>>(),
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
      fetchOverflow: hoisted.overflow,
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

const { subscribe, closeSubscriber } = await import('../pubsub')
const { withWorkspace } = await import('@/lib/server/__tests__/workspace-scope')

afterEach(async () => {
  await closeSubscriber()
  hoisted.overflow.mockReset()
  hoisted.left.clear()
  hoisted.closed.length = 0
  hoisted.deliver.length = 0
})

describe('oversized conversation previews', () => {
  it.each(['answer', 'handoff', 'other conversation', 'typing', 'ordinary message'])(
    'delivery during the fetch (%s)',
    async (scenario) => {
      let release!: (value: unknown) => void
      hoisted.overflow.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve
          })
      )
      const thread = 'conversation:conversation_1'
      const other = 'conversation:conversation_2'
      const seen: string[] = []
      const off = await withWorkspace('ws1', () =>
        subscribe([thread, other], (_, msg) => seen.push(JSON.parse(msg).kind))
      )
      try {
        const send = (body: object) =>
          hoisted.deliver[0]!(JSON.stringify({ t: 'ws1', c: thread, ...body }))
        send({ o: '123' })
        expect(hoisted.overflow).toHaveBeenCalledOnce()
        const answer = { kind: 'message', message: { senderType: 'agent' } }
        if (scenario === 'typing') send({ p: { kind: 'typing' } })
        else if (scenario === 'handoff')
          send({
            p: {
              kind: 'message',
              message: { senderType: 'system', systemEvent: { kind: 'assistant_handoff' } },
            },
          })
        else send({ c: scenario === 'other conversation' ? other : thread, p: answer })
        release(
          scenario === 'ordinary message'
            ? answer
            : { kind: 'assistant_delta', text: 'checking the invoice' }
        )
        await new Promise((resolve) => setTimeout(resolve, 0))
        const drops = scenario === 'answer' || scenario === 'handoff'
        expect(seen).toContain(scenario === 'typing' ? 'typing' : 'message')
        if (scenario === 'ordinary message')
          expect(seen.filter((k) => k === 'message')).toHaveLength(2)
        else expect(seen.includes('assistant_delta')).toBe(!drops)
      } finally {
        await off()
      }
    }
  )
})
