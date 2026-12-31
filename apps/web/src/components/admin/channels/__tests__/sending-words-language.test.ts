/**
 * The sending addresses and domains in the teammate's language: a failed
 * action the server sends with values (through the real wire adapter), a record's fix line, and the
 * ownership deadline, worded from the German catalogue.
 */
import { describe, expect, it, vi } from 'vitest'
import { createIntl } from 'react-intl'
import de from '@/locales/de.json'
import { ServiceUnavailableError } from '@/lib/shared/errors'
import { typedErrorSerializationAdapter } from '@/lib/shared/typed-error-serialization'
import { englishIntl } from '@/test/english-intl'
import { recordStatus } from '../dns-record-table'
import { ownershipWarning, recordLabel } from '../sending-domain-view'
import { sendingErrorText } from '../sending-error-text'

vi.mock('@/lib/client/error-text', () => ({
  errorText: (_error: unknown, fallback: string) => `server: ${fallback}`,
}))

const german = createIntl({ locale: 'de', messages: de })

/** A failed action as the server throws it, revived as the browser sees it. */
function failure(values: Record<string, string>) {
  const thrown = Object.assign(
    new ServiceUnavailableError('SENDING_DOMAIN_ACTION_FAILED', 'Couldn’t check the records.'),
    { values }
  )
  const adapter = typedErrorSerializationAdapter as unknown as {
    test: (value: unknown) => boolean
    toSerializable: (value: unknown) => unknown
    fromSerializable: (value: unknown) => unknown
  }
  if (!adapter.test(thrown)) return new Error(thrown.message)
  return adapter.fromSerializable(adapter.toSerializable(thrown))
}

describe('sending words in German', () => {
  it('words a failed check from the values the server sends', () => {
    const text = sendingErrorText(
      german,
      failure({ action: 'verify', reason: 'failed', ask: 'support' }),
      'Die Einträge konnten nicht geprüft werden.'
    )
    expect(text).toBe(
      'Die Einträge konnten nicht geprüft werden. Versuch es noch einmal. Wenn es weiter fehlschlägt, wende dich an den Support.'
    )
    expect(
      sendingErrorText(
        german,
        failure({ action: 'test', reason: 'unreachable', ask: 'admin' }),
        'x'
      )
    ).toBe('Der E-Mail-Anbieter war nicht erreichbar. Versuch es in einer Minute noch einmal.')
  })

  it('leaves any other error to the error notice', () => {
    expect(sendingErrorText(german, new Error('boom'), 'Fallback')).toBe('server: Fallback')
  })

  it('names a record and its fix, and the deadline, in German', () => {
    expect(recordLabel(german, { purpose: 'mail-from', type: 'MX' })).toBe('Return-Path')
    expect(
      recordStatus(
        german,
        {
          type: 'TXT',
          host: '_quackback',
          value: 'x',
          purpose: 'ownership',
          check: { state: 'missing', checkedAt: '2026-11-03T10:00:00.000Z' },
        },
        { domain: 'acme.com', phase: 'attention' }
      ).fix
    ).toBe('Wir konnten diesen Eintrag nicht finden. Füge ihn mit dem Namen und Wert oben hinzu.')
    expect(
      ownershipWarning(
        german,
        { domain: 'acme.com', ownershipDeadline: '2026-11-17T10:00:00.000Z' },
        'de'
      )
    ).toBe(
      'Füge diesen Eintrag bis zum 17. November 2026 wieder hinzu, um weiter von acme.com zu senden.'
    )
  })

  it('keeps an unknown purpose as stored', () => {
    expect(recordLabel(englishIntl, { purpose: 'spf-extra', type: 'TXT' })).toBe('spf-extra')
  })
})
