/**
 * A sending domain's records in the shared record table, with what our last
 * lookup found for each.
 *
 * Names are relative to the zone the domain sits in, since most DNS hosts
 * append it: the domain itself, or the parent that holds a subdomain.
 */
import { useIntl, type IntlShape } from 'react-intl'
import { usePageLocale } from '@/components/ui/local-date'
import {
  DnsRecordTable,
  type DnsRecordRow,
  type DnsRecordState,
} from '@/components/shared/dns-record-table'
import type { DnsRecordDTO, SendingDomainDTO } from '@/lib/server/functions/channel-accounts'
import {
  ownershipWarning,
  provesOwnership,
  recordLabel,
  recordName,
  recordTypeLabel,
  signingMode,
  zoneOf,
  type DomainPhase,
} from './sending-domain-view'

/** A record's state and, when it needs fixing, the one sentence that says how. */
export function recordStatus(
  intl: IntlShape,
  record: DnsRecordDTO,
  ctx: { domain: string; phase: DomainPhase }
): { state: DnsRecordState; fix?: string } {
  const check = record.check
  if (!check) return { state: 'waiting' }
  switch (check.state) {
    case 'found':
      return { state: 'found' }
    case 'proxied':
      return {
        state: 'problem',
        fix: intl.formatMessage({
          id: 'admin.settings.domains.sending.recordTable.proxied',
          defaultMessage:
            'This name returns an address instead of pointing to the value above. Turn off any proxy for it.',
        }),
      }
    case 'mismatch':
      if (check.reason === 'truncated') {
        return {
          state: 'problem',
          fix: intl.formatMessage({
            id: 'admin.settings.domains.sending.recordTable.truncated',
            defaultMessage:
              'Your DNS host cut this value short. Paste it again, or use Copy as parts.',
          }),
        }
      }
      if (check.reason === 'quoted') {
        return {
          state: 'problem',
          fix: intl.formatMessage({
            id: 'admin.settings.domains.sending.recordTable.quoted',
            defaultMessage:
              'Your DNS host saved the quote marks as part of this value. Paste it again without them.',
          }),
        }
      }
      return {
        state: 'problem',
        fix:
          check.reason === 'doubled-name'
            ? intl.formatMessage(
                {
                  id: 'admin.settings.domains.sending.recordTable.doubledName',
                  defaultMessage:
                    'The domain looks like it was entered twice. Use just the part before .{domain}.',
                },
                { domain: ctx.domain }
              )
            : check.seen
              ? intl.formatMessage(
                  {
                    id: 'admin.settings.domains.sending.recordTable.mismatchSeen',
                    defaultMessage:
                      'This name has a different value: {seen}. Replace it with the value above.',
                  },
                  { seen: check.seen }
                )
              : intl.formatMessage({
                  id: 'admin.settings.domains.sending.recordTable.mismatch',
                  defaultMessage:
                    'This name has a different value. Replace it with the value above.',
                }),
      }
    case 'missing':
      return ctx.phase === 'setting-up'
        ? { state: 'waiting' }
        : {
            state: 'problem',
            fix: intl.formatMessage({
              id: 'admin.settings.domains.sending.recordTable.missing',
              defaultMessage: "We couldn't find this record. Add it with the name and value above.",
            }),
          }
  }
}

/** The records a sending domain needs, in the shared record table. */
export function SendingRecordTable({
  domain,
  phase,
}: {
  domain: SendingDomainDTO
  phase: DomainPhase
}) {
  const intl = useIntl()
  const locale = usePageLocale()
  return (
    <DnsRecordTable
      records={domain.dnsRecords.map((r): DnsRecordRow => {
        // The doubled-name fix names what the form appended, which is the zone.
        const status = recordStatus(intl, r, { domain: zoneOf(domain), phase })
        // A live domain's missing ownership record says when it has to be back by.
        const warning = provesOwnership(domain, r) ? ownershipWarning(intl, domain, locale) : null
        if (warning && status.state === 'problem') status.fix = warning
        return {
          label: recordLabel(intl, r, signingMode(domain)),
          type: recordTypeLabel(r),
          name: recordName(r, domain),
          value: r.value,
          state: status.state,
          problem: status.fix,
        }
      })}
    />
  )
}
