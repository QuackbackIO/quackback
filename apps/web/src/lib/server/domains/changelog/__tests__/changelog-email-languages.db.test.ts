// @vitest-environment node
/**
 * The changelog announcement email in each subscriber's language, against the
 * real database (rolled back per test): the count by language the editor
 * shows is the send (the same people under segment targeting, an unsubscribe
 * and a block), each person's language follows the one-email order, and each
 * email carries the entry's published version in its language, else the
 * entry's own text marked with its language.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const languages = vi.hoisted(() => ({
  mainLanguage: 'en',
  extra: ['de', 'fr'] as string[],
}))
vi.mock('@/lib/server/domains/settings/supported-languages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/supported-languages')>()),
  getSupportedLanguages: async () => ({
    defaultLanguage: languages.mainLanguage,
    extra: languages.extra,
  }),
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getLanguageConfig: async () => ({ mainLanguage: languages.mainLanguage }),
  isFeatureEnabled: async () => true,
}))
vi.mock('@/lib/server/domains/settings/settings.changelog', () => ({
  getChangelogSettings: async () => ({ audience: 'public', emailsDisabled: false }),
}))
vi.mock('@/lib/server/domains/channel-accounts/sender-resolver', () => ({
  resolveSender: vi.fn().mockResolvedValue(null),
}))
vi.mock('@/lib/server/domains/subscriptions/subscription.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/subscriptions/subscription.service')
  >()),
  getSubscribersForEvent: vi.fn().mockResolvedValue([]),
  batchGenerateChangelogUnsubscribeTokens: vi
    .fn()
    .mockImplementation(async (ids: string[]) => new Map(ids.map((id) => [id, `tok-${id}`]))),
}))

import {
  changelogEntries,
  changelogSubscriptions,
  principal,
  segments,
  user,
  userSegments,
} from '@/lib/server/db'
import { createId, type ChangelogId, type PrincipalId, type SegmentId } from '@quackback/ids'
import { getChangelogSubscriberTargets } from '@/lib/server/events/targets'
import type { EventData } from '@/lib/server/events/types'
import { recipientLocale, recipientLocalesBatch } from '@/lib/server/email/email-locale'
import { previewChangelogEmailAudience } from '../changelog-email-audience'
import { changelogEmailText } from '../changelog-email-version'
import {
  setChangelogTranslationStatus,
  upsertChangelogTranslation,
} from '../changelog-translations.service'

const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ENTRY = createId('changelog') as ChangelogId
const SEGMENT = createId('segment') as SegmentId
const AUTHOR = createId('principal') as PrincipalId

/** Subscribers, each with what decides their email language. */
const PEOPLE = {
  german: { chosen: 'de', detected: null },
  french: { chosen: null, detected: 'fr-FR' },
  plain: { chosen: null, detected: null },
  blocked: { chosen: 'de', detected: null },
  unsubscribed: { chosen: 'de', detected: null },
  outsider: { chosen: 'de', detected: null },
} as const
type Person = keyof typeof PEOPLE
const ids = {} as Record<Person, PrincipalId>

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogEntries.id }).from(changelogEntries).limit(0)
  },
})

const event = {
  type: 'changelog.published',
  actor: { type: 'user', principalId: AUTHOR, displayName: 'Author' },
  data: {
    changelog: {
      id: ENTRY,
      title: 'Dark mode',
      contentPreview: 'Dark mode is here.',
      contentHtml: '<p>Dark mode is here.</p>',
      publishedAt: new Date().toISOString(),
      linkedPostCount: 0,
    },
  },
} as EventData

const context = {
  workspaceName: 'Acme',
  portalBaseUrl: 'https://portal.example.com',
  logoUrl: null,
}

