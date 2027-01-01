// @vitest-environment node
/**
 * "Translate with AI" on a changelog entry, against the real database with
 * the model stubbed: the answer becomes a draft that readers never see, an
 * existing version is never replaced, and the plan, the model and the AI
 * allowance are each respected before any call.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { lines } from '../../ai/__tests__/capture-logs'

vi.mock('@/lib/server/logger', () => import('../../ai/__tests__/capture-logs'))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const ai = vi.hoisted(() => ({
  model: 'test-model' as string | null,
  planHasIt: true,
  call: vi.fn(),
}))
vi.mock('@/lib/server/domains/ai/translate-call', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/translate-call')>()),
  translationModelFor: () => ai.model,
  callTranslationModel: ai.call,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  isFeatureLive: async () => ai.planHasIt,
}))
vi.mock('@/lib/server/domains/settings/supported-languages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/supported-languages')>()),
  getSupportedLanguages: async () => ({ defaultLanguage: 'en', extra: ['de', 'fr'] }),
}))

import { changelogEntries, changelogEntryTranslations, eq } from '@/lib/server/db'
import { createId, type ChangelogId } from '@quackback/ids'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { AiAllowanceExhaustedError } from '@/lib/server/domains/ai/translate-call'
import { getPublicChangelogById } from '../changelog.public'
import { changelogReaderFor } from '../changelog-reader-version'
import {
  buildChangelogTranslationPrompt,
  translateChangelogEntry,
} from '../changelog-translate.service'
import {
  getChangelogTranslation,
  upsertChangelogTranslation,
} from '../changelog-translations.service'

const ENTRY = createId('changelog') as ChangelogId

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogEntryTranslations.id }).from(changelogEntryTranslations).limit(0)
  },
})

describe('buildChangelogTranslationPrompt', () => {
  it('names the language, keeps the tokens and asks for the title and body as JSON', () => {
    const { system, user } = buildChangelogTranslationPrompt({
      title: 'Dark mode',
      content: 'Open **Settings** ⟦C0⟧',
      locale: 'de',
    })
    expect(system).toContain('into the locale "de"')
    expect(system).toContain('⟦C0⟧')
    expect(system).toContain('"title": "string"')
    expect(JSON.parse(user)).toEqual({ title: 'Dark mode', content: 'Open **Settings** ⟦C0⟧' })
  })
})

describe.skipIf(!fixture.available)('translating a changelog entry with AI', () => {
  beforeEach(async () => {
    await fixture.begin()
    ai.model = 'test-model'
    ai.planHasIt = true
    ai.call.mockReset()
    await testDb.insert(changelogEntries).values({
      id: ENTRY,
      title: 'Dark mode',
      content: 'Dark mode is here. Run `qb theme dark`.',
      publishedAt: new Date(Date.now() - 60_000),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('writes a checked draft that readers do not see until it is published', async () => {
    ai.call.mockImplementation(async ({ user }: { user: string }) => {
      const { content } = JSON.parse(user) as { content: string }
      // The code arrives as a token the answer keeps; only the words change.
      return { title: 'Dunkelmodus', content: content.replace('Dark mode is here.', 'Er ist da.') }
    })

    const outcome = await translateChangelogEntry(ENTRY, 'de')

    expect(outcome).toEqual({ kind: 'draft', check: { ok: true, problems: [] } })
    expect(ai.call).toHaveBeenCalledWith(
      expect.objectContaining({ allowance: 'stop', pipelineStep: 'changelog_translate' })
    )
    const draft = await getChangelogTranslation(ENTRY, 'de')
    expect(draft).toMatchObject({ status: 'draft', title: 'Dunkelmodus', sourceRevision: 1 })
    expect(draft?.content).toContain('`qb theme dark`')

    const reader = await changelogReaderFor('de')
    expect(await getPublicChangelogById(ENTRY, ANONYMOUS_ACTOR, reader)).toMatchObject({
      title: 'Dark mode',
      fellBack: true,
    })
  })

  it('never replaces a version that exists, and asks the model nothing', async () => {
    await upsertChangelogTranslation(ENTRY, { locale: 'de', title: 'Von Hand', content: 'Text.' })
    expect(await translateChangelogEntry(ENTRY, 'de')).toEqual({ kind: 'exists' })
    expect(ai.call).not.toHaveBeenCalled()
    expect((await getChangelogTranslation(ENTRY, 'de'))?.title).toBe('Von Hand')
  })

  it('keeps a version a person saved while the model was answering', async () => {
    ai.call.mockImplementation(async () => {
      await upsertChangelogTranslation(ENTRY, { locale: 'de', title: 'Von Hand', content: 'x' })
      return { title: 'Dunkelmodus', content: 'Da.' }
    })
    expect(await translateChangelogEntry(ENTRY, 'de')).toEqual({ kind: 'exists' })
    expect((await getChangelogTranslation(ENTRY, 'de'))?.title).toBe('Von Hand')
  })

  it('does not log text echoed by the provider', async () => {
    ai.call.mockRejectedValue(new Error('private-text'))
    await expect(translateChangelogEntry(ENTRY, 'fr')).rejects.toMatchObject({
      code: 'AI_TRANSLATION_FAILED',
    })
    expect(lines.join()).toContain('changelog translation failed')
    expect(lines.join()).not.toContain('private-text')
  })

  it('pauses when the AI allowance is used up, writing nothing', async () => {
    const resumeAt = new Date(Date.now() + 3_600_000)
    ai.call.mockRejectedValue(new AiAllowanceExhaustedError(resumeAt))
    expect(await translateChangelogEntry(ENTRY, 'fr')).toEqual({ kind: 'paused', resumeAt })
    expect(await getChangelogTranslation(ENTRY, 'fr')).toBeNull()
  })

  it('refuses without the plan feature or a model, and for a language not offered', async () => {
    ai.planHasIt = false
    await expect(translateChangelogEntry(ENTRY, 'de')).rejects.toMatchObject({
      code: 'AI_TRANSLATION_UNAVAILABLE',
    })
    ai.planHasIt = true
    ai.model = null
    await expect(translateChangelogEntry(ENTRY, 'de')).rejects.toMatchObject({
      code: 'AI_TRANSLATION_UNAVAILABLE',
    })
    ai.model = 'test-model'
    await expect(translateChangelogEntry(ENTRY, 'es')).rejects.toMatchObject({
      code: 'CHANGELOG_LANGUAGE_NOT_OFFERED',
    })
    expect(ai.call).not.toHaveBeenCalled()
    const rows = await testDb
      .select()
      .from(changelogEntryTranslations)
      .where(eq(changelogEntryTranslations.changelogEntryId, ENTRY))
    expect(rows).toEqual([])
  })
})
