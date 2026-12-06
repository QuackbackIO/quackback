/**
 * The languages settings area against real Postgres: extra languages need
 * their page labels and fit the plan, the main language is never also an
 * extra one, a new main language that is an extra language swaps in (and is
 * not undone by a receipt), and the help center fields also need the help
 * center permission, in a dry run and in a settings proposal alike.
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
  homepageDescription: '',
  searchPlaceholder: 'Suchen',
}

async function change(patch: Record<string, unknown>, who: SettingsCaller = caller) {
  const read = await readSettingsArea(who.actor, 'languages')
  return changeSettingsArea(who, 'languages', { patch, expectedRevision: read.revision })
}

describe('the languages settings area', () => {
  it('reads the main language, extra languages, labels, auto-translate, glossary and post translation', async () => {
    const read = await readSettingsArea(actor, 'languages')
    expect(read.value).toEqual({
      mainLanguage: 'en',
      extraLanguages: [],
      pageLabels: [],
      autoTranslate: false,
      glossary: [],
      translatePosts: false,
      changelogLanguages: [],
    })
  })

  it("sets the changelog's languages with the settings permission alone, and undoes it", async () => {
    const settingsOnly: SettingsCaller = {
      actor: {
        ...actor,
        permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.HELP_CENTER_MANAGE)),
      },
    }
    const result = await change({ changelogLanguages: ['de', 'fr'] }, settingsOnly)
    expect(result.status).toBe('applied')
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      changelogLanguages: ['de', 'fr'],
      extraLanguages: [],
    })
    if (result.status !== 'applied') return
    await undoSettingsReceipt(settingsOnly, result.receipt.id)
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      changelogLanguages: [],
    })
    await expect(change({ changelogLanguages: ['en'] })).rejects.toMatchObject({
      code: 'CHANGELOG_LANGUAGE_IS_MAIN',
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
      glossary: ['Quackback'],
      autoTranslate: true,
    })
    expect(result.status).toBe('applied')
    const read = await readSettingsArea(actor, 'languages')
    expect(read.value).toMatchObject({
      extraLanguages: ['de'],
      pageLabels: [DE_LABELS],
      glossary: ['Quackback'],
      autoTranslate: true,
    })
    if (result.status !== 'applied') return
    expect(result.receipt.undoable).toBe(true)
    await undoSettingsReceipt(caller, result.receipt.id)
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      extraLanguages: [],
      glossary: [],
      autoTranslate: false,
    })
  })

  it('refuses an extra language without a homepage title', async () => {
    await expect(change({ extraLanguages: ['fr'] })).rejects.toMatchObject({
      code: 'HC_LOCALE_TITLE_REQUIRED',
    })
  })

  it('refuses the main language as an extra language', async () => {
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

  it('swaps in an extra language as the main language, and that receipt has no undo', async () => {
    await change({ extraLanguages: ['de'], pageLabels: [DE_LABELS] })
    const result = await change({ mainLanguage: 'de' })
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      mainLanguage: 'de',
      extraLanguages: ['en'],
    })
    if (result.status !== 'applied') throw new Error('expected applied')
    expect(result.receipt.undoable).toBe(false)
    await expect(undoSettingsReceipt(caller, result.receipt.id)).rejects.toMatchObject({
      code: expect.stringMatching(/UNDO/),
    })
  })

  it('refuses a swap and a new extra languages list in one change, which would drop the old main language', async () => {
    const FR_LABELS = { ...DE_LABELS, language: 'fr', homepageTitle: 'Bonjour' }
    await change({ extraLanguages: ['de', 'fr'], pageLabels: [DE_LABELS, FR_LABELS] })
    await expect(change({ mainLanguage: 'de', extraLanguages: ['fr'] })).rejects.toMatchObject({
      code: 'MAIN_LANGUAGE_SWAP_WITH_EXTRAS',
    })
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      mainLanguage: 'en',
      extraLanguages: ['de', 'fr'],
    })
    // Sent unchanged, the main language is no swap, and the list applies.
    await expect(change({ mainLanguage: 'en', extraLanguages: ['fr'] })).resolves.toMatchObject({
      status: 'applied',
    })
  })

  it('needs the help center permission for the help center fields only', async () => {
    const settingsOnly: SettingsCaller = {
      actor: {
        ...actor,
        permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.HELP_CENTER_MANAGE)),
      },
    }
    await expect(change({ mainLanguage: 'de' }, settingsOnly)).resolves.toMatchObject({
      status: 'applied',
    })
    await expect(change({ glossary: ['Acme'] }, settingsOnly)).rejects.toMatchObject({
      code: 'SETTINGS_PERMISSION_REQUIRED',
    })
  })

  it('a dry run of a help center field asks for the help center permission, as applying does', async () => {
    const settingsOnly: SettingsCaller = {
      actor: {
        ...actor,
        permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.HELP_CENTER_MANAGE)),
      },
    }
    for (const patch of [
      { glossary: ['Acme'] },
      { autoTranslate: true },
      { extraLanguages: ['de'] },
    ]) {
      await expect(
        changeSettingsArea(settingsOnly, 'languages', { patch, dryRun: true })
      ).rejects.toMatchObject({ code: 'SETTINGS_PERMISSION_REQUIRED' })
    }
    await expect(
      changeSettingsArea(settingsOnly, 'languages', {
        patch: { mainLanguage: 'de' },
        dryRun: true,
      })
    ).resolves.toMatchObject({ status: 'dry_run' })
    await expect(
      changeSettingsArea(caller, 'languages', { patch: { glossary: ['Acme'] }, dryRun: true })
    ).resolves.toMatchObject({ status: 'dry_run' })
  })

  it('a settings proposal touching a help center field asks for the help center permission up front', async () => {
    const settingsOnly: Actor = {
      ...actor,
      permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.HELP_CENTER_MANAGE)),
    }
    await expect(
      prepareSettingsChanges(settingsOnly, [{ area: 'languages', patch: { glossary: ['Acme'] } }])
    ).rejects.toMatchObject({ code: 'SETTINGS_PERMISSION_REQUIRED' })
    // The same proposal mixed with a field the teammate may change is refused whole.
    await expect(
      prepareSettingsChanges(settingsOnly, [
        { area: 'languages', patch: { mainLanguage: 'de', autoTranslate: true } },
      ])
    ).rejects.toMatchObject({ code: 'SETTINGS_PERMISSION_REQUIRED' })
    const allowed = await prepareSettingsChanges(settingsOnly, [
      { area: 'languages', patch: { mainLanguage: 'de' } },
    ])
    expect(allowed.changes.map((c) => c.id)).toEqual(['languages.mainLanguage'])
  })

  it('needs the help center permission to undo a help center field, as to change it', async () => {
    const settingsOnly: SettingsCaller = {
      actor: {
        ...actor,
        permissions: new Set(ALL_PERMISSIONS.filter((p) => p !== PERMISSIONS.HELP_CENTER_MANAGE)),
      },
    }
    const glossary = await change({ glossary: ['Acme'] })
    if (glossary.status !== 'applied') throw new Error('expected applied')
    await expect(undoSettingsReceipt(settingsOnly, glossary.receipt.id)).rejects.toMatchObject({
      code: 'SETTINGS_PERMISSION_REQUIRED',
    })
    expect((await readSettingsArea(actor, 'languages')).value).toMatchObject({
      glossary: ['Acme'],
    })
  })

  it('has no setting that shows the main language to every visitor', async () => {
    await expect(change({ visitorLanguage: 'main' })).rejects.toThrow()
    expect((await readSettingsArea(actor, 'languages')).value).not.toHaveProperty('visitorLanguage')
  })
})
