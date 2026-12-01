/**
 * The language of an email to a person, on a real database: their chosen
 * language first; then the browser of the request the email answers; then
 * the detected and sign-in provider languages; then the main language, which
 * is only a default. An address with no account gets the same order.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'
import { renderToStaticMarkup } from 'react-dom/server'
import { NewSignInEmail, StatusChangeEmail } from '@quackback/email'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { principal, user } from '@/lib/server/db'

const hoisted = vi.hoisted(() => ({
  language: { mainLanguage: 'de' } as Record<string, string>,
  settingsFail: false,
}))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getLanguageConfig: async () => {
    if (hoisted.settingsFail) throw new Error('settings unreadable')
    return hoisted.language
  },
}))

import { emailLocaleFor, recipientLocale } from '../email-locale'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id, detected: user.detectedLocale }).from(user).limit(0)
  },
})

async function person(opts: {
  role?: 'user' | 'admin'
  chosen?: string | null
  detected?: string | null
  accountLocale?: string | null
}): Promise<{ principalId: PrincipalId; userId: UserId; email: string }> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  const email = `${userId}@example.com`
  await testDb.insert(user).values({
    id: userId,
    name: 'Sam',
    email,
    preferredLanguage: opts.chosen ?? null,
    detectedLocale: opts.detected ?? null,
    locale: opts.accountLocale ?? null,
  })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: opts.role ?? 'user',
    type: 'user',
    displayName: 'Sam',
    createdAt: new Date(),
  })
  return { principalId, userId, email }
}

describe.skipIf(!fixture.available)('an email reader language (real DB, rolled back)', () => {
  beforeEach(async () => {
    await fixture.begin()
    hoisted.language = { mainLanguage: 'de' }
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it("takes the person's chosen language first", async () => {
    const p = await person({ chosen: 'nl', detected: 'fr' })
    expect(await recipientLocale({ principalId: p.principalId }, { acceptLanguage: 'pl' })).toBe(
      'nl'
    )
  })

  it('never gives a customer the main language before their own, even with an old visitor rule', async () => {
    // A value stored while the main language could be shown to every visitor.
    hoisted.language = { mainLanguage: 'de', visitorLanguage: 'main' }
    const customer = await person({ detected: 'fr' })
    const chose = await person({ chosen: 'nl' })
    expect(await recipientLocale({ principalId: customer.principalId })).toBe('fr')
    expect(
      await recipientLocale({ principalId: customer.principalId }, { acceptLanguage: 'es' })
    ).toBe('es')
    expect(await recipientLocale({ principalId: chose.principalId })).toBe('nl')
  })

  it("takes the request's browser before the detected language", async () => {
    const p = await person({ detected: 'fr' })
    expect(await recipientLocale({ userId: p.userId }, { acceptLanguage: 'es-ES' })).toBe('es')
    expect(await recipientLocale({ userId: p.userId })).toBe('fr')
  })

  it('takes the detected language, then the sign-in provider language, then the main language', async () => {
    const detected = await person({ detected: 'uk', accountLocale: 'pl-PL' })
    const provider = await person({ accountLocale: 'pl-PL' })
    const neither = await person({})
    expect(await recipientLocale({ principalId: detected.principalId })).toBe('uk')
    expect(await recipientLocale({ principalId: provider.principalId })).toBe('pl')
    expect(await recipientLocale({ principalId: neither.principalId })).toBe('de')
  })

  it('leaves out the detected language for an alert about a sign-in', async () => {
    const p = await person({ detected: 'ru', accountLocale: 'nl' })
    expect(await recipientLocale({ userId: p.userId }, { skipDetected: true })).toBe('nl')
    expect(await recipientLocale({ userId: p.userId })).toBe('ru')
  })

  it('finds a person by address, and gives an address with no account the browser, then the main language', async () => {
    const p = await person({ chosen: 'th' })
    expect(await recipientLocale({ email: p.email.toUpperCase() })).toBe('th')
    expect(await recipientLocale({ email: 'nobody@example.com' })).toBe('de')
    hoisted.language = { mainLanguage: 'fr', visitorLanguage: 'main' }
    expect(await recipientLocale({ email: 'nobody@example.com' }, { acceptLanguage: 'es' })).toBe(
      'es'
    )
  })

  it('falls back to the main language when the person cannot be read', async () => {
    // A malformed id makes the person's read throw.
    const reader = { principalId: 'not a principal id' }
    expect(await recipientLocale(reader)).toBe('de')
  })

  it("keeps the person's own language when the settings cannot be read", async () => {
    const { principalId } = await person({ detected: 'fr' })
    hoisted.settingsFail = true
    try {
      expect(await recipientLocale({ principalId })).toBe('fr')
    } finally {
      hoisted.settingsFail = false
    }
  })

  it('writes the email in that language and keeps the words people wrote', async () => {
    const de = await emailLocaleFor('de')
    const html = renderToStaticMarkup(
      StatusChangeEmail({
        postTitle: 'Dark mode please',
        postUrl: 'https://acme.example/p/1',
        previousStatus: 'Open',
        newStatus: 'In Arbeit',
        organizationName: 'Acme',
        unsubscribeUrl: 'https://acme.example/u',
        isPostAuthor: true,
        i18n: de,
      })
    )
    expect(html).toContain('lang="de"')
    expect(html).toContain('Dein Feedback ist jetzt In Arbeit!')
    expect(html).toContain('Feedback ansehen')
    expect(html).toContain('Dark mode please')
    expect(html).not.toContain('View feedback')
  })

  it('writes a teammate alert in that language', async () => {
    const pl = await emailLocaleFor('pl')
    const html = renderToStaticMarkup(
      NewSignInEmail({ workspaceName: 'Acme', occurredAt: 'now', ssoEnforced: true, i18n: pl })
    )
    expect(html).toContain('lang="pl"')
    expect(html).toContain('Nowe logowanie na Twoje konto')
    expect(html).not.toContain('New sign-in to your account')
  })
})
