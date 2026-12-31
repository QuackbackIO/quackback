import { AsyncLocalStorage } from 'node:async_hooks'
import { describe, expect, it, vi } from 'vitest'
import { deliverInboundNotification } from '../conversation.inbound-notifications'

describe('inbound notification delivery', () => {
  it('keeps every sender in its own async context when another workspace frees a slot', async () => {
    const context = new AsyncLocalStorage<string>()
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    const delivered: string[] = []
    const active = context.run('first', () =>
      Array.from({ length: 16 }, () =>
        deliverInboundNotification('smtp', async () => {
          await ready
          expect(context.getStore()).toBe('first')
        })
      )
    )
    const origins = Array.from({ length: 40 }, (_, i) => 'workspace-' + (i % 5))
    const queued = origins.map((origin, i) =>
      context.run(origin, () =>
        deliverInboundNotification('smtp', async () => {
          const caller = context.getStore()
          await Promise.resolve()
          expect(context.getStore()).toBe(origin)
          delivered.push(caller + '/' + i)
          return i
        })
      )
    )
    expect(delivered).toEqual([])
    release()
    await Promise.all(active)
    expect(await Promise.all(queued)).toEqual(origins.map((_, i) => i))
    expect(delivered).toEqual(origins.map((origin, i) => origin + '/' + i))
    expect(context.getStore()).toBeUndefined()
  })

  it('shares sixteen slots across simultaneous messages and releases them after both kinds of error', async () => {
    let unlock!: () => void
    const paused = new Promise<void>((resolve) => {
      unlock = resolve
    })
    const started: number[] = []
    let active = 0
    let peak = 0
    const alert = (i: number) =>
      deliverInboundNotification('smtp', () => {
        started.push(i)
        if (i === 16) throw new Error('before starting')
        active++
        peak = Math.max(peak, active)
        return paused
          .then(() => {
            if (i === 2) throw new Error('after starting')
            return i
          })
          .finally(() => {
            active--
          })
      })
    const first = Array.from({ length: 7 }, (_, i) => alert(i))
    const second = Array.from({ length: 18 }, (_, i) => alert(i + 7))
    const outcomes = Promise.allSettled([...first, ...second])
    try {
      expect(started).toEqual(Array.from({ length: 16 }, (_, i) => i))
      for (const provider of ['ses', 'resend', 'console'] as const) {
        let entered = false
        const done = deliverInboundNotification(provider, async () => {
          entered = true
          return provider
        })
        expect(entered).toBe(true)
        await expect(done).resolves.toBe(provider)
      }
    } finally {
      unlock()
    }
    const result = await outcomes
    expect(peak).toBe(16)
    expect(active).toBe(0)
    expect(started).toEqual(Array.from({ length: 25 }, (_, i) => i))
    expect(result.flatMap((r, i) => (r.status === 'rejected' ? [i] : []))).toEqual([2, 16])
    expect(result.at(-1)).toEqual({ status: 'fulfilled', value: 24 })

    // A failed attempt must not permanently reduce the number of slots.
    let available = 0
    const later = Array.from({ length: 16 }, () =>
      deliverInboundNotification('smtp', async () => ++available)
    )
    expect(available).toBe(16)
    await Promise.all(later)
  })

  const timeout = (timeoutType: string) =>
    Object.assign(new Error('temporary failure'), { code: 'ETIMEDOUT', timeoutType })

  it.each(['CONNECT_TIMEOUT', 'GREETING_TIMEOUT'])(
    'retries %s once outside the slot',
    async (phase) => {
      vi.useFakeTimers()
      try {
        const send = vi.fn().mockRejectedValueOnce(timeout(phase)).mockResolvedValue('ok')
        const result = deliverInboundNotification('smtp', send)
        await vi.advanceTimersByTimeAsync(1999)
        expect(send).toHaveBeenCalledTimes(1)
        let started = 0
        const other = Array.from({ length: 16 }, () =>
          deliverInboundNotification('smtp', async () => ++started)
        )
        expect(started).toBe(16)
        await Promise.all(other)
        await vi.advanceTimersByTimeAsync(1)
        await expect(result).resolves.toBe('ok')
        expect(send).toHaveBeenCalledTimes(2)
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('stops after one retry even when the greeting keeps timing out', async () => {
    vi.useFakeTimers()
    try {
      const error = timeout('GREETING_TIMEOUT')
      const send = vi.fn().mockRejectedValue(error)
      const result = expect(deliverInboundNotification('smtp', send)).rejects.toBe(error)
      await vi.advanceTimersByTimeAsync(2000)
      await result
      expect(send).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('queues a retry behind earlier waiters after the backoff', async () => {
    vi.useFakeTimers()
    let unlock!: () => void
    const paused = new Promise<void>((resolve) => {
      unlock = resolve
    })
    try {
      const order: string[] = []
      const send = vi
        .fn()
        .mockRejectedValueOnce(timeout('GREETING_TIMEOUT'))
        .mockImplementationOnce(async () => {
          order.push('retry')
          return 'delivered'
        })
      const retry = deliverInboundNotification('smtp', send)
      await vi.advanceTimersByTimeAsync(1000)
      let started = 0
      const other = Array.from({ length: 16 }, () =>
        deliverInboundNotification('smtp', async () => {
          started++
          await paused
        })
      )
      const first = deliverInboundNotification('smtp', async () => order.push('waiting'))
      await vi.advanceTimersByTimeAsync(1000)
      expect(started).toBe(16)
      expect(order).toEqual([])
      expect(send).toHaveBeenCalledTimes(1)
      unlock()
      await Promise.all([...other, first])
      await expect(retry).resolves.toBe('delivered')
      expect(order).toEqual(['waiting', 'retry'])
      expect(send).toHaveBeenCalledTimes(2)
    } finally {
      unlock()
      vi.useRealTimers()
    }
  })

  it.each([
    ['smtp', null],
    ['smtp', { code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT' }],
    [
      'smtp',
      Object.assign(new Error('closed'), { code: 'ECONNRESET', timeoutType: 'GREETING_TIMEOUT' }),
    ],
    ['smtp', timeout('SOCKET_TIMEOUT')],
    ['smtp', Object.assign(new Error('unknown phase'), { code: 'ETIMEDOUT' })],
    ['smtp', Object.assign(new Error('closed'), { timeoutType: 'GREETING_TIMEOUT' })],
    ['resend', timeout('GREETING_TIMEOUT')],
    ['ses', timeout('CONNECT_TIMEOUT')],
  ] as const)('leaves ambiguous or unrelated %s failures alone', async (provider, error) => {
    const send = vi.fn().mockRejectedValue(error)
    await expect(deliverInboundNotification(provider, send)).rejects.toBe(error)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
