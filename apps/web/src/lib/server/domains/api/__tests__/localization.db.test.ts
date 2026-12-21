import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { testDb, createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { settings } from '@/lib/server/db'
import {
  changeWidget,
  getWidget,
  previewDefaultLanguage,
  translateHelp,
  translateMessenger,
} from '../localization'
import { widgetChange, languagePreview } from '../localization-contract'

const draft = vi.hoisted(() => vi.fn())
vi.mock('../../settings/settings-text-drafts', () => ({ draftSettingsTexts: draft }))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/cache', async (original) => ({
  ...(await original<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(),
}))

it('keeps the language preview query and widget review input strict', () => {
  expect(languagePreview.safeParse({ language: 'fr', apply: true }).success).toBe(false)
  expect(languagePreview.safeParse({ language: 'unknown' }).success).toBe(false)
  const patch = { enabled: true, defaultBoard: 'requests' }
  for (const revision of [undefined, 'a'.repeat(63), '0'.repeat(65), 'z'.repeat(64)]) {
    expect(widgetChange.safeParse({ ...patch, revision }).success).toBe(false)
  }
  expect(widgetChange.safeParse({ ...patch, revision: '5'.repeat(64) }).success).toBe(true)
})
it('prepares each translation in its own area without replacing omitted fields', async () => {
  await translateHelp({ language: 'fr', texts: { homepageTitle: 'Guides' } })
  await translateMessenger({ language: 'de', texts: { welcomeMessage: 'Hallo' } })
  expect(draft.mock.calls).toEqual([
    [{ language: 'fr', area: 'help_center', texts: { homepageTitle: 'Guides' } }],
    [{ language: 'de', area: 'messenger', texts: { welcomeMessage: 'Hallo' } }],
  ])
})
const fixture = await createDbTestFixture()
describe.skipIf(!fixture.available)('workspace settings through the API', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Example',
      slug: 'example',
      createdAt: new Date(),
      helpCenterConfig: JSON.stringify({ locales: { default: 'en', additional: ['fr'] } }),
      widgetConfig: JSON.stringify({
        enabled: true,
        position: 'bottom-left',
        messenger: { welcomeMessage: 'Welcome', assistant: { enabled: true } },
        unknownField: 'extra',
      }),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('distinguishes swapping a supported language from using a new one', async () => {
    const preview = (language: string) =>
      previewDefaultLanguage(
        new URL('https://workspace.example.test/api/v1/languages/preview?language=' + language)
      )
    await expect(preview('fr')).resolves.toMatchObject({
      from: 'en',
      to: 'fr',
      toIsExtraLanguage: true,
    })
    await expect(preview('de')).resolves.toMatchObject({
      from: 'en',
      to: 'de',
      toIsExtraLanguage: false,
    })
  })
  it('returns editable settings and requires a new review after a concurrent change', async () => {
    const review = await getWidget()
    expect(Object.keys(review).sort()).toEqual(['languages', 'revision', 'value'])
    const { revision, value } = review
    expect(revision).toMatch(/^[a-f0-9]{64}$/)
    expect(value).toMatchObject({ enabled: true, messenger: { welcomeMessage: 'Welcome' } })
    expect(value).not.toHaveProperty('unknownField')
    expect(value.messenger).not.toHaveProperty('assistant')
    const changed = await changeWidget({ revision, enabled: false })
    expect(Object.keys(changed).sort()).toEqual(['languages', 'revision', 'value'])
    expect(changed.revision).not.toBe(revision)
    expect(changed.value.enabled).toBe(false)
    await expect(changeWidget({ revision, enabled: true })).rejects.toMatchObject({
      code: 'STALE_REVIEW',
    })
    expect((await getWidget()).value.enabled).toBe(false)
  })
  it('does not save the slug of an unavailable board', async () => {
    const { revision } = await getWidget()
    await expect(changeWidget({ revision, defaultBoard: 'unknown-board' })).rejects.toMatchObject({
      code: 'INVALID_BOARD',
    })
    expect((await getWidget()).revision).toBe(revision)
  })
})
