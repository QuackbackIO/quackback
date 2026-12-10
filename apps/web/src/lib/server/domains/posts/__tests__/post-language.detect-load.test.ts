/**
 * A detector load that fails is not kept: the next post tries again, rather
 * than every later one failing until the process restarts.
 */
import { describe, expect, it, vi } from 'vitest'

const failNextLoad = vi.hoisted(() => ({ value: true }))
vi.mock('@/lib/shared/i18n', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/shared/i18n')>()
  return {
    ...original,
    loadMessages: vi.fn(async (locale: Parameters<typeof original.loadMessages>[0]) => {
      if (failNextLoad.value) {
        failNextLoad.value = false
        throw new Error('catalogue unavailable')
      }
      return original.loadMessages(locale)
    }),
  }
})

import { detectPostLanguage } from '../post-language.detect'

const german = {
  title: 'Bitte einen dunklen Modus für das Portal',
  content: 'Bitte einen Dunkelmodus, abends tun mir die Augen weh.',
}

describe('loading the detector', () => {
  it('tries again on the next post after a load fails', async () => {
    await expect(detectPostLanguage(german)).rejects.toThrow('catalogue unavailable')
    expect(await detectPostLanguage(german)).toBe('de')
  })
})
