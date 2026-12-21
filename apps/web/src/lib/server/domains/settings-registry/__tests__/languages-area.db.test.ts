/**
 * The languages settings area against real Postgres: extra languages fit the plan,
 * the default language is never also an extra one, a new default language that
 * is an extra language swaps in (and is not undone by a receipt), and every
 * field needs only the settings permission.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { principal, settings, user } from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import type { Actor } from '@/lib/server/policy/types'

const ai = vi.hoisted(() => ({ model: 'gpt-test' as string | null }))
vi.mock('@/lib/server/domains/ai/translate-call', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/ai/translate-call')>()),
  translationModelFor: () => ai.model,
}))
vi.mock('@/lib/server/config-file/managed-guard', () => ({
  assertNotManaged: async () => undefined,
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  invalidateSettingsCache: async () => undefined,
}))

import { prepareSettingsChanges } from '@/lib/server/domains/assistant/settings-proposals.service'
import {
  changeSettingsArea,
  readSettingsArea,
  undoSettingsReceipt,
  type SettingsCaller,
} from '../index'

const fixture = await createDbTestFixture()
let actor: Actor
let caller: SettingsCaller
beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  const userId = createId('user')
  const principalId = createId('principal')
  await testDb.insert(user).values({ id: userId, name: 'Acme', email: `${userId}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'admin', type: 'user', createdAt: new Date() })
  actor = {
    principalId,
    role: 'admin',
    principalType: 'user',
    segmentIds: new Set(),
    permissions: new Set(ALL_PERMISSIONS),
  }
  caller = { actor }
  await testDb.insert(settings).values({
    name: 'Acme',
    slug: `acme-${createId('workspace')}`,
    createdAt: new Date(),
    brandingConfig: '{}',
    widgetConfig: '{}',
    metadata: '{}',
    featureFlags: '{}',
    portalConfig: '{}',
  })
})
afterEach(() => fixture.rollback())
afterAll(() => fixture.close())

const DE_LABELS = {
  language: 'de',
  homepageTitle: 'Wie können wir helfen?',
  homepageDescription: 'Antworten für alle',
  searchPlaceholder: 'Suchen',
}

async function change(patch: Record<string, unknown>, who: SettingsCaller = caller) {
  const read = await readSettingsArea(who.actor, 'languages')
  return changeSettingsArea(who, 'languages', { patch, expectedRevision: read.revision })
}

describe('the languages settings area', () => {
  it('reads the languages, the labels, the switches and the glossary', async () => {
    const read = await readSettingsArea(actor, 'languages')
    expect(read.value).toEqual({
      defaultLanguage: 'en',
      extraLanguages: [],
      pageLabels: [],
      translateArticles: false,
      translateChangelog: false,
      translatePosts: false,
      translateConversations: false,
      glossary: [],
    })
  })

  it('turns feedback post translation on with an AI model, and undoes it', async () => {
    const result = await change({ translatePosts: true })
    expect(result.status).toBe('applied')
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      translatePosts: true,
    })
    if (result.status !== 'applied') return
    await undoSettingsReceipt(caller, result.receipt.id)
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      translatePosts: false,
    })
  })

  it('refuses to turn feedback post translation on without an AI model', async () => {
    ai.model = null
    try {
      await expect(change({ translatePosts: true })).rejects.toMatchObject({
        code: 'AI_NOT_CONFIGURED',
      })
    } finally {
      ai.model = 'gpt-test'
    }
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      translatePosts: false,
    })
  })

  it('adds an extra language with its page labels, and sets the glossary', async () => {
    const result = await change({
      extraLanguages: ['de'],
      pageLabels: [DE_LABELS],
      glossary: [{ term: 'Quackback', translations: { de: 'Quackback' } }],
      translateArticles: true,
    })
    expect(result.status).toBe('applied')
    const read = await readSettingsArea(actor, 'languages')
    expect(read.value).toMatchObject({
      extraLanguages: ['de'],
      pageLabels: [DE_LABELS],
      glossary: [{ term: 'Quackback', translations: { de: 'Quackback' } }],
      translateArticles: true,
    })
    if (result.status !== 'applied') return
    expect(result.receipt.undoable).toBe(true)
    await undoSettingsReceipt(caller, result.receipt.id)
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      extraLanguages: [],
      glossary: [],
      translateArticles: false,
    })
  })

  it('adds an extra language with no words of its own', async () => {
    await change({ extraLanguages: ['fr'] })
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      extraLanguages: ['fr'],
      pageLabels: [
        { language: 'fr', homepageTitle: '', homepageDescription: '', searchPlaceholder: '' },
      ],
    })
  })

  it('blocks applying a first language when model availability changes after review', async () => {
    const patch = { extraLanguages: ['de'] }
    ai.model = null
    try {
      const read = await readSettingsArea(actor, 'languages')
      const preview = await changeSettingsArea(caller, 'languages', { patch, dryRun: true })
      expect(preview).toMatchObject({
        status: 'dry_run',
        preview: { changes: [{ path: ['extraLanguages'] }] },
      })
      ai.model = 'gpt-test'
      await expect(
        changeSettingsArea(caller, 'languages', { patch, expectedRevision: read.revision })
      ).rejects.toMatchObject({ code: 'REVISION_MISMATCH' })
      expect((await readSettingsArea(actor, 'languages')).value).toEqual(read.value)
    } finally {
      ai.model = 'gpt-test'
    }
  })

  it('shows the translations the first language turns on before and after applying it', async () => {
    const SWITCHES = [
      'translateArticles',
      'translateChangelog',
      'translateConversations',
      'translatePosts',
    ]
    const patch = { extraLanguages: ['de'], translatePosts: false }
    const changed = (changes: Array<{ path: string[] }>) =>
      changes.map(({ path }) => path[0]).sort()

    const all = await changeSettingsArea(caller, 'languages', {
      patch: { extraLanguages: ['de'] },
      dryRun: true,
    })
    expect(all.status === 'dry_run' && changed(all.preview.changes)).toEqual([
      'extraLanguages',
      ...SWITCHES,
    ])

    const result = await change(patch)
    if (result.status !== 'applied') throw new Error('not applied')
    expect(changed(result.receipt.changes)).toEqual(['extraLanguages', ...SWITCHES.slice(0, 3)])
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      translateArticles: true,
      translatePosts: false,
    })
  })

  it('keeps the page words a change leaves out', async () => {
    await change({ extraLanguages: ['de'], pageLabels: [DE_LABELS] })
    await change({ pageLabels: [{ language: 'de', homepageTitle: 'Hilfe' }] })
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      pageLabels: [{ ...DE_LABELS, homepageTitle: 'Hilfe' }],
    })
  })

  it('can undo adding the first language, which also turned the translations on', async () => {
    const result = await change({ extraLanguages: ['fr'], translatePosts: false })
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      translateArticles: true,
      translateChangelog: true,
      translatePosts: false,
      translateConversations: true,
    })
    if (result.status !== 'applied') throw new Error('expected applied')
    await undoSettingsReceipt(caller, result.receipt.id)
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      extraLanguages: [],
      translateArticles: false,
      translateChangelog: false,
      translateConversations: false,
    })
  })

  it('replaces the whole glossary, and undoes that', async () => {
    const glossary = [{ term: 'Board', translations: { de: 'Tafel' } }]
    await change({ glossary })
    const result = await change({ glossary: [] })
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({ glossary: [] })
    if (result.status !== 'applied') throw new Error('expected applied')
    await undoSettingsReceipt(caller, result.receipt.id)
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({ glossary })
  })

  it('refuses the default language as an extra language', async () => {
    await expect(
      change({ extraLanguages: ['en'], pageLabels: [{ ...DE_LABELS, language: 'en' }] })
    ).rejects.toMatchObject({ code: 'HC_LOCALE_IS_DEFAULT' })
  })

  it("refuses more languages than the plan's cap", async () => {
    await testDb.update(settings).set({ tierLimits: { maxHelpCenterLocales: 1 } as never })
    await expect(change({ extraLanguages: ['de'], pageLabels: [DE_LABELS] })).rejects.toMatchObject(
      { code: expect.stringMatching(/LIMIT/) }
    )
  })

  describe('languages the plan holds', () => {
    const FR_LABELS = {
      ...DE_LABELS,
      language: 'fr',
      homepageTitle: 'Comment pouvons-nous aider ?',
    }
    async function overTheCap(graceEndsAt: Date) {
      await change({ extraLanguages: ['de', 'fr'], pageLabels: [DE_LABELS, FR_LABELS] })
      await testDb.update(settings).set({
        tierLimits: { maxHelpCenterLocales: 2 } as never,
        planLimitsState: {
          since: new Date(Date.now() - 10 * 86_400_000).toISOString(),
          graceEndsAt: graceEndsAt.toISOString(),
          limitsKey: 'test',
          overKeys: ['maxHelpCenterLocales'],
        },
      })
    }
    const renamed = { ...FR_LABELS, homepageTitle: 'Bonjour' }

    it('leaves the page labels of a language past the cap editable during the grace', async () => {
      await overTheCap(new Date(Date.now() + 86_400_000))
      await expect(change({ pageLabels: [DE_LABELS, renamed] })).resolves.toMatchObject({
        status: 'applied',
      })
    })

    it('keeps the page labels of a held language after the grace', async () => {
      await overTheCap(new Date(Date.now() - 86_400_000))
      await expect(change({ pageLabels: [DE_LABELS, renamed] })).rejects.toMatchObject({
        code: 'HC_LOCALE_HELD',
      })
      // The earliest-added language stays editable.
      await expect(
        change({ pageLabels: [{ ...DE_LABELS, homepageTitle: 'Hallo' }] })
      ).resolves.toMatchObject({ status: 'applied' })
    })

    it('refuses a new order that would free a held language, and lets removal free it', async () => {
      await overTheCap(new Date(Date.now() - 86_400_000))
      await expect(
        change({ extraLanguages: ['fr', 'de'], pageLabels: [renamed, DE_LABELS] })
      ).rejects.toMatchObject({ code: 'HC_LOCALE_HELD' })
      await expect(change({ extraLanguages: ['fr', 'de'] })).rejects.toMatchObject({
        code: 'HC_LOCALE_HELD',
      })
      await expect(change({ extraLanguages: ['fr'] })).resolves.toMatchObject({
        status: 'applied',
      })
    })
  })

  it('swaps in an extra language as the default language, and that receipt has no undo', async () => {
    await change({ extraLanguages: ['de'], pageLabels: [DE_LABELS] })
    const result = await change({ defaultLanguage: 'de' })
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      defaultLanguage: 'de',
      extraLanguages: ['en'],
    })
    if (result.status !== 'applied') throw new Error('expected applied')
    expect(result.receipt.undoable).toBe(false)
    await expect(undoSettingsReceipt(caller, result.receipt.id)).rejects.toMatchObject({
      code: expect.stringMatching(/UNDO/),
    })
  })

  it('refuses a swap and a new extra languages list in one change, which would drop the old default language', async () => {
    const FR_LABELS = { ...DE_LABELS, language: 'fr', homepageTitle: 'Bonjour' }
    await change({ extraLanguages: ['de', 'fr'], pageLabels: [DE_LABELS, FR_LABELS] })
    await expect(change({ defaultLanguage: 'de', extraLanguages: ['fr'] })).rejects.toMatchObject({
      code: 'DEFAULT_LANGUAGE_SWAP_WITH_EXTRAS',
    })
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      defaultLanguage: 'en',
      extraLanguages: ['de', 'fr'],
    })
    // Sent unchanged, the default language is no swap, and the list applies.
    await expect(change({ defaultLanguage: 'en', extraLanguages: ['fr'] })).resolves.toMatchObject({
      status: 'applied',
    })
  })

  it('needs the settings permission, and not the help center one', async () => {
    const without = (permission: string): SettingsCaller => ({
      actor: {
        ...actor,
        permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== permission)),
      },
    })
    const glossary = [{ term: 'Acme', translations: {} }]
    const settingsOnly = without(PERMISSIONS.HELP_CENTER_MANAGE)
    const proposal = await prepareSettingsChanges(settingsOnly.actor, [
      { area: 'languages', patch: { defaultLanguage: 'de', glossary } },
    ])
    expect(proposal.changes.map((c) => c.id)).toEqual(
      expect.arrayContaining(['languages.defaultLanguage', 'languages.glossary'])
    )
    const result = await change({ extraLanguages: ['de'], glossary }, settingsOnly)
    if (result.status !== 'applied') throw new Error('expected applied')
    await undoSettingsReceipt(settingsOnly, result.receipt.id)

    await expect(change({ glossary }, without(PERMISSIONS.SETTINGS_MANAGE))).rejects.toMatchObject({
      code: 'SETTINGS_PERMISSION_REQUIRED',
    })
  })

  it('has no setting that shows the default language to every visitor', async () => {
    await expect(change({ visitorLanguage: 'main' })).rejects.toThrow()
    expect((await readSettingsArea(actor, 'languages')).value).not.toHaveProperty('visitorLanguage')
  })
})
