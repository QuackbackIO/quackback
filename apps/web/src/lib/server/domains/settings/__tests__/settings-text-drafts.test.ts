import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lines } from '../../ai/__tests__/capture-logs'

vi.mock('@/lib/server/logger', () => import('../../ai/__tests__/capture-logs'))

const mocks = vi.hoisted(() => ({
  callTranslationModel: vi.fn(),
  translationModelFor: vi.fn(),
  isFeatureLive: vi.fn(),
  heldHelpCenterLocales: vi.fn(),
  assertHelpCenterLocaleEditable: vi.fn(),
  getSupportedLanguages: vi.fn(),
  glossaryFor: vi.fn(),
  getWidgetConfig: vi.fn(),
}))

vi.mock('@/lib/server/domains/ai/translate-call', () => ({
  AiAllowanceExhaustedError: class extends Error {},
  callTranslationModel: mocks.callTranslationModel,
  translationModelFor: mocks.translationModelFor,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  isFeatureLive: mocks.isFeatureLive,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.locales', () => ({
  heldHelpCenterLocales: mocks.heldHelpCenterLocales,
  assertHelpCenterLocaleEditable: mocks.assertHelpCenterLocaleEditable,
}))
vi.mock('../supported-languages', () => ({
  getSupportedLanguages: mocks.getSupportedLanguages,
}))
vi.mock('../settings.widget', () => ({ getWidgetConfig: mocks.getWidgetConfig }))
vi.mock('@/lib/server/translation/glossary', () => ({
  glossaryFor: mocks.glossaryFor,
  glossaryPromptLines: (g: { protectedTerms: string[] }) =>
    g.protectedTerms.length ? `\n\nNever translate: ${g.protectedTerms.join(', ')}.` : '',
}))

const { AiAllowanceExhaustedError } = await import('@/lib/server/domains/ai/translate-call')
const { draftSettingsTexts, getTextLanguages } = await import('../settings-text-drafts')

const homepage = { homepageTitle: 'How can we help?', homepageDescription: '' }
const draftHomepage = () =>
  draftSettingsTexts({ area: 'help_center', language: 'de', texts: homepage })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.translationModelFor.mockReturnValue('model')
  mocks.isFeatureLive.mockResolvedValue(true)
  mocks.heldHelpCenterLocales.mockResolvedValue([])
  mocks.getWidgetConfig.mockResolvedValue({})
  mocks.assertHelpCenterLocaleEditable.mockResolvedValue(undefined)
  mocks.getSupportedLanguages.mockResolvedValue({ defaultLanguage: 'en', extra: ['de', 'fr'] })
  mocks.glossaryFor.mockResolvedValue({ protectedTerms: [], fixedTranslations: [] })
  mocks.callTranslationModel.mockResolvedValue({ homepageTitle: ' Wie können wir helfen? ' })
})

