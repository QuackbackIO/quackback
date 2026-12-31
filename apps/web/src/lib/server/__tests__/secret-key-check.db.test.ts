/**
 * The start-up SECRET_KEY check reading real rows. The sampling query is the
 * part a double cannot vouch for: which table and column it reads, and that it
 * takes the oldest row, which is the one written before any key change.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { symmetricEncrypt } from 'better-auth/crypto'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { jwks, sql } from '@/lib/server/db'

const ORIGINAL_KEY = 'original-secret-key-at-least-32-characters-long'
const CHANGED_KEY = 'a-different-secret-key-at-least-32-characters'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const { checkSecretKeyAgainstStoredData, readStoredCiphertextSamples } =
  await import('../secret-key-check')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: jwks.id }).from(jwks).limit(0)
  },
})

async function storeSigningKey(id: string, secretKey: string, createdAt: Date): Promise<void> {
  await testDb.insert(jwks).values({
    id,
    publicKey: '{"kty":"OKP"}',
    privateKey: JSON.stringify(await symmetricEncrypt({ key: secretKey, data: '{"kty":"OKP"}' })),
    createdAt,
  })
}

describe.skipIf(!fixture.available)('SECRET_KEY start-up check against stored rows', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.execute(sql`DELETE FROM jwks`)
    await testDb.execute(sql`DELETE FROM integration_platform_credentials`)
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('finds nothing to check on a database with nothing sealed', async () => {
    expect(await readStoredCiphertextSamples()).toEqual({
      signingKey: null,
      platformCredentials: null,
    })
    expect(await checkSecretKeyAgainstStoredData(undefined, CHANGED_KEY)).toBe('nothing_stored')
  })

  it('opens the stored signing key with the key it was sealed under', async () => {
    await storeSigningKey('key-1', ORIGINAL_KEY, new Date('2026-01-01T00:00:00Z'))
    expect(await checkSecretKeyAgainstStoredData(undefined, ORIGINAL_KEY)).toBe('opened')
  })

  it('reports a changed key against the stored signing key', async () => {
    await storeSigningKey('key-1', ORIGINAL_KEY, new Date('2026-01-01T00:00:00Z'))
    expect(await checkSecretKeyAgainstStoredData(undefined, CHANGED_KEY)).toBe('unopenable')
  })

  it('samples the oldest row, which a later key did not write', async () => {
    await storeSigningKey('key-old', ORIGINAL_KEY, new Date('2026-01-01T00:00:00Z'))
    await storeSigningKey('key-new', CHANGED_KEY, new Date('2026-06-01T00:00:00Z'))
    expect(await checkSecretKeyAgainstStoredData(undefined, CHANGED_KEY)).toBe('unopenable')
    expect(await checkSecretKeyAgainstStoredData(undefined, ORIGINAL_KEY)).toBe('opened')
  })
})
