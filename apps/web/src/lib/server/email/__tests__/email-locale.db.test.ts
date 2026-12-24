/**
 * The language of an email to a person, on a real database: their chosen
 * language, then their detected language, then the main language, then
 * English. Neither the request's browser nor the sign-in provider's language
 * decides it. An address with no account gets the main language.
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
    const p = await person({ chosen: 'nl', detected: 'fr', accountLocale: 'pl' })
    expect(await recipientLocale({ principalId: p.principalId })).toBe('nl')
  })

  it('then the detected language, then the main language', async () => {
    const detected = await person({ detected: 'uk' })
    const neither = await person({})
    expect(await recipientLocale({ principalId: detected.principalId })).toBe('uk')
    expect(await recipientLocale({ principalId: neither.principalId })).toBe('de')
  })

  it("never takes the sign-in provider's language", async () => {
    const provider = await person({ accountLocale: 'pl-PL' })
    const both = await person({ detected: 'uk', accountLocale: 'pl-PL' })
    expect(await recipientLocale({ principalId: provider.principalId })).toBe('de')
    expect(await recipientLocale({ principalId: both.principalId })).toBe('uk')
  })

  it('never gives a customer the main language before their own, even with an old visitor rule', async () => {
    // A value stored while the main language could be shown to every visitor.
    hoisted.language = { mainLanguage: 'de', visitorLanguage: 'main' }
    const customer = await person({ detected: 'fr' })
    const chose = await person({ chosen: 'nl' })
    expect(await recipientLocale({ principalId: customer.principalId })).toBe('fr')
    expect(await recipientLocale({ principalId: chose.principalId })).toBe('nl')
  })

  it('leaves out the detected language for an alert about a sign-in', async () => {
    const p = await person({ detected: 'ru', accountLocale: 'nl' })
    expect(await recipientLocale({ userId: p.userId }, { skipDetected: true })).toBe('de')
    expect(await recipientLocale({ userId: p.userId })).toBe('ru')
  })

  it('finds a person by address, and gives an address with no account the main language', async () => {
    const p = await person({ chosen: 'th' })
    expect(await recipientLocale({ email: p.email.toUpperCase() })).toBe('th')
    expect(await recipientLocale({ email: 'nobody@example.com' })).toBe('de')
    hoisted.language = { mainLanguage: 'fr' }
    expect(await recipientLocale({ email: 'nobody@example.com' })).toBe('fr')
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
    expect(html).toContain('Dein Feedback hat jetzt den Status In Arbeit')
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
