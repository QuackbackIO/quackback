/**
 * Plan limit choosers against a real database.
 * a choice is validated, stored, honoured after the deadline, and survives a
 * later read. Also the defaults when nobody chooses.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type WorkspaceId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { boards, eq, inArray, posts, principal, sql } from '@/lib/server/db'
import { OSS_TIER_LIMITS } from '@/lib/server/domains/settings/tier-limits.types'

const race = vi.hoisted(() => ({ before: undefined as undefined | (() => Promise<void>) }))
vi.mock('@/lib/server/domains/settings/settings.plan-limits', async (original) => {
  const real = await original<typeof import('@/lib/server/domains/settings/settings.plan-limits')>()
  return {
    ...real,
    updatePlanLimitsState: async (change: Parameters<typeof real.updatePlanLimitsState>[0]) => {
      const hook = race.before
      race.before = undefined
      if (hook) await hook()
      return real.updatePlanLimitsState(change)
    },
  }
})

const cache = vi.hoisted(() => new Map<string, unknown>())

vi.mock('@/lib/server/cache', async (original) => ({
  ...(await original<typeof import('@/lib/server/cache')>()),
  cacheGet: async (key: string) => (cache.has(key) ? structuredClone(cache.get(key)) : null),
  cacheSet: async (key: string, value: unknown) => {
    cache.set(key, structuredClone(value))
  },
  cacheDel: async (...keys: string[]) => {
    for (const key of keys) cache.delete(key)
  },
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import {
  activeSendingDomainIds,
  evaluate,
  getPlanLimits,
  invalidatePlanLimits,
  isSendingDomainActive,
  isStatusComponentVisible,
  visibleStatusComponentIds,
} from '../plan-limits.service'
import {
  choiceRevision,
  setKeptBoard,
  setSeatHolders,
  setKeptSendingDomains,
  setVisibleStatusComponents,
} from '../plan-limits.choosers'
import {
  DAY,
  addOwner,
  addBoard,
  addSendingDomain,
  addStatusComponent,
  clearCounted,
  configure,
  ensureSettings,
  storedState,
} from './plan-limits.db-seed'

const fixture = await createDbTestFixture()
afterAll(fixture.close)

const afterDeadline = () => vi.setSystemTime(Date.now() + 8 * DAY)

describe.skipIf(!fixture.available)('plan limits choosers (real DB)', () => {
  let settingsId: WorkspaceId

  beforeEach(async () => {
    await fixture.begin()
    await testDb.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`)
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2030-04-01T09:00:00.000Z') })
    cache.clear()
    settingsId = await ensureSettings()
    await clearCounted(settingsId)
  })
  afterEach(async () => {
    race.before = undefined
    vi.useRealTimers()
    await invalidatePlanLimits()
    await fixture.rollback()
  })

  const current = async () => {
    await invalidatePlanLimits()
    return evaluate({ now: new Date(), persist: true })
  }

  it('keeps a board choice usable across new posts, but catches a changed read-only flag', async () => {
    const owner = await addOwner()
    const first = await addBoard('First', 0, new Date(0), owner)
    const second = await addBoard('Second', 0, new Date(1), owner)
    await configure(settingsId, {
      planBilling: true,
      tierLimits: { ...OSS_TIER_LIMITS, maxBoards: 1 },
    })
    const before = await current()
    const revision = choiceRevision('maxBoards', before)
    expect(before.view.openBoardIds).toEqual([first])
    await testDb
      .insert(posts)
      .values({ boardId: second, title: 'One more', content: 'Feedback', principalId: owner })
    const changed = await current()
    expect(changed.view.openBoardIds).toEqual([second])
    expect(choiceRevision('maxBoards', changed)).toBe(revision)
    expect(await setKeptBoard(first, revision)).toEqual({ ok: true })
    const saved = choiceRevision('maxBoards', await current())
    await testDb.update(boards).set({ readOnly: true }).where(eq(boards.id, second))
    await invalidatePlanLimits()
    await expect(setKeptBoard(first, saved)).rejects.toMatchObject({ code: 'STALE_LIMITS' })
  })

  it('allows a last sign-in to reorder defaults during grace but rejects a stale seat edit', async () => {
    await testDb
      .update(principal)
      .set({ role: 'user' })
      .where(inArray(principal.role, ['admin', 'member']))
    const owner = await addOwner()
    const first = await addOwner(new Date(1))
    const second = await addOwner(new Date(2))
    await testDb
      .update(principal)
      .set({ role: 'member' })
      .where(inArray(principal.id, [first, second]))
    await configure(settingsId, {
      planBilling: true,
      tierLimits: { ...OSS_TIER_LIMITS, maxTeamSeats: 2 },
    })
    const before = await current()
    const revision = choiceRevision('maxTeamSeats', before)
    expect(before.view.seatHolderIds).toEqual([owner, first])
    await testDb
      .update(principal)
      .set({ lastSsoSignInAt: new Date() })
      .where(eq(principal.id, second))
    const changed = await current()
    expect(changed.view.seatHolderIds).toEqual([owner, second])
    expect(choiceRevision('maxTeamSeats', changed)).toBe(revision)
    expect(await setSeatHolders([first], revision)).toEqual({ ok: true })
    await expect(setSeatHolders([second], revision)).rejects.toMatchObject({ code: 'STALE_LIMITS' })
    const saved = await current()
    expect(saved.view.seatHolderIds).toEqual([owner, first])
    expect(await setSeatHolders([second], choiceRevision('maxTeamSeats', saved))).toEqual({
      ok: true,
    })
  })

  describe('status components', () => {
    let first: string
    let second: string
    let third: string
    beforeEach(async () => {
      first = await addStatusComponent('Acme API', 0)
      second = await addStatusComponent('Acme Web', 1)
      third = await addStatusComponent('Acme Mail', 2)
      await configure(settingsId, {
        planBilling: true,
        tierLimits: { ...OSS_TIER_LIMITS, maxStatusComponents: 2 },
      })
    })

    it('competing edit between evaluation and the lock is refused', async () => {
      const initial = choiceRevision(
        'maxStatusComponents',
        await evaluate({ now: new Date(), persist: true })
      )
      // A teammate commits [second] after our evaluation but before our locked write.
      race.before = async () => {
        expect(await setVisibleStatusComponents([second])).toEqual({ ok: true })
      }
      await expect(setVisibleStatusComponents([third], initial)).rejects.toMatchObject({
        code: 'STALE_LIMITS',
      })
      expect((await getPlanLimits()).visibleStatusComponentIds?.[0]).toBe(second)
    })

    it('refuses a competing edit and an edit after the deadline using the original revision', async () => {
      const revision = async () =>
        choiceRevision('maxStatusComponents', await evaluate({ now: new Date(), persist: true }))
      const initial = await revision()
      expect(await setVisibleStatusComponents([third], initial)).toEqual({ ok: true })
      await expect(setVisibleStatusComponents([second], initial)).rejects.toMatchObject({
        code: 'STALE_LIMITS',
      })
      expect((await getPlanLimits()).visibleStatusComponentIds).toEqual([third, first])
      const updated = await revision()
      expect(updated).not.toEqual(initial)
      afterDeadline()
      await expect(setVisibleStatusComponents([second], updated)).rejects.toMatchObject({
        code: 'STALE_LIMITS',
      })
      expect(await setVisibleStatusComponents([second], await revision())).toEqual({ ok: true })
    })
    it('shows the first ones in display order by default, and all of them during the grace', async () => {
      expect((await getPlanLimits()).phase).toBe('grace')
      expect(await visibleStatusComponentIds()).toBeNull()
      expect(await isStatusComponentVisible(third)).toBe(true)
      afterDeadline()
      expect(await visibleStatusComponentIds()).toEqual([first, second])
      expect(await isStatusComponentVisible(third)).toBe(false)
    })

    it('stores and honours the chosen components after the deadline', async () => {
      expect(await setVisibleStatusComponents([third, first])).toEqual({ ok: true })
      expect((await storedState(settingsId))?.visibleStatusComponentIds).toEqual([third, first])
      afterDeadline()
      expect(await isStatusComponentVisible(third)).toBe(true)
      expect(await isStatusComponentVisible(first)).toBe(true)
      expect(await isStatusComponentVisible(second)).toBe(false)
      // A later read keeps the choice.
      await invalidatePlanLimits()
      expect((await getPlanLimits()).visibleStatusComponentIds).toEqual([third, first])
    })

    it('refuses more than the cap, an unknown component, and a cap that is not over', async () => {
      expect(await setVisibleStatusComponents([first, second, third])).toEqual({
        ok: false,
        reason: 'too_many',
      })
      expect(await setVisibleStatusComponents([createId('status_component')])).toEqual({
        ok: false,
        reason: 'unknown',
      })
      expect(await setKeptSendingDomains([])).toEqual({ ok: false, reason: 'not_over' })
      expect((await storedState(settingsId))?.visibleStatusComponentIds).toBeUndefined()
    })
  })

  describe('sending domains', () => {
    let older: string
    let pending: string
    let newer: string
    beforeEach(async () => {
      pending = await addSendingDomain('a.example.com', 'pending', new Date('2026-01-01'))
      older = await addSendingDomain('b.example.com', 'verified', new Date('2026-02-01'))
      newer = await addSendingDomain('c.example.com', 'verified', new Date('2026-03-01'))
      await configure(settingsId, {
        planBilling: true,
        tierLimits: { ...OSS_TIER_LIMITS, maxSendingDomains: 1 },
      })
    })

    it('keeps the oldest verified domain by default, after the deadline only', async () => {
      expect((await getPlanLimits()).issues.map((i) => i.key)).toEqual(['maxSendingDomains'])
      expect(await isSendingDomainActive(newer)).toBe(true)
      afterDeadline()
      expect(await activeSendingDomainIds()).toEqual([older])
      expect(await isSendingDomainActive(pending)).toBe(false)
      expect(await isSendingDomainActive(newer)).toBe(false)
    })

    it('stores and honours the chosen domain', async () => {
      expect(await setKeptSendingDomains([newer])).toEqual({ ok: true })
      afterDeadline()
      expect(await isSendingDomainActive(newer)).toBe(true)
      expect(await isSendingDomainActive(older)).toBe(false)
    })

    it('refuses more domains than the cap', async () => {
      expect(await setKeptSendingDomains([older, newer])).toEqual({ ok: false, reason: 'too_many' })
    })
  })
})
