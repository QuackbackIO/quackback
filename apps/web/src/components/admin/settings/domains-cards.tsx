import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { DOMAIN_VERIFICATION_ANCHOR } from '@/lib/shared/domains-permissions'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { UpgradeNotice } from '@/components/admin/upgrade'
import { Button } from '@/components/ui/button'
import { StateBadge } from '@/components/shared/state-badge'
import {
  DnsRecordTable,
  FULL_NAMES_NOTE,
  type DnsRecordRow,
} from '@/components/shared/dns-record-table'
import type { CustomDomainInstruction } from '@/lib/server/control-plane/client'
import type { ShownProofSource } from '@/lib/shared/domain-proof'
import { DOMAIN_WORDS, pendingProvenText } from '@/components/admin/settings/domain-words'
import { ENGLISH_INTL } from '@/components/ui/use-optional-intl'

/** A hostname, with how its ownership was accepted when a proven zone covered it. */
type HostnameRow = CustomDomainInstruction & { provenBy?: ShownProofSource | null }

export function QuackbackUrlCard(props: {
  platformLabel: string
  domainSuffix: string
  pending: boolean
  error: Error | null
  onPlatformLabelChange: (value: string) => void
  onSubmit: () => void
}) {
  const intl = useIntl()
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.domains.domainsCards.workspaceUrl',
        defaultMessage: 'Workspace URL',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.domains.domainsCards.theAddressCustomersUse',
        defaultMessage: 'The address customers use for this workspace.',
      })}
    >
      <form
        className="max-w-xl space-y-5"
        onSubmit={(event) => {
          event.preventDefault()
          props.onSubmit()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="platform-label" className="text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.domains.domainsCards.workspaceUrl2"
              defaultMessage="Workspace URL"
            />
          </Label>
          <div className="flex h-9 items-center border border-input bg-transparent shadow-xs transition-[color,box-shadow] outline-none focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px] dark:bg-input/30 [border-radius:calc(var(--radius)*0.8)]">
            <Input
              id="platform-label"
              value={props.platformLabel}
              onChange={(event) => props.onPlatformLabelChange(event.target.value)}
              className="h-full border-0 focus-visible:ring-0"
              maxLength={63}
              autoCapitalize="none"
              autoCorrect="off"
              disabled={props.pending}
            />
            <span className="shrink-0 pe-3 text-sm text-muted-foreground">
              .{props.domainSuffix}
            </span>
          </div>
        </div>
        {props.error && (
          <p role="alert" className="text-sm text-destructive">
            {props.error.message ||
              intl.formatMessage({
                id: 'admin.settings.domains.domainsCards.saveFailed',
                defaultMessage: 'Could not save Workspace URL. Try again.',
              })}
          </p>
        )}
        <Button type="submit" disabled={props.pending || !props.platformLabel.trim()}>
          {props.pending && <ArrowPathIcon className="h-4 w-4 animate-spin" />}
          <FormattedMessage id="admin.settings.domains.domainsCards.save" defaultMessage="Save" />
        </Button>
      </form>
    </SettingsCard>
  )
}

/** A well-formed TXT record the operator returned; anything else renders nothing. */
function isTxtRecord(value: unknown): value is { name: string; value: string } {
  if (!value || typeof value !== 'object') return false
  const record = value as { name?: unknown; value?: unknown }
  return typeof record.name === 'string' && typeof record.value === 'string'
}

const READINESS_STATE = {
  pending: 'waiting',
  ready: 'found',
  failed: 'problem',
} as const

/**
 * The records a hostname needs: the CNAME that routes it and, until ownership
 * is accepted, the TXT that proves this workspace controls it. Each row shows
 * its own state when the operator reports one, else the hostname's overall
 * readiness. A failure is explained once, under the last record not yet found.
 */
export function hostnameRecords(
  domain: HostnameRow,
  intl: IntlShape = ENGLISH_INTL
): DnsRecordRow[] {
  const failed = domain.readiness === 'failed'
  const records: DnsRecordRow[] = [
    {
      label: intl.formatMessage(DOMAIN_WORDS.routing),
      type: 'CNAME',
      name: domain.hostname,
      value: domain.cnameTarget,
      state: READINESS_STATE[domain.routing ?? domain.readiness],
    },
  ]
  // An operator that does not report ownershipVerified signals accepted
  // ownership only through a proven zone; otherwise its TXT follows readiness.
  const reportsOwnership = domain.ownershipVerified !== undefined
  const provenZone = !reportsOwnership && domain.ownership === 'proven-zone'
  if (!provenZone && isTxtRecord(domain.ownershipProof)) {
    records.push({
      label: intl.formatMessage(DOMAIN_WORDS.verification),
      type: 'TXT',
      name: domain.ownershipProof.name,
      value: domain.ownershipProof.value,
      state: !reportsOwnership
        ? READINESS_STATE[domain.readiness]
        : domain.ownershipVerified
          ? 'found'
          : failed
            ? 'problem'
            : 'waiting',
    })
  }
  const unresolved = records.filter((record) => record.state !== 'found').at(-1)
  if (unresolved) {
    unresolved.problem = intl.formatMessage({
      id: 'admin.settings.domains.domainsCards.couldNotConfirm',
      defaultMessage: "We couldn't confirm these records. Check each name and value, then verify.",
    })
  }
  return records
}

