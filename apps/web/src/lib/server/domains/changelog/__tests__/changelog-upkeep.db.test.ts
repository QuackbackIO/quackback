/**
 * Automatic changelog drafts: publishing an entry, or editing a published
 * one, queues an AI draft in each supported language. A person's version is
 * never replaced and nothing is published.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ChangelogId } from '@quackback/ids'
import { sql } from 'drizzle-orm'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  // Guarded: what runs in a transaction must run on its handle.
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

const state = vi.hoisted(() => ({
  on: true,
  extra: ['de', 'fr'] as string[],
  held: [] as string[],
  planHasIt: true,
  exhausted: false,
  resumeAt: new Date(Date.now() + 86_400_000),
  duringCall: null as (() => Promise<unknown>) | null,
  queueDown: false,
}))
const mockTranslate = vi.hoisted(() => vi.fn())

vi.mock('@/lib/server/domains/ai/translate-call', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/domains/ai/translate-call')>()
  return {
    ...original,
    translationModelFor: () => 'test-model',
    callTranslationModel: async (input: unknown) => {
      if (state.exhausted) throw new original.AiAllowanceExhaustedError(state.resumeAt)
      await state.duringCall?.()
      return mockTranslate(input)
    },
  }
})
vi.mock('@/lib/server/jobs/job-queue', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/jobs/job-queue')>()
  return {
    ...original,
    enqueueJobs: async (...args: Parameters<typeof original.enqueueJobs>) => {
      if (state.queueDown) throw new Error('queue down')
      return original.enqueueJobs(...args)
    },
  }
})
vi.mock('@/lib/server/domains/ai/ai-budget', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/ai-budget')>()),
  getAiBudgetStatus: async () => ({ exhausted: state.exhausted }),
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  isFeatureLive: async () => state.planHasIt,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.locales', () => ({
  heldHelpCenterLocales: async () => state.held,
  assertHelpCenterLocaleEditable: async (locale: string) => {
    if (state.held.includes(locale)) throw new Error('HC_LOCALE_HELD')
  },
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getLanguageConfig: async () => ({ mainLanguage: 'en', translateChangelog: state.on }),
  getHelpCenterConfig: async () => ({ autoTranslate: { enabled: false } }),
}))
vi.mock('@/lib/server/domains/settings/supported-languages', () => ({
  getSupportedLanguages: async () => ({ defaultLanguage: 'en', extra: state.extra }),
  getTranslationGlossary: async () => ({ protectedTerms: [], fixedTranslations: [] }),
}))
vi.mock('@/lib/server/events/dispatch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/dispatch')>()),
  dispatchChangelogPublished: vi.fn(),
}))
vi.mock('../changelog-embedding.service', () => ({ embedChangelogEntryOnPublish: vi.fn() }))
vi.mock('../changelog-upkeep', { spy: true })

import { and, changelogEntries, changelogEntryTranslations, eq } from '@/lib/server/db'
import { runHelpCenterTranslate } from '@/lib/server/domains/help-center/help-center-translate-queue'
import {
  isCatchUpOn,
  runDailyCatchUp,
} from '@/lib/server/domains/help-center/help-center-translation-upkeep'
import { runHelpCenterTranslateResume } from '@/lib/server/domains/help-center/help-center-translate-resume'
import { HELP_CENTER_TRANSLATE_QUEUE } from '@/lib/server/domains/help-center/help-center-translate-jobs'
import { runHookJob } from '@/lib/server/events/hook-job'
import {
  markChangelogTranslationCurrent,
  setChangelogTranslationStatus,
  upsertChangelogTranslation,
} from '../changelog-translations.service'
import { translateChangelogEntry } from '../changelog-translate.service'
import { queueChangelogDrafts } from '../changelog-upkeep'
import { notifyChangelogPublished, updateChangelog } from '../changelog.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT payload FROM job_queue LIMIT 0`)
    await db.select().from(changelogEntryTranslations).limit(0)
  },
})

const ENTRY = createId('changelog') as ChangelogId
const person = { title: 'Dunkler Modus', content: 'Von Hand.', sourceRevision: 1 }

function job(payload: Record<string, unknown>): ClaimedJob {
  return {
    id: '0',
    jobId: 'job_test',
    queue: HELP_CENTER_TRANSLATE_QUEUE,
    dedupeKey: null,
    payload,
    workspaceKey: null,
    attempts: 1,
    maxAttempts: 3,
    leaseToken: 'lease',
    lockedUntil: new Date(Date.now() + 60_000),
    runAt: new Date(),
  }
}

// Saves start draft work in the background. Wait for it before checking the
// rows, especially when the correct result is an empty queue.
async function waitForDraftQueue() {
  await Promise.all(vi.mocked(queueChangelogDrafts).mock.results.map((result) => result.value))
}

async function queued() {
  const result = await testDb.execute(sql`
    SELECT payload, run_at FROM job_queue
    WHERE queue = ${HELP_CENTER_TRANSLATE_QUEUE} AND status = 'pending'
      AND payload->>'changelogId' = ${ENTRY}
    ORDER BY payload->>'locale'
  `)
  return Array.from(
    result as unknown as Iterable<{ payload: Record<string, unknown>; run_at: string }>
  )
}
const queuedLocales = async () => (await queued()).map((row) => row.payload.locale)

const draft = (locale = 'de') =>
  runHelpCenterTranslate(job({ type: 'translate-changelog', changelogId: ENTRY, locale }))

const version = (locale = 'de') =>
  testDb.query.changelogEntryTranslations.findFirst({
    where: and(
      eq(changelogEntryTranslations.changelogEntryId, ENTRY),
      eq(changelogEntryTranslations.locale, locale)
    ),
  })

const set = (values: Partial<typeof changelogEntries.$inferInsert>) =>
  testDb.update(changelogEntries).set(values).where(eq(changelogEntries.id, ENTRY))

const add = (values: Partial<typeof changelogEntryTranslations.$inferInsert>) =>
  testDb
    .insert(changelogEntryTranslations)
    .values({ changelogEntryId: ENTRY, locale: 'de', ...person, ...values })

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000)

const aiDraft = { status: 'draft' as const, checkResult: { ok: true, issues: [] } as never }

describe.skipIf(!fixture.available)('automatic changelog drafts', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.mocked(queueChangelogDrafts).mockClear()
    Object.assign(state, {
      on: true,
      extra: ['de', 'fr'],
      held: [],
      planHasIt: true,
      exhausted: false,
      duringCall: null,
      queueDown: false,
    })
    mockTranslate.mockReset().mockResolvedValue({ title: 'Dunkelmodus', content: 'Er ist da.' })
    await testDb.insert(changelogEntries).values({
      id: ENTRY,
      title: 'Dark mode',
      content: 'It is here.',
      locale: 'en',
      publishedAt: new Date(Date.now() - 1000),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  describe('what queues them', () => {
    it('publishing quietly still queues one per other supported language', async () => {
      await set({ notifyOnPublish: false })
      await notifyChangelogPublished(ENTRY, { type: 'service', displayName: 'test' })
      await waitForDraftQueue()
      expect(await queuedLocales()).toEqual(['de', 'fr'])
    })

    it('editing the text of a published entry queues them', async () => {
      await set({ notifiedAt: new Date() })
      await updateChangelog(ENTRY, { title: 'Darker mode' })
      await waitForDraftQueue()
      expect(await queuedLocales()).toEqual(['de', 'fr'])
    })

    it('queues nothing again for the same text', async () => {
      await queueChangelogDrafts(ENTRY)
      await queueChangelogDrafts(ENTRY)
      expect(await queuedLocales()).toEqual(['de', 'fr'])
    })

    it('publishing again after a first announcement queues them at the scheduled time', async () => {
      await set({ notifiedAt: new Date() })
      await runHookJob(
        job({
          hookType: '__changelog_publish__',
          event: null,
          target: null,
          config: { changelogId: ENTRY },
        })
      )
      await waitForDraftQueue()
      expect(await queuedLocales()).toEqual(['de', 'fr'])
    })

    it('a save that changes no text brings back no draft a person deleted', async () => {
      await set({ notifiedAt: new Date() })
      await updateChangelog(ENTRY, {
        title: 'Dark mode',
        content: 'It is here.',
        publishState: { type: 'published' },
      })
      await waitForDraftQueue()
      expect(await queued()).toEqual([])
    })

    it('a language added since is queued by the next publish or edit', async () => {
      await queueChangelogDrafts(ENTRY)
      state.extra = ['de', 'fr', 'es']
      await queueChangelogDrafts(ENTRY)
      expect(await queuedLocales()).toEqual(['de', 'es', 'fr'])
    })

    it('skips a language the plan holds', async () => {
      state.held = ['fr']
      await queueChangelogDrafts(ENTRY)
      expect(await queuedLocales()).toEqual(['de'])
    })

    it.each<[string, () => unknown]>([
      ['the switch is off', () => (state.on = false)],
      ['the plan lacks AI translation', () => (state.planHasIt = false)],
      ['the entry is a draft', () => set({ publishedAt: null })],
      ['the entry is scheduled', () => set({ publishedAt: new Date(Date.now() + 60_000) })],
      ['the entry is deleted', () => set({ deletedAt: new Date() })],
    ])('queues nothing while %s', async (_name, arrange) => {
      await arrange()
      await queueChangelogDrafts(ENTRY)
      expect(await queued()).toEqual([])
    })
  })

  describe('the job', () => {
    it('writes a draft and publishes nothing', async () => {
      await draft()
      expect(await version()).toMatchObject({ title: 'Dunkelmodus', status: 'draft' })
    })

    it.each<[string, () => unknown]>([
      ['the switch was turned off', () => (state.on = false)],
      ['the plan now holds the language', () => (state.held = ['de'])],
      ['the language was removed', () => (state.extra = ['fr'])],
      ['the entry was unpublished', () => set({ publishedAt: null })],
    ])('does nothing once %s', async (_name, arrange) => {
      await arrange()
      await draft()
      expect(mockTranslate).not.toHaveBeenCalled()
      expect(await version()).toBeUndefined()
    })

    it('fails, to be tried again, when the AI call fails', async () => {
      mockTranslate.mockRejectedValue(new Error('down'))
      await expect(draft()).rejects.toThrow('The AI translation failed')
    })

    it('remakes an AI draft nobody changed once the entry has new text', async () => {
      await add(aiDraft)
      await set({ textRevision: 2 })
      await draft()
      expect(await version()).toMatchObject({
        title: 'Dunkelmodus',
        status: 'draft',
        sourceRevision: 2,
      })
    })

    it.each([
      ["a person's draft", { status: 'draft' as const }],
      ["a person's published version", { status: 'published' as const }],
      ['a published AI version', { ...aiDraft, status: 'published' as const }],
    ])('never replaces %s', async (_name, values) => {
      await add(values)
      await set({ textRevision: 2 })
      await draft()
      expect(mockTranslate).not.toHaveBeenCalled()
      expect(await version()).toMatchObject(person)
    })

    it('leaves an AI draft of the current text alone', async () => {
      await add(aiDraft)
      await draft()
      expect(mockTranslate).not.toHaveBeenCalled()
    })

    it.each([
      ['saved', { title: 'Meins', checkResult: null }],
      ['published', { status: 'published' as const }],
    ])('keeps a draft a person %s while the AI call ran', async (_name, values) => {
      await add(aiDraft)
      await set({ textRevision: 2 })
      state.duringCall = () =>
        testDb
          .update(changelogEntryTranslations)
          .set(values)
          .where(eq(changelogEntryTranslations.changelogEntryId, ENTRY))
      await draft()
      expect(await version()).toMatchObject({ ...person, ...values })
    })
  })

  describe('a job that made no draft', () => {
    const finish = (status: 'failed' | 'succeeded', locale: string) =>
      testDb.execute(sql`
        UPDATE job_queue SET status = ${status}
        WHERE queue = ${HELP_CENTER_TRANSLATE_QUEUE} AND payload->>'changelogId' = ${ENTRY}
          AND payload->>'locale' = ${locale}
      `)

    beforeEach(async () => {
      await queueChangelogDrafts(ENTRY)
      await finish('failed', 'de')
      await finish('succeeded', 'fr')
    })

    it('runs again at the next save, but not the ones that did', async () => {
      await set({ notifiedAt: new Date() })
      await updateChangelog(ENTRY, { title: 'Dark mode' })
      await waitForDraftQueue()
      expect(await queuedLocales()).toEqual(['de'])
    })

    it('runs again in the daily catch-up', async () => {
      expect(await isCatchUpOn()).toBe(true)
      await runDailyCatchUp()
      expect(await queuedLocales()).toEqual(['de'])
    })

    it('runs again in the catch-up for an old entry edited in the last 3 days', async () => {
      await set({ publishedAt: daysAgo(30), updatedAt: daysAgo(2) })
      await runDailyCatchUp()
      expect(await queuedLocales()).toEqual(['de'])
    })

    it('is left alone 3 days after the entry was published or edited', async () => {
      await set({ publishedAt: daysAgo(4), updatedAt: daysAgo(4) })
      await runDailyCatchUp()
      expect(await queued()).toEqual([])
    })

    it('is still there to run again when queueing it fails', async () => {
      state.queueDown = true
      await queueChangelogDrafts(ENTRY)
      state.queueDown = false
      await runDailyCatchUp()
      expect(await queuedLocales()).toEqual(['de'])
    })

    it('waits for the catch-up after the switch is on again', async () => {
      state.on = false
      await runDailyCatchUp()
      state.on = true
      await runDailyCatchUp()
      expect(await queuedLocales()).toEqual(['de'])
    })

    it('runs again at the next publish after one skipped while unpublished', async () => {
      const result = await testDb.execute(sql`
        SELECT job_id, payload FROM job_queue
        WHERE queue = ${HELP_CENTER_TRANSLATE_QUEUE} AND payload->>'changelogId' = ${ENTRY}
          AND payload->>'locale' = 'fr'
      `)
      const [row] = Array.from(
        result as unknown as Iterable<{ job_id: string; payload: Record<string, unknown> }>
      )
      await set({ publishedAt: null })
      await runHelpCenterTranslate({ ...job(row!.payload), jobId: row!.job_id })
      await set({ publishedAt: new Date(Date.now() - 1000) })
      await queueChangelogDrafts(ENTRY)
      expect(await queuedLocales()).toEqual(['de', 'fr'])
    })
  })

  describe('a draft a person took over', () => {
    it.each<[string, () => unknown]>([
      [
        'published, then unpublished',
        async () => {
          await setChangelogTranslationStatus(ENTRY, 'de', 'published')
          await setChangelogTranslationStatus(ENTRY, 'de', 'draft')
        },
      ],
      ['marked up to date', () => markChangelogTranslationCurrent(ENTRY, 'de')],
      ['saved as it was', () => upsertChangelogTranslation(ENTRY, { locale: 'de', ...person })],
    ])('%s is never replaced', async (_name, takeOver) => {
      await add(aiDraft)
      await takeOver()
      await set({ textRevision: 2 })
      await draft()
      expect(mockTranslate).not.toHaveBeenCalled()
      expect(await version()).toMatchObject(person)
    })
  })

  describe('a language the plan holds', () => {
    it.each<[string, () => Promise<unknown>]>([
      ['translate', () => translateChangelogEntry(ENTRY, 'fr')],
      ['save', () => upsertChangelogTranslation(ENTRY, { locale: 'fr', ...person })],
      ['publish', () => setChangelogTranslationStatus(ENTRY, 'fr', 'published')],
      ['mark up to date', () => markChangelogTranslationCurrent(ENTRY, 'fr')],
    ])('refuses to %s', async (_name, act) => {
      await add({ locale: 'fr' })
      state.held = ['fr']
      await expect(act()).rejects.toThrow('HC_LOCALE_HELD')
    })
  })

  describe('at the AI allowance', () => {
    beforeEach(() => {
      state.exhausted = true
    })

    it('parks until the window ends, once per language', async () => {
      await draft()
      await draft()
      const rows = await queued()
      expect(rows).toHaveLength(1)
      expect(rows[0]!.payload).toMatchObject({ locale: 'de', paused: true })
      expect(new Date(rows[0]!.run_at).getTime()).toBe(state.resumeAt.getTime())
    })

    it('is released as the same job once allowance is back', async () => {
      await draft('de')
      await draft('fr')
      state.exhausted = false
      await runHelpCenterTranslateResume(job({}))
      expect((await queued()).map((row) => row.payload)).toEqual([
        { type: 'translate-changelog', changelogId: ENTRY, locale: 'de' },
        { type: 'translate-changelog', changelogId: ENTRY, locale: 'fr' },
      ])
    })
  })
})
