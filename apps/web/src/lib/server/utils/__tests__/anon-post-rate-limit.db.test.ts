/**
 * The anonymous idea limit, against a real server: the slot is reserved by one
 * atomic bucket increment keyed on the submitting address, so a concurrent
 * burst cannot overshoot it, and moving to another address neither carries the
 * spend along nor charges the address left behind.
 */
import { afterAll, beforeAll, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { RateLimitError } from '@/lib/shared/errors'
import {
  cleanupWorkspaces,
  closeHarness,
  ensureKvSchema,
  testDb,
  testSql,
  withRealWorkspace,
  workspacePair,
} from '@/lib/server/kv/__tests__/harness'
import { ANON_POST_RATE_LIMIT, prepareAnonPostCharge } from '../anon-rate-limit'

const [T, U] = workspacePair()

beforeAll(ensureKvSchema)
afterAll(async () => {
  await cleanupWorkspaces(T, U)
  await closeHarness()
})

/** An address no other run on this machine is using. */
function address(): string {
  const [a, b] = [randomUUID().slice(0, 4), randomUUID().slice(0, 4)]
  return `2001:db8::${a}:${b}`
}

async function submit(ip: string): Promise<boolean> {
  try {
    const charge = await prepareAnonPostCharge(ip)
    await testDb().transaction(charge)
    return true
  } catch (error) {
    if (error instanceof RateLimitError) return false
    throw error
  }
}

it('enforces the limit even if every request passes the early check', async () => {
  const ip = address()
  await withRealWorkspace(T, async () => {
    const charges = await Promise.all(
      Array.from({ length: ANON_POST_RATE_LIMIT + 1 }, () => prepareAnonPostCharge(ip))
    )
    const results = await Promise.allSettled(charges.map((charge) => testDb().transaction(charge)))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(ANON_POST_RATE_LIMIT)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'RATE_LIMITED', statusCode: 429, retryAfter: expect.any(Number) },
    })
    await expect(prepareAnonPostCharge(ip)).rejects.toMatchObject({ code: 'RATE_LIMITED' })
  })
})

it('leaves every slot available when the post rolls back', async () => {
  const ip = address()
  await withRealWorkspace(T, async () => {
    const charge = await prepareAnonPostCharge(ip)
    const failure = new Error('subscription failed')
    await expect(
      testDb().transaction(async (tx) => {
        await charge(tx)
        throw failure
      })
    ).rejects.toBe(failure)
    for (let i = 0; i < ANON_POST_RATE_LIMIT; i++) expect(await submit(ip)).toBe(true)
    expect(await submit(ip)).toBe(false)
  })
})

it('bounds preparation even when none of the attempts reaches an insert', async () => {
  const ip = address()
  await withRealWorkspace(T, async () => {
    for (let i = 0; i < 2 * ANON_POST_RATE_LIMIT; i++) await prepareAnonPostCharge(ip)
    await expect(prepareAnonPostCharge(ip)).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      statusCode: 429,
      retryAfter: expect.any(Number),
    })
  })
})

it('admits exactly the limit from a concurrent burst at one address', async () => {
  const ip = address()
  const results = await Promise.all(
    Array.from({ length: 20 }, () => withRealWorkspace(T, () => submit(ip)))
  )
  expect(results.filter(Boolean)).toHaveLength(ANON_POST_RATE_LIMIT)
})

it('waits for the later reset when both limits are full', async () => {
  const ip = address()
  await withRealWorkspace(T, async () => {
    for (let i = 0; i < ANON_POST_RATE_LIMIT; i++) await prepareAnonPostCharge(ip)
    for (let i = 0; i < ANON_POST_RATE_LIMIT; i++) expect(await submit(ip)).toBe(true)
    // A failed attempt may start an earlier window, which can roll over while
    // the posting window is still active.
    await testSql()`UPDATE rate_bucket SET window_expires_at = now() + interval '2 minutes'
      WHERE workspace_key = ${T} AND key = ${'anon:post:ip:' + ip}`
    const error = await prepareAnonPostCharge(ip).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(RateLimitError)
    expect((error as RateLimitError).retryAfter).toBeGreaterThan(3000)
  })
})

it('charges only the address an idea was submitted from', async () => {
  const office = address()
  const home = address()
  for (let i = 0; i < ANON_POST_RATE_LIMIT; i++) {
    expect(await withRealWorkspace(T, () => submit(home))).toBe(true)
  }
  expect(await withRealWorkspace(T, () => submit(home))).toBe(false)
  // The same visitor moving on does not spend the address they left.
  expect(await withRealWorkspace(T, () => submit(office))).toBe(true)
})

it('keeps one workspace from spending another workspace budget', async () => {
  const ip = address()
  for (let i = 0; i < ANON_POST_RATE_LIMIT; i++) {
    await withRealWorkspace(T, () => submit(ip))
  }
  expect(await withRealWorkspace(T, () => submit(ip))).toBe(false)
  expect(await withRealWorkspace(U, () => submit(ip))).toBe(true)
})
