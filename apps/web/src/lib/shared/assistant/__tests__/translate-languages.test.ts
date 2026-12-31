import { describe, expect, it } from 'vitest'
import { TRANSLATE_LANGUAGES, translateLanguagesBySupport } from '../copilot-contract'

describe("Copilot's translate languages", () => {
  it('puts the supported languages first, in their own order, and the rest after', () => {
    const { supported, rest } = translateLanguagesBySupport(['fr', 'pt-br', 'de'])
    expect(supported.map((l) => l.value)).toEqual(['French', 'Portuguese (Brazil)', 'German'])
    expect(rest).toHaveLength(TRANSLATE_LANGUAGES.length - 3)
    expect(rest.map((l) => l.value)).not.toContain('French')
  })

  it('offers every language when none is known to be supported', () => {
    expect(translateLanguagesBySupport([])).toEqual({ supported: [], rest: TRANSLATE_LANGUAGES })
  })
})
