/** The suggested update messages are public copy: in the workspace's main language. */
import { describe, expect, it, vi } from 'vitest'

const limit = vi.fn()
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: { select: () => ({ from: () => ({ limit }) }) },
}))
const mainLanguage = vi.fn()
vi.mock('@/lib/server/domains/settings/main-language', () => ({
  mainLanguageOfRow: () => mainLanguage(),
}))

import { suggestedUpdates } from '../status.update-words'

describe('suggestedUpdates', () => {
  it('words each message in the main language', async () => {
    limit.mockResolvedValue([{}])
    mainLanguage.mockReturnValue('en')
    const english = await suggestedUpdates()
    expect(english.completed).toBe('This scheduled maintenance is complete.')
    mainLanguage.mockReturnValue('de')
    const german = await suggestedUpdates()
    expect(Object.keys(german)).toEqual(Object.keys(english))
    for (const key of Object.keys(english)) expect(german[key]).not.toBe(english[key])
  })

  it('falls back to English when the settings cannot be read', async () => {
    limit.mockRejectedValue(new Error('down'))
    expect((await suggestedUpdates()).resolved).toBe('This incident has been resolved.')
  })

  it('has none for the first status of either kind', async () => {
    limit.mockResolvedValue([{}])
    mainLanguage.mockReturnValue('en')
    const words = await suggestedUpdates()
    expect(words.scheduled).toBeUndefined()
    expect(words.investigating).toBeUndefined()
  })
})
