/**
 * The one sentence under a record that needs fixing, for the ways a DNS host
 * mangles a long signing key value, and how a return path CNAME reads.
 */
import { describe, expect, it } from 'vitest'
import type { DnsRecordDTO, SendingDomainDTO } from '@/lib/server/functions/channel-accounts'
import { englishIntl } from '@/test/english-intl'
import { recordStatus } from '../dns-record-table'
import {
  failingRecordName,
  instructionsText,
  ownershipWarning,
  provesOwnership,
  recordLabel,
  recordTypeLabel,
} from '../sending-domain-view'

const CHECKED = '2026-11-03T10:00:00.000Z'
const key = (check: DnsRecordDTO['check']): DnsRecordDTO => ({
  type: 'TXT',
  host: 'qb1._domainkey',
  value: `v=DKIM1; k=rsa; p=${'A'.repeat(392)}`,
  purpose: 'dkim',
  check,
})
const ctx = { domain: 'acme.com', phase: 'not-found' as const }

describe('recordStatus for a mangled signing key', () => {
  it('says the host cut the value short', () => {
    expect(
      recordStatus(
        englishIntl,
        key({
          state: 'mismatch',
          seen: 'v=DKIM1; k=rsa; p=AAA',
          reason: 'truncated',
          checkedAt: CHECKED,
        }),
        ctx
      )
    ).toEqual({
      state: 'problem',
      fix: 'Your DNS host cut this value short. Paste it again, or use Copy as parts.',
    })
  })

  it('says the value was saved with its quote marks', () => {
    expect(
      recordStatus(
        englishIntl,
        key({ state: 'mismatch', seen: '"v=DKIM1" "p=AAA"', reason: 'quoted', checkedAt: CHECKED }),
        ctx
      )
    ).toEqual({
      state: 'problem',
      fix: 'Your DNS host saved the quote marks as part of this value. Paste it again without them.',
    })
  })
})

describe('a DKIM key record', () => {
  it('is labelled and named DKIM', () => {
    expect(recordLabel(englishIntl, key(undefined), 'byo')).toBe('DKIM')
    const domain = {
      domain: 'acme.com',
      preflight: {},
      dnsRecords: [key({ state: 'missing', checkedAt: CHECKED })],
    } as SendingDomainDTO
    expect(failingRecordName(englishIntl, domain)).toBe('DKIM record')
  })
})

describe('a return path that is one CNAME', () => {
  const returnPath = (check?: DnsRecordDTO['check']): DnsRecordDTO => ({
    type: 'CNAME',
    host: 'qb-bounce',
    value: 'ws-abc.bounces.example.net',
    purpose: 'mail-from',
    check,
  })

  it('is labelled, typed and listed like any return path record', () => {
    expect(recordLabel(englishIntl, returnPath(), 'byo')).toBe('Return path')
    expect(recordTypeLabel(returnPath())).toBe('CNAME')
    const domain = {
      domain: 'acme.com',
      preflight: {},
      dnsRecords: [
        returnPath({ state: 'mismatch', seen: 'ws-other.bounces.example.net', checkedAt: CHECKED }),
      ],
    } as SendingDomainDTO
    expect(failingRecordName(englishIntl, domain)).toBe('return path record')
    expect(instructionsText(englishIntl, domain)).toContain(
      'CNAME  qb-bounce  ws-abc.bounces.example.net'
    )
  })

  it('names the target found when it points elsewhere', () => {
    expect(
      recordStatus(
        englishIntl,
        returnPath({ state: 'mismatch', seen: 'ws-other.bounces.example.net', checkedAt: CHECKED }),
        ctx
      )
    ).toEqual({
      state: 'problem',
      fix: 'This name has a different value: ws-other.bounces.example.net. Replace it with the value above.',
    })
  })
})

describe('a live domain whose ownership record went missing', () => {
  const ownership: DnsRecordDTO = {
    type: 'TXT',
    host: '_quackback',
    value: 'quackback-domain-verification=abc',
    purpose: 'ownership',
    check: { state: 'missing', checkedAt: CHECKED },
  }

  it('says when the record has to be back by', () => {
    expect(
      ownershipWarning(
        englishIntl,
        { domain: 'acme.com', ownershipDeadline: '2026-11-17T10:00:00.000Z' },
        'en'
      )
    ).toBe('Add this record back by November 17, 2026 to keep sending from acme.com.')
    expect(
      ownershipWarning(englishIntl, { domain: 'acme.com', ownershipDeadline: null }, 'en')
    ).toBeNull()
  })

  it("words the date in the page's language", () => {
    expect(
      ownershipWarning(
        englishIntl,
        { domain: 'acme.com', ownershipDeadline: '2026-11-17T10:00:00.000Z' },
        'de'
      )
    ).toBe('Add this record back by 17. November 2026 to keep sending from acme.com.')
  })

  it('still names the ownership record as the one to fix', () => {
    const domain = {
      domain: 'acme.com',
      status: 'verified',
      verifiedAt: CHECKED,
      ownershipDeadline: '2026-11-17T10:00:00.000Z',
      dkimMode: 'easy',
      dnsRecords: [ownership],
    } as SendingDomainDTO
    expect(failingRecordName(englishIntl, domain)).toBe('verification record')
  })

  it('knows which records prove ownership', () => {
    expect(provesOwnership({ dkimMode: 'easy' }, ownership)).toBe(true)
    expect(provesOwnership({ dkimMode: 'byo' }, key(undefined))).toBe(true)
    expect(provesOwnership({ dkimMode: 'easy' }, { purpose: 'dkim', type: 'CNAME' })).toBe(false)
  })
})
