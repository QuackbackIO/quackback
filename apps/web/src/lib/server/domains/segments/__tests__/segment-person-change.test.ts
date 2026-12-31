import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PrincipalId, UserId } from '@quackback/ids'

const evaluate = vi.hoisted(() => vi.fn())
vi.mock('../segment-person.evaluation', () => ({ evaluateDynamicSegmentsForPrincipal: evaluate }))

const findPrincipal = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: { query: { principal: { findFirst: findPrincipal } } },
}))

const log = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => ({ ...log, warn: vi.fn(), debug: vi.fn() }) },
}))

import { reevaluateSegmentsForPerson } from '../segment-person-change'
import { runInAfterCommitFrame } from '@/lib/server/workspaces/after-commit'

const P = 'principal_01kseg000000000000000000a' as PrincipalId
const U = 'user_01kseg000000000000000000000a' as UserId

beforeEach(() => {
  vi.clearAllMocks()
  evaluate.mockResolvedValue({ added: [], removed: [], deferred: [] })
  findPrincipal.mockResolvedValue({ id: P })
})

describe('reevaluateSegmentsForPerson', () => {
  it('reads nothing when no field changed', async () => {
    await reevaluateSegmentsForPerson({ userId: U }, [], 'test')
    expect(findPrincipal).not.toHaveBeenCalled()
    expect(evaluate).not.toHaveBeenCalled()
  })

  it("resolves a user's principal and passes the changed fields once each", async () => {
    await reevaluateSegmentsForPerson({ userId: U }, ['email', 'email', 'name'], 'test')
    expect(evaluate).toHaveBeenCalledWith(P, ['email', 'name'])
  })

  it('logs one line naming the person, the segments and the trigger when membership moved', async () => {
    evaluate.mockResolvedValue({ added: ['segment_a'], removed: ['segment_b'] })
    await reevaluateSegmentsForPerson({ principalId: P }, ['country'], 'country_capture')
    expect(log.info).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenCalledWith(
      expect.objectContaining({
        principal_id: P,
        added: ['segment_a'],
        removed: ['segment_b'],
        trigger: 'country_capture',
      }),
      expect.any(String)
    )
  })

  it('stays quiet when nothing moved', async () => {
    await reevaluateSegmentsForPerson({ principalId: P }, ['country'], 'country_capture')
    expect(log.info).not.toHaveBeenCalled()
  })

  it('swallows and logs an evaluator failure', async () => {
    evaluate.mockRejectedValue(new Error('boom'))
    await expect(
      reevaluateSegmentsForPerson({ principalId: P }, ['email'], 'identify')
    ).resolves.toBeUndefined()
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ trigger: 'identify', principal_id: P }),
      expect.any(String)
    )
  })

  it('inside a transaction, waits for the commit', async () => {
    const order: string[] = []
    evaluate.mockImplementation(async () => {
      order.push('evaluated')
      return { added: [], removed: [] }
    })
    await runInAfterCommitFrame(async () => {
      await reevaluateSegmentsForPerson({ principalId: P }, ['email'], 'test')
      order.push('transaction body done')
    })
    expect(order).toEqual(['transaction body done', 'evaluated'])
  })

  it('drops the work when the transaction rolls back', async () => {
    await expect(
      runInAfterCommitFrame(async () => {
        await reevaluateSegmentsForPerson({ principalId: P }, ['email'], 'test')
        throw new Error('rollback')
      })
    ).rejects.toThrow('rollback')
    expect(evaluate).not.toHaveBeenCalled()
  })
})