describe.skipIf(!fixture.available)('the changelog email in each language', () => {
  beforeEach(async () => {
    await fixture.begin()
    languages.mainLanguage = 'en'
    languages.extra = ['de', 'fr']
    await testDb.insert(segments).values({ id: SEGMENT, name: `cl-${run}`, slug: `cl-${run}` })
    await testDb.insert(principal).values({ id: AUTHOR, createdAt: new Date() })
    for (const [name, facts] of Object.entries(PEOPLE) as [Person, (typeof PEOPLE)[Person]][]) {
      const userId = createId('user')
      ids[name] = createId('principal') as PrincipalId
      await testDb.insert(user).values({
        id: userId,
        name,
        email: `${name}-${run}@example.com`,
        preferredLanguage: facts.chosen,
        detectedLocale: facts.detected,
      })
      await testDb.insert(principal).values({
        id: ids[name],
        userId,
        createdAt: new Date(),
        ...(name === 'blocked' ? { blockedAt: new Date() } : {}),
      })
      await testDb.insert(changelogSubscriptions).values({
        principalId: ids[name],
        source: 'admin' as const,
        ...(name === 'unsubscribed' ? { unsubscribedAt: new Date() } : {}),
      })
      if (name !== 'outsider') {
        await testDb
          .insert(userSegments)
          .values({ principalId: ids[name], segmentId: SEGMENT, addedBy: 'manual' })
      }
    }
    await testDb.insert(changelogEntries).values({
      id: ENTRY,
      title: 'Dark mode',
      content: 'Dark mode is here.',
      principalId: AUTHOR,
      publishedAt: new Date(Date.now() - 60_000),
      segmentIds: [SEGMENT],
    })
    await upsertChangelogTranslation(ENTRY, {
      locale: 'de',
      title: 'Dunkelmodus',
      content: 'Der Dunkelmodus ist da.',
      status: 'published',
    })
    // A French draft: French readers still get English.
    await upsertChangelogTranslation(ENTRY, { locale: 'fr', title: 'Mode sombre', content: 'Là.' })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('counts by language exactly the people the send emails', async () => {
    const targets = await getChangelogSubscriberTargets(event, context)
    const emailed = targets
      .filter((t) => t.type === 'email')
      .map((t) => (t.target as { principalId: string }).principalId)
      .sort()
    expect(emailed).toEqual([ids.german, ids.french, ids.plain].sort())
    expect(
      targets
        .filter((t) => t.type === 'email')
        .map((t) => (t.config as { changelogId?: string }).changelogId)
    ).toEqual([ENTRY, ENTRY, ENTRY])

    const audience = await previewChangelogEmailAudience(ENTRY, AUTHOR)
    expect(audience).toEqual({
      total: emailed.length,
      ownLocale: 'en',
      languages: [
        { locale: 'de', count: 1, hasVersion: true },
        { locale: 'en', count: 1, hasVersion: true },
        { locale: 'fr', count: 1, hasVersion: false },
      ],
    })
  })

  it("follows the editor's unsaved targeting", async () => {
    const everyone = await previewChangelogEmailAudience(ENTRY, AUTHOR, { segmentIds: [] })
    // The outsider joins; the blocked and unsubscribed people stay out.
    expect(everyone?.languages.find((l) => l.locale === 'de')?.count).toBe(2)
  })

  it('gives each person the language one email would', async () => {
    const batch = await recipientLocalesBatch(Object.values(ids))
    for (const id of Object.values(ids)) {
      expect(batch.get(id)).toBe(await recipientLocale({ principalId: id }))
    }
    expect(batch.get(ids.french)).toBe('fr')
    expect(batch.get(ids.plain)).toBe('en')
  })

  it('sends the published version in the email language, else the entry marked with its own', async () => {
    expect(await changelogEmailText(ENTRY, 'de')).toMatchObject({
      title: 'Dunkelmodus',
      contentPreview: 'Der Dunkelmodus ist da.',
    })
    expect((await changelogEmailText(ENTRY, 'de'))?.contentLang).toBeUndefined()
    expect((await changelogEmailText(ENTRY, 'de'))?.contentHtml).toContain('Dunkelmodus ist da')

    expect(await changelogEmailText(ENTRY, 'fr')).toMatchObject({
      title: 'Dark mode',
      contentLang: 'en',
    })

    // Published after the announcement, before the email: the email carries it.
    await setChangelogTranslationStatus(ENTRY, 'fr', 'published')
    expect(await changelogEmailText(ENTRY, 'fr')).toMatchObject({ title: 'Mode sombre' })

    // A language the changelog no longer offers gets the entry's own text.
    languages.extra = ['fr']
    expect(await changelogEmailText(ENTRY, 'de')).toMatchObject({
      title: 'Dark mode',
      contentLang: 'en',
    })
  })
})
