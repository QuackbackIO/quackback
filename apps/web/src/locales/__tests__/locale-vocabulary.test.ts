import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FORBIDDEN_DASHES } from '../tooling/checks'

const dir = join(import.meta.dirname, '..')
const catalogues = readdirSync(dir)
  .filter((file) => file.endsWith('.json'))
  .map((file) => ({
    locale: file.replace('.json', ''),
    messages: JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, string>,
  }))

describe('one word per product in each language', () => {
  it.each(catalogues)(
    '$locale names the changelog the same in the admin and the portal',
    ({ messages }) => {
      expect(messages['admin.nav.changelog']).toBe(messages['portal.header.nav.changelog'])
    }
  )

  it.each(catalogues)(
    "$locale keeps the help menu's What's new apart from the changelog",
    ({ messages }) => {
      expect(messages['admin.help.whatsNew']).not.toBe(messages['admin.nav.changelog'])
    }
  )
})

describe('one word per label in the inbox', () => {
  const english = catalogues.find(({ locale }) => locale === 'en')!.messages
  // Short labels (a status, an empty value) the inbox shows in many places.
  const labels = Object.entries(english).filter(
    ([key, text]) =>
      (key.startsWith('admin.inbox.') || key.startsWith('admin.ticketActivity.')) &&
      !text.includes('{') &&
      text.split(' ').length <= 2
  )

  it.each(catalogues)('$locale words each short inbox label one way', ({ messages }) => {
    const words = new Map<string, Map<string, string>>()
    for (const [key, text] of labels) {
      const byWord = words.get(text) ?? new Map<string, string>()
      byWord.set(messages[key] ?? '', key)
      words.set(text, byWord)
    }
    const split = [...words]
      .filter(([, byWord]) => byWord.size > 1)
      .map(([text, byWord]) => `${text}: ${[...byWord.keys()].join(' / ')}`)
    expect(split).toEqual([])
  })
})

describe('one word per meaning in the product area', () => {
  it.each(catalogues)(
    '$locale names an activity with no person behind it as the inbox does',
    ({ messages }) => {
      // "System" as the actor of a sentence, not the theme option that follows the system.
      expect(messages['admin.feedback.activity.system']).toBe(
        messages['admin.ticketActivity.system']
      )
    }
  )

  it.each(catalogues)("$locale asks for a voter's name as for a new person's", ({ messages }) => {
    expect(messages['admin.feedback.voters.name']).toBe(messages['admin.people.new.nameLabel'])
  })
})

describe('punctuation', () => {
  // The translation pipeline refuses a draft by the same rule.
  it.each(catalogues)('$locale has no em dash, en dash or horizontal bar', ({ messages }) => {
    const dashed = Object.entries(messages)
      .filter(([, text]) => FORBIDDEN_DASHES.test(text))
      .map(([key]) => key)
    expect(dashed).toEqual([])
  })
})