/** No badge when ready; Pending while waiting; Needs attention when failed. */
function ReadinessBadge({ readiness }: { readiness: CustomDomainInstruction['readiness'] }) {
  if (readiness === 'ready') return null
  return <StateBadge state={readiness === 'pending' ? 'pending' : 'attention'} />
}

export function DomainsCard(props: {
  entitled: boolean
  domains: HostnameRow[]
  /** The custom domains could not be read: the list is not known to be empty. */
  domainsUnavailable?: boolean
  hostname: string
  pending: boolean
  error: Error | null
  onHostnameChange: (value: string) => void
  onAdd: () => void
  onRefresh: (hostname: string) => void
  onMakePrimary: (hostname: string) => void
  /** Whether a section uses the hostname: such a domain is never made primary. */
  usedBySection?: (hostname: string) => boolean
  onRemove: (hostname: string) => void
  /** The page's plan limits notice already offers the upgrade: no box of its own. */
  pausedNoticeShown?: boolean
}) {
  const intl = useIntl()
  return (
    <SettingsCard
      id={DOMAIN_VERIFICATION_ANCHOR}
      title={intl.formatMessage({
        id: 'admin.settings.domains.domainsCards.domainVerification',
        defaultMessage: 'Domain verification',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.domains.domainsCards.addADomainHere',
        defaultMessage: 'Add a domain here, then choose what it is used for under Custom domains.',
      })}
    >
      {!props.entitled ? (
        props.pausedNoticeShown ? null : (
          <UpgradeNotice entitlement="customDomain" />
        )
      ) : (
        <form
          className="max-w-xl space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            props.onAdd()
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="custom-hostname" className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.domains.domainsCards.domain"
                defaultMessage="Domain"
              />
            </Label>
            <Input
              id="custom-hostname"
              value={props.hostname}
              onChange={(event) => props.onHostnameChange(event.target.value)}
              placeholder="feedback.example.com"
              autoCapitalize="none"
              autoCorrect="off"
              disabled={props.pending}
            />
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={props.pending || props.domainsUnavailable || !props.hostname.trim()}
          >
            <FormattedMessage
              id="admin.settings.domains.domainsCards.addDomain"
              defaultMessage="Add domain"
            />
          </Button>
        </form>
      )}

      {props.error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {props.error.message}
        </p>
      )}

      {props.domainsUnavailable && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {intl.formatMessage(DOMAIN_WORDS.customDomainsUnreadable)}
        </p>
      )}

      {props.domains.length > 0 && (
        <ul className="mt-6 divide-y divide-border/50">
          {props.domains.map((domain) => (
            <li key={domain.hostname} className="space-y-3 py-4 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{domain.hostname}</span>
                    <ReadinessBadge readiness={domain.readiness} />
                  </div>
                  {domain.isPrimary && (
                    <p className="mt-px text-[13px] text-muted-foreground">
                      <FormattedMessage
                        id="admin.settings.domains.domainsCards.primary"
                        defaultMessage="Primary"
                      />
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={props.pending}
                    onClick={() => props.onRefresh(domain.hostname)}
                  >
                    <FormattedMessage
                      id="admin.settings.domains.domainsCards.verify"
                      defaultMessage="Verify"
                    />
                  </Button>
                  {domain.readiness === 'ready' &&
                    !domain.isPrimary &&
                    !props.usedBySection?.(domain.hostname) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={props.pending}
                        onClick={() => props.onMakePrimary(domain.hostname)}
                      >
                        <FormattedMessage
                          id="admin.settings.domains.domainsCards.makePrimary"
                          defaultMessage="Make primary"
                        />
                      </Button>
                    )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={props.pending}
                    onClick={() => props.onRemove(domain.hostname)}
                  >
                    <FormattedMessage
                      id="admin.settings.domains.domainsCards.remove"
                      defaultMessage="Remove"
                    />
                  </Button>
                </div>
              </div>
              {domain.readiness !== 'ready' && (
                <div className="space-y-1">
                  <DnsRecordTable records={hostnameRecords(domain, intl)} />
                  {domain.provenBy && (
                    <p className="text-xs text-muted-foreground">
                      {pendingProvenText(domain.provenBy, intl)}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {intl.formatMessage(FULL_NAMES_NOTE)}
                  </p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  )
}
