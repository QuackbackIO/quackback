import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { englishIntl } from '@/test/english-intl'
import { SYNC_KIND_LABELS, SYNC_LABELS, type SyncState } from '@/lib/shared/integration-sync'
import { attemptWord, syncKindWord, syncStateWord } from '../sync-words'

describe('sync history words', () => {
  it('reads every state and kind as the shared English for an English teammate', () => {
    for (const state of Object.keys(SYNC_LABELS) as SyncState[]) {
      expect(syncStateWord(englishIntl, state)).toBe(SYNC_LABELS[state])
    }
    for (const [kind, label] of Object.entries(SYNC_KIND_LABELS)) {
      expect(syncKindWord(englishIntl, kind)).toBe(label)
    }
    expect(syncKindWord(englishIntl, 'something-new')).toBe('Sync activity')
  })

  it('words states, kinds and attempt outcomes in German and Arabic', () => {
    const german = createIntl({ locale: 'de', messages: de })
    expect(syncStateWord(german, 'conflict')).toBe('Prüfung nötig')
    expect(syncKindWord(german, 'receive-status')).toBe('Status empfangen')
    expect(attemptWord(german, 'manually_verified')).toBe('Manuell verknüpft')
    expect(attemptWord(german, 'something-else')).toBe('Erfasst')
    const arabic = createIntl({ locale: 'ar', messages: ar })
    for (const state of Object.keys(SYNC_LABELS) as SyncState[]) {
      expect(syncStateWord(arabic, state)).not.toBe(SYNC_LABELS[state])
    }
  })
})
