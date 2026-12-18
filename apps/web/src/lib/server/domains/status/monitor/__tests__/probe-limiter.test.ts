import { describe, it, expect } from 'vitest'
import { ProbeLimiter } from '../probe-limiter'

const tick = () => new Promise((resolve) => setImmediate(resolve))
const never = () => new AbortController().signal

function track(promise: Promise<() => void>) {
  const state: { release: (() => void) | null; error: unknown } = { release: null, error: null }
  promise.then(
    (release) => {
      state.release = release
    },
    (error: unknown) => {
      state.error = error
    }
  )
  return state
}

describe('ProbeLimiter', () => {
  it('lets two probes at one host run and queues the third until one finishes', async () => {
    const limiter = new ProbeLimiter({ perProcess: 100, perHost: 2, perAddress: 2 })
    const a = track(limiter.acquire('host', 'acme.example.com', never()))
    const b = track(limiter.acquire('host', 'acme.example.com', never()))
    const c = track(limiter.acquire('host', 'acme.example.com', never()))
    await tick()
    expect(a.release).not.toBeNull()
    expect(b.release).not.toBeNull()
    expect(c.release).toBeNull()

    a.release!()
    await tick()
    expect(c.release).not.toBeNull()
  })

  it('caps each resolved address separately from the host', async () => {
    const limiter = new ProbeLimiter({ perProcess: 100, perHost: 2, perAddress: 1 })
    const a = track(limiter.acquire('address', '203.0.113.10', never()))
    const b = track(limiter.acquire('address', '203.0.113.10', never()))
    const other = track(limiter.acquire('address', '203.0.113.11', never()))
    const host = track(limiter.acquire('host', '203.0.113.10', never()))
    await tick()
    expect(a.release).not.toBeNull()
    expect(b.release).toBeNull()
    expect(other.release).not.toBeNull()
    expect(host.release).not.toBeNull()
  })

  it('caps the whole process', async () => {
    const limiter = new ProbeLimiter({ perProcess: 2, perHost: 2, perAddress: 2 })
    const a = track(limiter.acquire('process', '', never()))
    track(limiter.acquire('process', '', never()))
    const c = track(limiter.acquire('process', '', never()))
    await tick()
    expect(c.release).toBeNull()
    a.release!()
    await tick()
    expect(c.release).not.toBeNull()
  })

  it('gives up a queued wait when the signal aborts, without taking a slot', async () => {
    const limiter = new ProbeLimiter({ perProcess: 100, perHost: 1, perAddress: 1 })
    const a = track(limiter.acquire('host', 'acme.example.com', never()))
    const controller = new AbortController()
    const b = track(limiter.acquire('host', 'acme.example.com', controller.signal))
    await tick()
    controller.abort(new Error('deadline'))
    await tick()
    expect(b.error).toBeInstanceOf(Error)

    a.release!()
    const c = track(limiter.acquire('host', 'acme.example.com', never()))
    await tick()
    expect(c.release).not.toBeNull()
  })

  it('refuses at once when the signal is already aborted', async () => {
    const limiter = new ProbeLimiter({ perProcess: 100, perHost: 2, perAddress: 2 })
    const controller = new AbortController()
    controller.abort(new Error('deadline'))
    await expect(limiter.acquire('host', 'acme.example.com', controller.signal)).rejects.toThrow(
      'deadline'
    )
    expect(limiter.inFlight('host', 'acme.example.com')).toBe(0)
  })

  it('ignores a second release of the same slot', async () => {
    const limiter = new ProbeLimiter({ perProcess: 100, perHost: 1, perAddress: 1 })
    const release = await limiter.acquire('host', 'acme.example.com', never())
    release()
    release()
    expect(limiter.inFlight('host', 'acme.example.com')).toBe(0)
    const again = track(limiter.acquire('host', 'acme.example.com', never()))
    const queued = track(limiter.acquire('host', 'acme.example.com', never()))
    await tick()
    expect(again.release).not.toBeNull()
    expect(queued.release).toBeNull()
  })
})
