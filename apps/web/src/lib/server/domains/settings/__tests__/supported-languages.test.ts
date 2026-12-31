import { beforeEach, describe, expect, it, vi } from 'vitest'

const row = vi.hoisted(() => ({
  languageConfig: null as string | null,
  helpCenterConfig: null as string | null,
}))
vi.mock('../settings.helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../settings.helpers')>()),
  readSettingsRow: async () => row,
}))

const plan = vi.hoisted(() => ({ held: [] as string[] }))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.locales', () => ({
  heldHelpCenterLocales: async () => plan.held,
}))

const { getTranslationGlossary, getSupportedLanguages, getTranslatedLanguages } =
  await import('../supported-languages')

beforeEach(() => {
  row.languageConfig = null
  row.helpCenterConfig = null
  plan.held = []
})

describe('getSupportedLanguages', () => {
  it('is English alone for a workspace that set nothing', async () => {
    expect(await getSupportedLanguages()).toEqual({ defaultLanguage: 'en', extra: [] })
  })

  it("is what a 0.16.1 workspace's help center offers", async () => {
    row.helpCenterConfig = JSON.stringify({
      homepageTitle: 'Help',
      locales: {
        default: 'en',
        additional: ['de', 'fr'],
        chrome: { de: { homepageTitle: 'Hilfe', homepageDescription: '', searchPlaceholder: '' } },
      },
    })
    expect(await getSupportedLanguages()).toEqual({ defaultLanguage: 'en', extra: ['de', 'fr'] })
  })
})

describe('getTranslationGlossary', () => {
  beforeEach(() => {
    row.helpCenterConfig = JSON.stringify({
      autoTranslate: {
        enabled: false,
        protectedTerms: ['Acme'],
        fixedTranslations: {
          'pt-pt': [{ term: 'File', translation: 'Ficheiro' }],
          'pt-br': [{ term: 'File', translation: 'Arquivo' }],
          de: [{ term: 'Board', translation: 'Forum' }],
        },
      },
    })
  })

  it('prefers the translation in the language itself', async () => {
    expect(await getTranslationGlossary('pt-br')).toEqual({
      protectedTerms: ['Acme'],
      fixedTranslations: [{ term: 'File', translation: 'Arquivo' }],
    })
  })

  it('falls back to another variant of the language', async () => {
    expect((await getTranslationGlossary('pt')).fixedTranslations).toEqual([
      { term: 'File', translation: 'Ficheiro' },
    ])
  })

  it('keeps a translation to its own script', async () => {
    row.helpCenterConfig = JSON.stringify({
      autoTranslate: {
        enabled: false,
        protectedTerms: [],
        fixedTranslations: { 'zh-cn': [{ term: 'File', translation: '文件' }] },
      },
    })
    expect((await getTranslationGlossary('zh-tw')).fixedTranslations).toEqual([])
    expect((await getTranslationGlossary('zh')).fixedTranslations).toHaveLength(1)
  })

  it('leaves a term with translations in other languages only to the model', async () => {
    expect(await getTranslationGlossary('fr')).toEqual({
      protectedTerms: ['Acme'],
      fixedTranslations: [],
    })
  })
})

describe('getTranslatedLanguages', () => {
  it('leaves out a language the plan holds back', async () => {
    row.helpCenterConfig = JSON.stringify({
      locales: { default: 'en', additional: ['de', 'fr'], chrome: {} },
    })
    plan.held = ['fr']
    expect(await getTranslatedLanguages()).toEqual({ defaultLanguage: 'en', extra: ['de'] })
    expect((await getSupportedLanguages()).extra).toEqual(['de', 'fr'])
  })
})
