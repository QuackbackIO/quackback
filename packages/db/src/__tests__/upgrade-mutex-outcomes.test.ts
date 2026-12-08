/**
 * What `withTransactionMutex` reports, for each way the body and the holder
 * can end. The holder here is a stand-in, because the cases turn on the exact
 * moment its commit or its connection fails, which a real server will not
 * fail on cue.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeHolder {
  /** What the transaction does once the callback has settled. */
  finish: (callback: Promise<unknown>) => Promise<unknown>
  /** Rejects the whole `begin` when called, as a closed connection does. */
  connectionClosed: Promise<never> | null
  /** When set, the holder no longer answers `SELECT 1`. */
  gone: Error | null
  ended: number
}

const fake = vi.hoisted(() => ({
  holder: null as unknown as FakeHolder,
}))

vi.mock('postgres', () => ({
  default: () => ({
    begin: async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        unsafe: async (statement: string) => {
          if (fake.holder.gone && statement === 'SELECT 1') throw fake.holder.gone
          return /pg_try_advisory_xact_lock/.test(statement) ? [{ got: true }] : []
        },
      }
      const callback = fn(tx)
      callback.catch(() => {})
      const outcome = fake.holder.finish(callback)
      // postgres.js ends a transaction the moment its connection closes,
      // without waiting for the callback.
      return fake.holder.connectionClosed
        ? Promise.race([outcome, fake.holder.connectionClosed])
        : outcome
    },
    end: async () => {
      fake.holder.ended++
    },
  }),
}))

import { MigrationMutexLost, withTransactionMutex } from '../upgrade'

beforeEach(() => {
  fake.holder = { finish: (callback) => callback, connectionClosed: null, gone: null, ended: 0 }
})

function hooks() {
  return { abort: vi.fn(async () => {}), onReleaseError: vi.fn() }
}

describe('withTransactionMutex outcomes', () => {
  it('returns what the body returned, and closes the holder', async () => {
    const h = hooks()
    await expect(withTransactionMutex('postgres://x', async () => 'done', h)).resolves.toBe('done')
    expect(h.abort).not.toHaveBeenCalled()
    expect(h.onReleaseError).not.toHaveBeenCalled()
    expect(fake.holder.ended).toBe(1)
  })

  it('returns the result and warns when the body finished and only the commit failed', async () => {
    const commitFailed = new Error('server closed the connection unexpectedly')
    fake.holder.finish = async (callback) => {
      await callback
      throw commitFailed
    }
    const h = hooks()
    await expect(withTransactionMutex('postgres://x', async () => 'done', h)).resolves.toBe('done')
    expect(h.onReleaseError).toHaveBeenCalledWith(commitFailed)
    expect(h.abort).not.toHaveBeenCalled()
  })

  it("reports the body's own error when the holder's rollback failed as well", async () => {
    const boom = new Error('relation "posts" does not exist')
    fake.holder.finish = async (callback) => {
      await callback.catch(() => {})
      throw new Error('rollback failed: connection closed')
    }
    const h = hooks()
    await expect(
      withTransactionMutex(
        'postgres://x',
        async () => {
          throw boom
        },
        h
      )
    ).rejects.toBe(boom)
    expect(h.onReleaseError).not.toHaveBeenCalled()
    expect(h.abort).not.toHaveBeenCalled()
  })

  it('stops the work and reports the mutex lost when the holder closes under a working body', async () => {
    let close!: (error: Error) => void
    fake.holder.connectionClosed = new Promise<never>((_, reject) => (close = reject))
    const h = hooks()
    let finishBody!: (value: string) => void
    const run = withTransactionMutex(
      'postgres://x',
      () => new Promise<string>((resolve) => (finishBody = resolve)),
      h
    )
    await new Promise((resolve) => setTimeout(resolve, 5))
    close(new Error('CONNECTION_CLOSED'))
    await expect(run).rejects.toBeInstanceOf(MigrationMutexLost)
    expect(h.abort).toHaveBeenCalledTimes(1)
    expect(h.onReleaseError).not.toHaveBeenCalled()
    finishBody('too late')
  })

  it('lets quiet work finish its statement in flight, then reports the mutex lost', async () => {
    // The index builds: killing one leaves an invalid index that the next run
    // rebuilds from nothing, so the build in flight is left to finish.
    let close!: (error: Error) => void
    fake.holder.connectionClosed = new Promise<never>((_, reject) => (close = reject))
    const h = hooks()
    const order: string[] = []
    let finishBuild!: () => void
    const run = withTransactionMutex(
      'postgres://x',
      ({ quietly, assertHeld }) =>
        quietly(async () => {
          await assertHeld()
          await new Promise<void>((resolve) => (finishBuild = resolve))
          order.push('build finished')
          await assertHeld()
          order.push('next build started')
        }),
      h
    )
    void run.catch(() => order.push('run rejected'))
    await new Promise((resolve) => setTimeout(resolve, 5))
    fake.holder.gone = new Error('CONNECTION_CLOSED')
    close(new Error('CONNECTION_CLOSED'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    // Still waiting for the build: not rejected, not aborted.
    expect(order).toEqual([])
    finishBuild()
    await expect(run).rejects.toBeInstanceOf(MigrationMutexLost)
    expect(order).toEqual(['build finished', 'run rejected'])
    expect(h.abort).not.toHaveBeenCalled()
  })

  it('interrupts a working body when the keepalive finds the holder gone', async () => {
    const h = hooks()
    const run = withTransactionMutex(
      'postgres://x',
      async () => {
        fake.holder.gone = new Error('CONNECTION_CLOSED')
        await new Promise(() => {})
      },
      { ...h, keepaliveMs: 5 }
    )
    await expect(run).rejects.toBeInstanceOf(MigrationMutexLost)
    expect(h.abort).toHaveBeenCalledTimes(1)
  })

  it('reports the mutex lost when a step asked and the holder did not answer', async () => {
    const h = hooks()
    const gone = new Error('CONNECTION_CLOSED')
    const afterAsking = vi.fn()
    const run = withTransactionMutex(
      'postgres://x',
      async ({ assertHeld }) => {
        await assertHeld()
        fake.holder.gone = gone
        await assertHeld()
        afterAsking()
      },
      h
    )
    await expect(run).rejects.toMatchObject({ name: 'MigrationMutexLost', cause: gone })
    expect(afterAsking).not.toHaveBeenCalled()
    // The step stopped where it stood: nothing is in flight to interrupt.
    expect(h.abort).not.toHaveBeenCalled()
  })
})
