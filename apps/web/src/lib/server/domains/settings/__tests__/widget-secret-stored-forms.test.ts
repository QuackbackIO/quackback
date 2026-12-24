/**
 * The widget signing secret is readable whether the column holds it plain or
 * sealed. Sealing and opening use the real encryption module, and the proof of
 * a correct read is the one that matters in service: a token signed by the
 * host app with the plain secret verifies against what the reader returns.
 */
import { createCipheriv, randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const SECRET_KEY = 'widget-secret-test-key-at-least-32-characters'
const OTHER_KEY = 'another-install-key-at-least-32-characters-long'

vi.mock('@/lib/server/config', () => ({
  config: { secretKey: SECRET_KEY },
}))

const settingsRow = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }))
vi.mock('../settings.helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings.helpers')>()),
  requireSettings: async () => settingsRow.current,
  requireSettingsCached: async () => settingsRow.current,
}))

const { derivePurposeKey } = await import('@/lib/server/encryption')
const { createWidgetIdentityToken, verifyHS256JWT } =
  await import('@/lib/server/widget/identity-token')
const { isPlainWidgetSecret } = await import('@/lib/shared/widget/stored-secret')
const {
  encryptWidgetSecret,
  readStoredWidgetSecret,
  WidgetSecretUnreadableError,
  WIDGET_SECRET_UNREADABLE_MESSAGE,
} = await import('../widget-secret-encryption')
const { ensureWidgetSecret, generateWidgetSecret, getWidgetSecret } =
  await import('../settings.widget')

/** The secret sealed in the storage format under another install's key. */
function sealedUnderOtherKey(secret: string): string {
  const key = derivePurposeKey(OTHER_KEY, '_', 'widget-secret')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
  const body = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), body].map((part) => part.toString('base64url')).join('.')
}

function store(widgetSecret: string | null): void {
  settingsRow.current = { id: 'settings_1', widgetSecret }
}

/** A token as the host app signs it: with the plain secret it was shown. */
function hostToken(plainSecret: string): string {
  return createWidgetIdentityToken({ id: 'user_1', email: 'you@example.com' }, plainSecret)
}

beforeEach(() => {
  settingsRow.current = null
})

describe('isPlainWidgetSecret', () => {
  it('recognises a generated secret', () => {
    expect(isPlainWidgetSecret(generateWidgetSecret())).toBe(true)
  })

  it('does not take a sealed secret for a plain one', () => {
    expect(isPlainWidgetSecret(encryptWidgetSecret(generateWidgetSecret()))).toBe(false)
  })

  it('does not take a sealed value that happens to begin with the prefix for a plain one', () => {
    expect(isPlainWidgetSecret('wgt_AAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.AAAA')).toBe(false)
  })
})

describe('readStoredWidgetSecret', () => {
  it('returns a plain stored secret as it is', () => {
    const secret = generateWidgetSecret()
    expect(readStoredWidgetSecret(secret)).toBe(secret)
  })

  it('opens a sealed stored secret', () => {
    const secret = generateWidgetSecret()
    const sealed = encryptWidgetSecret(secret)
    expect(sealed).not.toContain(secret)
    expect(readStoredWidgetSecret(sealed)).toBe(secret)
  })

  it.each([
    ['sealed under another key', () => sealedUnderOtherKey(generateWidgetSecret())],
    ['in no known form', () => 'not-a-secret'],
    ['three parts that are not ciphertext', () => 'a.b.c'],
  ])('tells the admin to regenerate a value %s', (_label, stored) => {
    let thrown: unknown
    try {
      readStoredWidgetSecret(stored())
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(WidgetSecretUnreadableError)
    expect((thrown as Error).message).toBe(WIDGET_SECRET_UNREADABLE_MESSAGE)
    expect((thrown as Error).message).toContain('Regenerate')
  })
})

describe('getWidgetSecret', () => {
  it('verifies a host token against a plain stored secret', async () => {
    const secret = generateWidgetSecret()
    store(secret)
    const read = await getWidgetSecret()
    expect(verifyHS256JWT(hostToken(secret), read!)).toMatchObject({ email: 'you@example.com' })
  })

  it('verifies a host token against a sealed stored secret', async () => {
    const secret = generateWidgetSecret()
    store(encryptWidgetSecret(secret))
    const read = await getWidgetSecret()
    expect(read).toBe(secret)
    expect(verifyHS256JWT(hostToken(secret), read!)).toMatchObject({ email: 'you@example.com' })
  })

  it('returns null when no secret is stored', async () => {
    store(null)
    expect(await getWidgetSecret()).toBeNull()
  })

  it('fails with the regenerate message when the stored secret does not open', async () => {
    store(sealedUnderOtherKey(generateWidgetSecret()))
    await expect(getWidgetSecret()).rejects.toMatchObject({
      code: 'WIDGET_SECRET_UNREADABLE',
      message: WIDGET_SECRET_UNREADABLE_MESSAGE,
    })
  })
})

describe('ensureWidgetSecret', () => {
  it('returns a sealed stored secret opened', async () => {
    const secret = generateWidgetSecret()
    store(encryptWidgetSecret(secret))
    expect(await ensureWidgetSecret()).toBe(secret)
  })

  it('fails, and does not mint a replacement, when the stored secret does not open', async () => {
    const stored = sealedUnderOtherKey(generateWidgetSecret())
    store(stored)
    await expect(ensureWidgetSecret()).rejects.toMatchObject({
      code: 'WIDGET_SECRET_UNREADABLE',
      message: WIDGET_SECRET_UNREADABLE_MESSAGE,
    })
    expect(settingsRow.current?.widgetSecret).toBe(stored)
  })
})
