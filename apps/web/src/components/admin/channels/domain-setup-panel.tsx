/**
 * The records for one sending domain, shown under the first address that uses
 * it: what to publish while it is being set up or needs fixing, and what to
 * keep in place once it is live.
 *
 * While records are still wanted it also says how many were found and where
 * the domain's DNS is managed when its nameservers say, each in one line, and
 * copies the records for whoever manages the DNS.
 */
import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { getTimeAgo } from '@/components/ui/time-ago'
import { DnsRecordTable } from '@/components/shared/dns-record-table'
import { Button } from '@/components/ui/button'
import { useCopyToClipboard } from '@/lib/client/hooks/use-copy-to-clipboard'
import type { SendingDomainDTO } from '@/lib/server/functions/channel-accounts'
import { SendingRecordTable } from './dns-record-table'
import {
  dnsHostGuide,
  instructionsText,
  lacksDmarc,
  lastCheckedAt,
  recordLabel,
  recordsFound,
  signingKeyFailing,
  signingKeyProblem,
  signsWithUnlistedKey,
  SUGGESTED_DMARC,
  zoneOf,
  type DomainPhase,
} from './sending-domain-view'

export function DomainSetupPanel({
  domain,
  phase,
  onCheckAgain,
  checking = false,
  hideName = false,
}: {
  domain: SendingDomainDTO
  phase: DomainPhase
  onCheckAgain: () => void
  checking?: boolean
  /** On a page already titled with the domain: a verified panel does not name it again. */
  hideName?: boolean
}) {
  // Was live once and is not now: the records were there, so this is a fix.
  const intl = useIntl()
  const broken = phase === 'attention' && domain.verifiedAt !== null
  const checked = lastCheckedAt(domain)
  const checkedAgo = checked ? getTimeAgo(checked, intl.locale) : null
  const checkedTitle = checkedAgo
    ? intl.formatMessage(
        {
          id: 'admin.settings.domains.sending.domainSetupPanel.lastCheckedTitle',
          defaultMessage: 'Last checked {ago}',
        },
        { ago: checkedAgo }
      )
    : undefined
  // Said in the line while records are wanted: it is what a press of Check now changes.
  const lastChecked = checkedAgo
    ? intl.formatMessage(
        {
          id: 'admin.settings.domains.sending.domainSetupPanel.lastChecked',
          defaultMessage: 'Last checked {ago}.',
        },
        { ago: checkedAgo }
      )
    : ''
  const { found, total } = recordsFound(domain)
  const host = phase === 'live' ? null : dnsHostGuide(intl, domain)

  return (
    <div
      data-slot="domain-setup-panel"
      className="space-y-3 border-t border-border/50 bg-muted/20 px-4 py-3 sm:px-6"
    >
      {!(hideName && phase === 'live') && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h3 className="text-sm font-medium">
            {phase === 'live' ? (
              domain.domain
            ) : (
              <FormattedMessage
                id="admin.settings.domains.sending.domainSetupPanel.heading"
                defaultMessage="{broken, select, yes {Fix {domain}} other {Set up {domain}}}"
                values={{ broken: broken ? 'yes' : 'no', domain: domain.domain }}
              />
            )}
          </h3>
          {phase !== 'live' && total > 0 && (
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.domains.sending.domainSetupPanel.recordsFound"
                defaultMessage="{found, number} of {total, plural, one {# record} other {# records}} found"
                values={{ found, total }}
              />
            </p>
          )}
        </div>
      )}
      {host && (
        <p data-slot="dns-host" className="text-[13px] text-muted-foreground">
          <FormattedMessage
            id="admin.settings.domains.sending.domainSetupPanel.dnsHost"
            defaultMessage="Your DNS is at {host}."
            values={{ host: host.name }}
          />
          {host.tip ? ` ${host.tip}` : ''}
          {host.url && (
            <>
              {' '}
              <a
                href={host.url}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-foreground underline-offset-4 hover:underline"
              >
                <FormattedMessage
                  id="admin.settings.domains.sending.domainSetupPanel.openHost"
                  defaultMessage="Open {host}"
                  values={{ host: host.name }}
                />
              </a>
            </>
          )}
        </p>
      )}
      <SendingRecordTable domain={domain} phase={phase} />
      {signsWithUnlistedKey(domain) && (
        <p className="text-xs text-muted-foreground">
          <FormattedMessage
            id="admin.settings.domains.sending.domainSetupPanel.unlistedKey"
            defaultMessage="Signing uses a key already set up for {domain}."
            values={{ domain: domain.domain }}
          />
        </p>
      )}
      {signingKeyFailing(domain, phase) && (
        <p className="text-xs text-destructive">{signingKeyProblem(intl, domain.domain)}</p>
      )}
      {lacksDmarc(domain) && <DmarcAdvisory domain={domain} />}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {/* While it is being set up, when it was last looked at is said in the
            line itself: it is what changes when someone presses Check now. The
            line wraps within its own space, so the actions stay side by side. */}
        <span
          className="me-auto min-w-48 flex-1"
          title={phase === 'live' ? checkedTitle : undefined}
        >
          {phase === 'live'
            ? intl.formatMessage({
                id: 'admin.settings.domains.sending.domainSetupPanel.keepRecords',
                defaultMessage: 'Keep these records in place.',
              })
            : [
                intl.formatMessage(
                  {
                    id: 'admin.settings.domains.sending.domainSetupPanel.checkState',
                    defaultMessage:
                      "{state, select, setting_up {We check automatically and will let you know when it's verified.} broken {We can't find these records any more.} other {We haven't found these records yet.}}",
                  },
                  { state: phase === 'setting-up' ? 'setting_up' : broken ? 'broken' : 'not_found' }
                ),
                lastChecked,
              ]
                .filter(Boolean)
                .join(' ')}
        </span>
        {phase !== 'live' && (
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={checking} onClick={onCheckAgain}>
              <FormattedMessage
                id="admin.settings.domains.sending.domainSetupPanel.checkNow"
                defaultMessage="Check now"
              />
            </Button>
            <CopyInstructionsButton domain={domain} />
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * A domain with no DMARC record still verifies, so this is one line beside the
 * records, not among them, and the record itself is one press away.
 */
function DmarcAdvisory({ domain }: { domain: SendingDomainDTO }) {
  const intl = useIntl()
  const [shown, setShown] = useState(false)
  return (
    <div data-slot="dmarc-advisory" className="space-y-2">
      <p className="text-xs text-muted-foreground">
        <FormattedMessage
          id="admin.settings.domains.sending.domainSetupPanel.noDmarc"
          defaultMessage="No DMARC record on {zone}. Optional, but Gmail and Yahoo expect one from anyone sending in bulk."
          values={{ zone: zoneOf(domain) }}
        />{' '}
        <Button
          variant="link"
          size="sm"
          aria-expanded={shown}
          onClick={() => setShown((s) => !s)}
          className="h-auto p-0 text-xs font-medium text-foreground"
        >
          {shown
            ? intl.formatMessage({
                id: 'admin.settings.domains.sending.domainSetupPanel.hideRecord',
                defaultMessage: 'Hide the record',
              })
            : intl.formatMessage({
                id: 'admin.settings.domains.sending.domainSetupPanel.showRecord',
                defaultMessage: 'Show the record',
              })}
        </Button>
      </p>
      {shown && (
        <DnsRecordTable
          records={[
            {
              label: recordLabel(intl, { purpose: 'dmarc', type: 'TXT' }),
              state: 'waiting',
              ...SUGGESTED_DMARC,
            },
          ]}
        />
      )}
    </div>
  )
}

/** Copies the records as plain text, for whoever manages the domain's DNS. */
function CopyInstructionsButton({ domain }: { domain: SendingDomainDTO }) {
  const intl = useIntl()
  const { copied, copy } = useCopyToClipboard()
  return (
    <Button size="sm" variant="outline" onClick={() => copy(instructionsText(intl, domain))}>
      {copied
        ? intl.formatMessage({
            id: 'admin.settings.domains.sending.domainSetupPanel.copied',
            defaultMessage: 'Copied',
          })
        : intl.formatMessage({
            id: 'admin.settings.domains.sending.domainSetupPanel.copyInstructions',
            defaultMessage: 'Copy instructions',
          })}
    </Button>
  )
}
