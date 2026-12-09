import { describe, expect, it } from 'vitest'
import { checkScript, checkTranslation, neededPluralBranches, pluralProblems } from '../checks'

const errors = (...args: Parameters<typeof checkTranslation>) =>
  checkTranslation(...args)
    .filter((p) => p.severity === 'error')
    .map((p) => p.message)

describe('translation checks', () => {
  it('needs the plural branches a whole-number count reaches', () => {
    expect(neededPluralBranches('pl')).toEqual(['few', 'many', 'one'])
    expect(neededPluralBranches('ar')).toEqual(['few', 'many', 'one', 'two', 'zero'])
    // French "many" is for a million and more.
    expect(neededPluralBranches('fr')).toEqual(['one'])
    expect(neededPluralBranches('zh-cn')).toEqual([])
    expect(pluralProblems('pl', 'Pierwsze {count, plural, other {# kolumn}}')).toEqual([
      '{count} lacks few, many, one',
    ])
    expect(pluralProblems('pl', '{count, plural, =0 {Brak} other {# kolumn}}')).toEqual([])
  })

  it('refuses a message that does not parse, or changes placeholders or tags', () => {
    expect(errors('de', 'k', 'Hi {name}', 'Hallo {name')[0]).toMatch(/not a valid ICU message/)
    expect(errors('de', 'k', 'Hi {name}', 'Hallo {nom}')[0]).toMatch(/placeholders differ/)
    expect(errors('de', 'k', 'Read <b>this</b>', 'Lies das')[0]).toMatch(/tags differ/)
  })

  it('refuses the English copied over, unless the language keeps it as written', () => {
    expect(errors('de', 'k', 'Save changes', 'Save changes')).toEqual(['identical to the English'])
    expect(errors('ru', 'k', 'Save changes', 'Save changes')).toContain('identical to the English')
    expect(errors('de', 'k', 'API', 'API')).toEqual([])
    expect(errors('de', 'k', 'Status', 'Status')).toEqual([])
    expect(errors('fr', 'k', '{from} → {to}', '{from} → {to}')).toEqual([])
  })

  it('refuses an en dash as it does an em dash', () => {
    expect(errors('ru', 'k', '{start} to {end}', '{start} – {end}')).toEqual([
      'uses a long dash (em dash, en dash or bar)',
    ])
  })

  it('refuses digits other than 0-9, which the app never formats', () => {
    expect(errors('fa', 'k', 'Last 30 days', '۳۰ روز گذشته')).toContain(
      'uses digits other than 0-9'
    )
    expect(errors('fa', 'k', 'Last 30 days', '30 روز گذشته')).toEqual([])
  })

  it('refuses long dashes and letters from another script', () => {
    expect(errors('de', 'k', 'Save', 'Speichern — jetzt')).toEqual([
      'uses a long dash (em dash, en dash or bar)',
    ])
    expect(checkScript('pl', 'Save changes', 'Сохранить zmiany').foreign).toEqual([
      'С',
      'о',
      'х',
      'р',
      'а',
      'н',
      'и',
      'т',
      'ь',
    ])
  })

  it('needs a letter of its own script in a phrase, not in a name or an example', () => {
    expect(
      checkScript('ru', 'No guidance matches {query}.', 'No guidance matches {query}.').noOwnScript
    ).toBe(true)
    expect(checkScript('ru', 'Webhook URL', 'URL webhook').noOwnScript).toBe(false)
    expect(checkScript('th', 'you@company.com', 'name@example.com').noOwnScript).toBe(false)
    expect(checkScript('zh-cn', 'Never translate', 'Quackback\nAPI\nSDK').noOwnScript).toBe(false)
  })

  it('warns, without refusing, on a long draft or a missed glossary word', () => {
    const problems = checkTranslation(
      'de',
      'k',
      'Move to another board',
      'In eine ganz andere Kategorie des Arbeitsbereichs verschieben',
      [{ en: 'board', translation: 'Board' }]
    )
    expect(problems.map((p) => p.severity)).toEqual(['warning', 'warning'])
  })
})
