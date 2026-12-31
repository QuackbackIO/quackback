/**
 * The start-up SECRET_KEY check, against values sealed by the production
 * writers: the auth library's own `symmetricEncrypt` for the signing key and
 * `encryptPlatformCredentials` for the derived-key sample. Nothing about the
 * opening side is doubled, so a wrong key fails here the way it fails in service.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { symmetricEncrypt } from 'better-auth/crypto'

const ORIGINAL_KEY = 'original-secret-key-at-least-32-characters-long'
const CHANGED_KEY = 'a-different-secret-key-at-least-32-characters'

const logSpies = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))
vi.mock('@/lib/server/logger', () => {
  const child = () => ({ ...logSpies, child })
  return { logger: { ...logSpies, child }, createLogger: () => ({ ...logSpies, child }) }
})

vi.mock('@/lib/server/config', () => ({
  config: { secretKey: ORIGINAL_KEY, isPooledTenancy: false },
}))

vi.mock('@/lib/server/db', () => ({
  db: { execute: vi.fn() },
  sql: (strings: TemplateStringsArray) => strings.join(''),
}))

const { db } = await import('@/lib/server/db')
const { encryptPlatformCredentials } = await import('@/lib/server/integrations/encryption')
const { checkSecretKeyAgainstStoredData, readStoredCiphertextSamples } =
  await import('../secret-key-check')

/** A signing key row as the auth library stores it, sealed under `secretKey`. */
async function sealedSigningKey(secretKey: string): Promise<string> {
  return JSON.stringify(await symmetricEncrypt({ key: secretKey, data: '{"kty":"OKP"}' }))
}

/** Platform credentials sealed by the production writer under the configured key. */
function sealedPlatformCredentials(): string {
  return encryptPlatformCredentials({ clientId: 'acme', clientSecret: 'acme-secret' })
}

const samples = (signingKey: string | null, platformCredentials: string | null) => async () => ({
  signingKey,
  platformCredentials,
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('checkSecretKeyAgainstStoredData', () => {
  it('is silent when the key opens what is stored', async () => {
    const read = samples(await sealedSigningKey(ORIGINAL_KEY), sealedPlatformCredentials())
    expect(await checkSecretKeyAgainstStoredData(read, ORIGINAL_KEY)).toBe('opened')
    expect(logSpies.error).not.toHaveBeenCalled()
    expect(logSpies.warn).not.toHaveBeenCalled()
  })

  it('uses the configured key by default', async () => {
    const read = samples(await sealedSigningKey(ORIGINAL_KEY), null)
    expect(await checkSecretKeyAgainstStoredData(read)).toBe('opened')
    expect(logSpies.error).not.toHaveBeenCalled()
  })

  it('logs one error naming SECRET_KEY when the key does not open the signing key', async () => {
    const read = samples(await sealedSigningKey(ORIGINAL_KEY), null)
    expect(await checkSecretKeyAgainstStoredData(read, CHANGED_KEY)).toBe('unopenable')
    expect(logSpies.error).toHaveBeenCalledTimes(1)
    const [fields, message] = logSpies.error.mock.calls[0]!
    expect(fields).toEqual({ sources: ['jwks.private_key'] })
    expect(message).toContain('SECRET_KEY')
    expect(message).toContain('docs/configuration.md')
  })

  it('logs one error when only the derived-key sample fails to open', async () => {
    const read = samples(null, sealedPlatformCredentials())
    expect(await checkSecretKeyAgainstStoredData(read, CHANGED_KEY)).toBe('unopenable')
    expect(logSpies.error).toHaveBeenCalledTimes(1)
    expect(logSpies.error.mock.calls[0]![0]).toEqual({
      sources: ['integration_platform_credentials.secrets'],
    })
  })

  it('logs a single error when both samples fail to open', async () => {
    const read = samples(await sealedSigningKey(ORIGINAL_KEY), sealedPlatformCredentials())
    expect(await checkSecretKeyAgainstStoredData(read, CHANGED_KEY)).toBe('unopenable')
    expect(logSpies.error).toHaveBeenCalledTimes(1)
    expect(logSpies.error.mock.calls[0]![0]).toEqual({
      sources: ['jwks.private_key', 'integration_platform_credentials.secrets'],
    })
  })

  it('reports a sample the key cannot open even when another sample opens', async () => {
    const read = samples(await sealedSigningKey(CHANGED_KEY), sealedPlatformCredentials())
    expect(await checkSecretKeyAgainstStoredData(read, CHANGED_KEY)).toBe('unopenable')
    expect(logSpies.error).toHaveBeenCalledTimes(1)
  })

  it('is silent when nothing is stored', async () => {
    expect(await checkSecretKeyAgainstStoredData(samples(null, null), CHANGED_KEY)).toBe(
      'nothing_stored'
    )
    expect(logSpies.error).not.toHaveBeenCalled()
  })

  it.each([
    ['an unsealed signing key', JSON.stringify({ kty: 'OKP' })],
    ['a value that is not JSON', 'not json'],
    ['an empty value', ''],
  ])('does not blame the key for %s', async (_label, stored) => {
    expect(await checkSecretKeyAgainstStoredData(samples(stored, null), CHANGED_KEY)).toBe(
      'nothing_stored'
    )
    expect(logSpies.error).not.toHaveBeenCalled()
  })

  it('does not blame the key, and does not throw, when the samples cannot be read', async () => {
    const read = async () => {
      throw new Error('connection refused')
    }
    expect(await checkSecretKeyAgainstStoredData(read, CHANGED_KEY)).toBe('not_checked')
    expect(logSpies.error).not.toHaveBeenCalled()
  })

  it('never logs the key or a stored value', async () => {
    const signingKey = await sealedSigningKey(ORIGINAL_KEY)
    await checkSecretKeyAgainstStoredData(samples(signingKey, null), CHANGED_KEY)
    const logged = JSON.stringify(logSpies.error.mock.calls)
    expect(logged).not.toContain(CHANGED_KEY)
    expect(logged).not.toContain(JSON.parse(signingKey))
  })
})

describe('readStoredCiphertextSamples', () => {
  it('reads the oldest row of each source', async () => {
    vi.mocked(db.execute)
      .mockResolvedValueOnce([{ sample: 'signing' }] as never)
      .mockResolvedValueOnce([{ sample: 'credentials' }] as never)
    expect(await readStoredCiphertextSamples()).toEqual({
      signingKey: 'signing',
      platformCredentials: 'credentials',
    })
    const [first, second] = vi.mocked(db.execute).mock.calls.map(([query]) => String(query))
    expect(first).toMatch(/FROM jwks\s+ORDER BY created_at ASC/)
    expect(second).toMatch(/FROM integration_platform_credentials[\s\S]+ORDER BY created_at ASC/)
  })

  it('treats a table that does not exist as holding nothing', async () => {
    vi.mocked(db.execute)
      .mockRejectedValueOnce(
        Object.assign(new Error('relation "jwks" does not exist'), { code: '42P01' })
      )
      .mockRejectedValueOnce(Object.assign(new Error('query failed'), { cause: { code: '42P01' } }))
    expect(await readStoredCiphertextSamples()).toEqual({
      signingKey: null,
      platformCredentials: null,
    })
  })

  it('lets any other database error through', async () => {
    vi.mocked(db.execute).mockRejectedValueOnce(new Error('connection refused'))
    await expect(readStoredCiphertextSamples()).rejects.toThrow('connection refused')
  })
})