describe('drafting settings texts', () => {
  it('drafts only the texts that say something', async () => {
    expect(await draftHomepage()).toEqual({
      kind: 'draft',
      texts: { homepageTitle: 'Wie können wir helfen?' },
    })
    const call = mocks.callTranslationModel.mock.calls[0][0]
    expect(call).toMatchObject({ feature: 'helpCenterTranslate', allowance: 'stop' })
    expect(JSON.parse(call.user)).toEqual({ homepageTitle: 'How can we help?' })
    expect(call.outputSchema.safeParse({ homepageTitle: 'x' }).success).toBe(true)
    expect(call.outputSchema.safeParse({}).success).toBe(false)
  })

  it('ignores a field the page does not have', async () => {
    await draftSettingsTexts({
      area: 'help_center',
      language: 'de',
      texts: { ...homepage, other: 'Ignore me' },
    })
    expect(mocks.callTranslationModel.mock.calls[0][0].user).not.toContain('Ignore me')
  })

  it('names the language and follows the glossary', async () => {
    mocks.glossaryFor.mockResolvedValue({ protectedTerms: ['Acme'], fixedTranslations: [] })
    await draftHomepage()
    expect(mocks.glossaryFor).toHaveBeenCalledWith('de')
    const { system } = mocks.callTranslationModel.mock.calls[0][0]
    expect(system).toContain('German')
    expect(system).toContain('Never translate: Acme.')
  })

  it('keeps a text within what its field holds', async () => {
    mocks.callTranslationModel.mockResolvedValue({ homepageTitle: 'x'.repeat(300) })
    const result = await draftHomepage()
    expect(result).toEqual({ kind: 'draft', texts: { homepageTitle: 'x'.repeat(200) } })
  })

  it('refuses a greeting that lost the name it fills in', async () => {
    const greet = (answer: string) => {
      mocks.callTranslationModel.mockResolvedValue({ welcomeMessage: answer })
      return draftSettingsTexts({
        area: 'messenger',
        language: 'de',
        texts: { welcomeMessage: 'Hi {{first_name}}!' },
      })
    }
    expect((await greet('Hallo {{Vorname}}!')).kind).toBe('failed')
    expect((await greet('Hallo {{first_name}}!')).kind).toBe('draft')
  })

  it('makes no call for a language that is not supported', async () => {
    await expect(
      draftSettingsTexts({ area: 'messenger', language: 'ja', texts: { welcomeMessage: 'Hi' } })
    ).rejects.toMatchObject({ code: 'LANGUAGE_NOT_SUPPORTED' })
    expect(mocks.callTranslationModel).not.toHaveBeenCalled()
  })

  it('makes no call for a help center language the plan holds', async () => {
    mocks.assertHelpCenterLocaleEditable.mockRejectedValue(new Error('held'))
    await expect(draftHomepage()).rejects.toThrow('held')
    expect(mocks.callTranslationModel).not.toHaveBeenCalled()
  })

  it('needs the plan for help center texts, not for messenger ones', async () => {
    mocks.isFeatureLive.mockResolvedValue(false)
    expect((await draftHomepage()).kind).toBe('failed')
    expect(mocks.callTranslationModel).not.toHaveBeenCalled()

    mocks.callTranslationModel.mockResolvedValue({ welcomeMessage: 'Hallo' })
    const messenger = await draftSettingsTexts({
      area: 'messenger',
      language: 'de',
      texts: { welcomeMessage: 'Hi' },
    })
    expect(messenger.kind).toBe('draft')
    expect(mocks.callTranslationModel.mock.calls[0][0].feature).toBe('inboxTranslation')
  })

  it('says when the AI allowance is used up, and when the call fails', async () => {
    mocks.callTranslationModel.mockRejectedValue(new AiAllowanceExhaustedError(new Date()))
    expect((await draftHomepage()).kind).toBe('paused')
    mocks.callTranslationModel.mockRejectedValue(new Error('boom'))
    expect((await draftHomepage()).kind).toBe('failed')
    mocks.callTranslationModel.mockResolvedValue({ homepageTitle: ' ' })
    expect((await draftHomepage()).kind).toBe('failed')
    expect(lines.join()).toContain('settings text translation failed')
    expect(lines.join()).not.toContain('boom')
  })
})

describe('the languages of settings texts', () => {
  it('lists the supported languages, and the ones the plan holds', async () => {
    mocks.heldHelpCenterLocales.mockResolvedValue(['fr'])
    expect(await getTextLanguages('help_center')).toEqual({
      defaultLanguage: 'en',
      extra: ['de', 'fr'],
      held: ['fr'],
      canTranslate: true,
    })
    expect((await getTextLanguages('messenger')).held).toEqual([])
  })

  it('lists for the messenger any other language with stored texts', async () => {
    mocks.getWidgetConfig.mockResolvedValue({
      translations: {
        en: { welcomeMessage: 'Hi' },
        de: { welcomeMessage: 'Hallo' },
        es: { welcomeMessage: 'Hola' },
        nl: { welcomeMessage: ' ' },
      },
    })
    expect((await getTextLanguages('messenger')).extra).toEqual(['de', 'fr', 'es'])
    expect((await getTextLanguages('help_center')).extra).toEqual(['de', 'fr'])
  })

  it('offers no drafts without a model, or without the plan for help center texts', async () => {
    mocks.isFeatureLive.mockResolvedValue(false)
    expect((await getTextLanguages('help_center')).canTranslate).toBe(false)
    expect((await getTextLanguages('messenger')).canTranslate).toBe(true)
    mocks.translationModelFor.mockReturnValue(null)
    expect((await getTextLanguages('messenger')).canTranslate).toBe(false)
  })
})
