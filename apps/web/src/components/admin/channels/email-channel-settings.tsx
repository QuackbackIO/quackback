/**
 * Email settings, in two parts. The workspace part (Settings → Email) holds the
 * sending addresses and which of them each kind of email is sent from, because
 * feedback, changelog and status email send whether or not Support is on. The
 * support part (Support → Channels → Email) holds the support inbox and where
 * support replies come from. An address on a domain that is not live yet
 * carries that domain's setup panel under it.
 */
import { FormattedMessage, useIntl, type IntlShape } from 'react-intl'
import { usePageLocale } from '@/components/ui/local-date'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useRouter } from '@tanstack/react-router'
import { EnvelopeIcon, GlobeAltIcon } from '@heroicons/react/24/outline'
import { toast } from 'sonner'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { RowIcon, SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { EmptyState } from '@/components/shared/empty-state'
import { PhaseBadge } from './phase-badge'
import {
  useCreateInboundRoute,
  useRestartSendingDomainChecks,
  useSendTestEmail,
  useUpdateInboundTrust,
  useClearInboundForwarding,
} from '@/lib/client/mutations/channel-accounts'
import type { EmailSendersDTO, SendingDomainDTO } from '@/lib/server/functions/channel-accounts'
import { DomainSetupPanel } from './domain-setup-panel'
import {
  domainOf,
  removalNote,
  RemoveAddressDialog,
  RemoveDomainDialog,
  type AddressRemoval,
  type DomainRemoval,
  type SendingAddress,
} from './sending-removal'
import { SendingPausedNotice } from './sending-paused-notice'
import { SendFromCard, type SenderSurfaceKey } from './send-from-card'
import {
  useVerifyDomainLinks,
  VerifyDomainLink,
  type VerifyDomainTarget,
} from './verify-domain-link'
import { addDomainLink } from '@/lib/shared/domains-permissions'
import { addedDomainsQuery, verifiedDomainNames } from '@/lib/client/queries/channel-accounts'
import {
  inboundTarget,
  oldestFirst,
  senderLabel,
  useEmailConfigView,
  type AddressMode,
} from './email-config-view'
import { sendingErrorText } from './sending-error-text'
import { SendingAddressDialog, type SendingAddressDialogTarget } from './sending-address-dialog'
import {
  domainPhase,
  failingRecordName,
  ownershipWarning,
  signingKeyFailing,
  signingKeyProblem,
  type DomainPhase,
} from './sending-domain-view'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/shared/utils'
import { toastError } from '@/lib/client/error-notice'

/**
 * Show what the server actually refused, falling back to the generic line.
 *
 * The refusals on this card name a specific fix — publish a record, verify a
 * domain first — and swallowing them for a fixed string turns an answerable
 * problem into a mystery.
 */
const reason = (fallback: string) => (error: unknown) => toastError(error, fallback)

/**
 * Settings → Email: the addresses this workspace sends from, and which of them
 * the default and each product that is on uses.
 */
export function WorkspaceEmailSettings({ surfaces }: { surfaces: readonly SenderSurfaceKey[] }) {
  const intl = useIntl()
  const view = useEmailConfigView()
  const { data } = view
  // This page is settings.manage's, which adds and verifies domains too.
  const verifyLinkFor = useVerifyDomainLinks(view.addresses, true)
  return (
    <div className="space-y-6">
      <SendingPausedNotice
        paused={data?.sendingPaused ?? null}
        ownServer={data?.addressMode === 'any'}
      />
      <SendingAddressesSection
        addresses={view.addresses}
        domains={view.domains}
        senders={view.senders}
        workspaceName={view.workspaceName}
        platformFrom={view.platformFrom}
        platformName={view.platformName}
        addressMode={view.addressMode}
        ownDomains={view.ownDomains}
        loaded={data !== undefined}
        verifyLinkFor={verifyLinkFor}
      />
      {/* With no address there is nothing to choose between, so the card
          waits for one rather than showing a row of single-option selects. */}
      {view.addresses.length > 0 && (
        <SendFromCard
          {...view.sendFrom}
          rows={['default', ...surfaces]}
          // Where "Change" on a product's page lands: `SEND_FROM_ANCHOR` in
          // surface-sender-row.tsx, repeated here because importing that row
          // would load it with this page. A test holds the two together.
          id="send-from"
          onError={reason(
            intl.formatMessage({
              id: 'admin.settings.domains.sending.emailChannelSettings.sendFromFailed',
              defaultMessage: "Couldn't change where email is sent from.",
            })
          )}
        />
      )}
    </div>
  )
}

/**
 * Support → Channels → Email: the support inbox, and the one sender a support
 * lead may choose, where support replies come from. The addresses themselves
 * are managed on Settings → Email.
 */
export function SupportInboxSettings({ canManageSending }: { canManageSending: boolean }) {
  const intl = useIntl()
  const view = useEmailConfigView()
  const { data } = view
  return (
    <div className="space-y-6">
      <SendingPausedNotice
        paused={data?.sendingPaused ?? null}
        ownServer={data?.addressMode === 'any'}
      />
      <InboundRouteSection
        forwardingTarget={inboundTarget(data?.inboundRoute)}
        platformAddress={data?.platformAddress ?? null}
        inboundTrust={data?.inboundRoute?.inboundTrust ?? 'strict'}
      />
      <SendFromCard
        {...view.sendFrom}
        rows={['support']}
        title={intl.formatMessage({
          id: 'admin.settings.domains.sending.emailChannelSettings.replies',
          defaultMessage: 'Replies',
        })}
        description={
          canManageSending
            ? intl.formatMessage({
                id: 'admin.settings.domains.sending.emailChannelSettings.repliesDescription',
                defaultMessage: 'The address support replies come from.',
              })
            : intl.formatMessage({
                id: 'admin.settings.domains.sending.emailChannelSettings.repliesDescriptionAsk',
                defaultMessage:
                  'The address support replies come from. An admin adds sending addresses in Settings > Email.',
              })
        }
        action={
          canManageSending ? (
            <Button variant="outline" size="sm" asChild>
              <Link to="/admin/settings/email" search={{ tab: 'sender' }}>
                <FormattedMessage
                  id="admin.settings.domains.sending.emailChannelSettings.manageSendingAddresses"
                  defaultMessage="Manage sending addresses"
                />
              </Link>
            </Button>
          ) : undefined
        }
        onError={reason(
          intl.formatMessage({
            id: 'admin.settings.domains.sending.emailChannelSettings.replyFromFailed',
            defaultMessage: "Couldn't change where support replies come from.",
          })
        )}
      />
    </div>
  )
}

/** How the two inbound trust settings are offered. */
const TRUST_OPTIONS = [
  {
    value: 'strict',
    label: {
      id: 'admin.settings.domains.sending.emailChannelSettings.trustStrict',
      defaultMessage: 'Quarantine',
    },
  },
  {
    value: 'lenient',
    label: {
      id: 'admin.settings.domains.sending.emailChannelSettings.trustLenient',
      defaultMessage: 'Accept',
    },
  },
] as const

function InboundRouteSection({
  forwardingTarget,
  platformAddress,
  inboundTrust,
}: {
  forwardingTarget: string | null
  platformAddress: string | null
  inboundTrust: 'strict' | 'lenient'
}) {
  const intl = useIntl()
  const [value, setValue] = useState('')
  const [editing, setEditing] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  // One inline line for the last failed action, as on the Sending addresses card.
  const [actionError, setActionError] = useState<string | null>(null)
  const create = useCreateInboundRoute()
  const clear = useClearInboundForwarding()
  const trust = useUpdateInboundTrust()
  const showError = (fallback: string) => (error: unknown) =>
    setActionError(sendingErrorText(intl, error, fallback))

  const showEditor = !forwardingTarget || editing

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.domains.sending.emailChannelSettings.supportInbox',
        defaultMessage: 'Support inbox',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.domains.sending.emailChannelSettings.forwardYourSupportAddress',
        defaultMessage: 'Forward your support address here so its email becomes conversations.',
      })}
    >
      {platformAddress && (
        <p className="mb-4 text-[13px] text-muted-foreground">
          <FormattedMessage
            id="admin.settings.domains.sending.emailChannelSettings.emailBecomesConversation"
            defaultMessage="Email to <b>{address}</b> becomes a conversation."
            values={{
              address: platformAddress,
              b: (chunks: ReactNode) => (
                <span className="font-medium text-foreground" dir="ltr">
                  {chunks}
                </span>
              ),
            }}
          />
        </p>
      )}
      {forwardingTarget && !editing ? (
        <div className="flex items-center justify-between gap-3 py-1">
          <div className="min-w-0">
            <p className="font-mono text-sm font-medium truncate">{forwardingTarget}</p>
            {platformAddress && (
              <p className="mt-0.5 text-xs text-muted-foreground">
                <FormattedMessage
                  id="admin.settings.domains.sending.emailChannelSettings.forwardingTo"
                  defaultMessage="Forwarding to {address}"
                  values={{ address: platformAddress }}
                />
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setValue(forwardingTarget)
                setEditing(true)
              }}
            >
              <FormattedMessage
                id="admin.settings.domains.sending.emailChannelSettings.edit"
                defaultMessage="Edit"
              />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={clear.isPending}
              onClick={() => setConfirmClear(true)}
            >
              <FormattedMessage
                id="admin.settings.domains.sending.emailChannelSettings.remove"
                defaultMessage="Remove"
              />
            </Button>
          </div>
        </div>
      ) : showEditor ? (
        <div className="flex items-end gap-2">
          <div className="flex-1 space-y-1.5">
            <Label htmlFor="fwd">
              <FormattedMessage
                id="admin.settings.domains.sending.emailChannelSettings.forwardingAddress"
                defaultMessage="Forwarding address"
              />
            </Label>
            <Input
              id="fwd"
              type="email"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={intl.formatMessage({
                id: 'admin.settings.domains.sending.emailChannelSettings.supportYourcompanyCom',
                defaultMessage: 'support@yourcompany.com',
              })}
            />
          </div>
          <Button
            variant="outline"
            disabled={!value.trim() || create.isPending}
            onClick={() => {
              setActionError(null)
              create.mutate(value.trim(), {
                onSuccess: () => {
                  setValue('')
                  setEditing(false)
                },
                onError: showError(
                  intl.formatMessage({
                    id: 'admin.settings.domains.sending.emailChannelSettings.saveForwardingFailed',
                    defaultMessage: "Couldn't save the forwarding address.",
                  })
                ),
              })
            }}
          >
            <FormattedMessage
              id="admin.settings.domains.sending.emailChannelSettings.save"
              defaultMessage="Save"
            />
          </Button>
          {editing && (
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              <FormattedMessage
                id="admin.settings.domains.sending.emailChannelSettings.cancel"
                defaultMessage="Cancel"
              />
            </Button>
          )}
        </div>
      ) : null}

      <div className="mt-4 flex items-center justify-between border-t border-border/40 pt-4">
        <div className="pe-4">
          <p className="text-sm font-medium">
            <FormattedMessage
              id="admin.settings.domains.sending.emailChannelSettings.unverifiedSenders"
              defaultMessage="Unverified senders"
            />
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            <FormattedMessage
              id="admin.settings.domains.sending.emailChannelSettings.quarantineMovesEmailThat"
              defaultMessage="Quarantine moves email that fails authentication to Spam. Accept lets it in, marked unverified."
            />
          </p>
        </div>
        <div
          role="radiogroup"
          aria-label={intl.formatMessage({
            id: 'admin.settings.domains.sending.emailChannelSettings.unverifiedSenders',
            defaultMessage: 'Unverified senders',
          })}
          className="inline-flex shrink-0 rounded-lg border border-border p-0.5"
        >
          {TRUST_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={inboundTrust === option.value}
              disabled={trust.isPending}
              onClick={() => {
                setActionError(null)
                trust.mutate(option.value, {
                  onError: showError(
                    intl.formatMessage({
                      id: 'admin.settings.domains.sending.emailChannelSettings.trustFailed',
                      defaultMessage: "Couldn't change unverified senders.",
                    })
                  ),
                })
              }}
              className={cn(
                'rounded-md px-2.5 py-1 text-[13px] font-medium transition-colors',
                inboundTrust === option.value
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {intl.formatMessage(option.label)}
            </button>
          ))}
        </div>
      </div>
      {actionError && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {actionError}
        </p>
      )}
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={intl.formatMessage({
          id: 'admin.settings.domains.sending.emailChannelSettings.removeTheForwardingAddress',
          defaultMessage: 'Remove the forwarding address?',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.domains.sending.emailChannelSettings.forwardedEmailStopsBecoming',
          defaultMessage:
            'Forwarded email stops becoming conversations until you set an address again.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.domains.sending.emailChannelSettings.remove',
          defaultMessage: 'Remove',
        })}
        variant="destructive"
        isPending={clear.isPending}
        onConfirm={() => {
          setActionError(null)
          clear.mutate(undefined, {
            onError: showError(
              intl.formatMessage({
                id: 'admin.settings.domains.sending.emailChannelSettings.removeForwardingFailed',
                defaultMessage: "Couldn't remove the forwarding address.",
              })
            ),
          })
          setConfirmClear(false)
        }}
      />
    </SettingsCard>
  )
}

/**
 * A row's icon from sm up. On a phone the tile is left out: every row carries
 * the same one, and its width is what lets an address sit on one line.
 */
function PhoneHiddenIcon({ icon }: { icon: typeof EnvelopeIcon }) {
  return (
    <div className="hidden sm:block">
      <RowIcon icon={icon} />
    </div>
  )
}

/** The meta line of a row whose domain is not live yet, or is live with its ownership record missing. */
function pendingMeta(
  intl: IntlShape,
  domain: SendingDomainDTO,
  phase: DomainPhase,
  first: boolean,
  fallback: string,
  locale: string
): string | null {
  if (phase === 'live') {
    const warning = first ? ownershipWarning(intl, domain, locale) : null
    return warning
      ? `${intl.formatMessage({ id: 'admin.settings.domains.sending.emailChannelSettings.verificationMissing', defaultMessage: 'The verification record is missing.' })} ${warning}`
      : null
  }
  if (!first)
    return intl.formatMessage(
      {
        id: 'admin.settings.domains.sending.emailChannelSettings.waitingFor',
        defaultMessage: 'Waiting for {domain} to be verified',
      },
      { domain: domain.domain }
    )
  const withFallback = (line: string) => `${line} ${fallback}`
  if (signingKeyFailing(domain, phase)) return withFallback(signingKeyProblem(intl, domain.domain))
  if (phase === 'not-found')
    return withFallback(
      intl.formatMessage({
        id: 'admin.settings.domains.sending.emailChannelSettings.notFound72',
        defaultMessage: 'Records not found after 72 hours.',
      })
    )
  if (phase === 'attention') {
    const failing = domain.dnsRecords.find((r) => r.check && r.check.state !== 'found')
    const name = failingRecordName(intl, domain)
    if (failing && name) {
      return withFallback(
        intl.formatMessage(
          {
            id: 'admin.settings.domains.sending.emailChannelSettings.recordFailing',
            defaultMessage:
              '{state, select, missing {The {name} is missing.} proxied {The {name} is proxied.} other {The {name} has the wrong value.}}',
          },
          { state: failing.check?.state ?? 'mismatch', name }
        )
      )
    }
    return withFallback(
      intl.formatMessage(
        {
          id: 'admin.settings.domains.sending.emailChannelSettings.needsAttention',
          defaultMessage: '{domain} needs attention.',
        },
        { domain: domain.domain }
      )
    )
  }
  return null
}

function SendingAddressesSection({
  addresses,
  domains,
  senders,
  workspaceName,
  platformFrom,
  platformName,
  addressMode,
  ownDomains: platformDomains,
  loaded,
  verifyLinkFor,
}: {
  addresses: SendingAddress[]
  domains: SendingDomainDTO[]
  senders: EmailSendersDTO
  workspaceName: string
  platformFrom: string | null
  platformName: string
  /**
   * `unavailable`: no custom addresses here. `any`: one workspace, so email
   * still leaves as the address and nothing falls back. `verified-domains`:
   * shared, and a new domain brings records to add.
   */
  addressMode: AddressMode | undefined
  /** The platform's own domains, which an address needs no setup to send from. */
  ownDomains: readonly string[]
  /** Whether the config has arrived, so an empty list really is empty. */
  loaded: boolean
  /** Where Verify domain goes for an address whose domain is not Verified. */
  verifyLinkFor: (address: string | null | undefined) => VerifyDomainTarget | null
}) {
  const intl = useIntl()
  const locale = usePageLocale()
  const available = addressMode !== 'unavailable'
  const guardPermitsAny = addressMode === 'any'
  const [dialog, setDialog] = useState<SendingAddressDialogTarget | null>(null)
  const queryClient = useQueryClient()
  const router = useRouter()
  // Add address reads the Verified domains when it opens, not with the page.
  const loadVerifiedDomains = useCallback(
    async () => verifiedDomainNames(await queryClient.fetchQuery(addedDomainsQuery())),
    [queryClient]
  )
  // The Add address button on show (the card's, or the empty card's), and
  // whether it opened the dialog: focus goes back to it when the dialog
  // closes. A rename opens from a row's menu, which takes focus back itself.
  const addButton = useRef<HTMLButtonElement>(null)
  const openedByAdd = useRef(false)
  const openAdd = () => {
    openedByAdd.current = true
    setDialog({ kind: 'add' })
  }
  const [domainRemoveTarget, setDomainRemoveTarget] = useState<DomainRemoval | null>(null)
  const [removeTarget, setRemoveTarget] = useState<AddressRemoval | null>(null)
  // Records of live domains the person opened from the row menu, by domain.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  // One inline line for the last failed action, cleared when the next starts:
  // these failures name a fix, and a toast is gone before it is read.
  const [actionError, setActionError] = useState<string | null>(null)
  const restart = useRestartSendingDomainChecks()
  const sendTest = useSendTestEmail()
  const showError = (fallback: string) => (error: unknown) =>
    setActionError(sendingErrorText(intl, error, fallback))
  const now = new Date()
  // What email does meanwhile: one workspace still sends as the address; a
  // shared server falls back to the default.
  const fallbackNote = guardPermitsAny
    ? intl.formatMessage({
        id: 'admin.settings.domains.sending.emailChannelSettings.fallbackSpam',
        defaultMessage:
          'Email is still sent from this address, but it may land in spam until this is fixed.',
      })
    : intl.formatMessage({
        id: 'admin.settings.domains.sending.emailChannelSettings.fallbackDefault',
        defaultMessage: "Email comes from your default address until it's fixed.",
      })

  // Listed oldest first: the panel and the domain's status line sit under the
  // address that has been on the domain longest, so adding another one does
  // not move them.
  const rows = oldestFirst(addresses).map((a) => {
    const domain = domainOf(a, domains)
    return { a, domain, phase: domain ? domainPhase(domain, now) : ('live' as const) }
  })
  const firstOnDomain = new Set<string>()
  const seen = new Set<string>()
  for (const { a, domain } of rows) {
    if (domain && !seen.has(domain.id)) {
      seen.add(domain.id)
      firstOnDomain.add(a.id)
    }
  }
  // Domains no address uses: added before addresses brought their domains,
  // or left behind. Listed so they can be finished or removed.
  const unused = domains
    .filter((d) => !rows.some((r) => r.domain?.id === d.id))
    .map((d) => ({ domain: d, phase: domainPhase(d, now) }))
  const setupPanel = (domain: SendingDomainDTO, phase: DomainPhase) => (
    <DomainSetupPanel
      domain={domain}
      phase={phase}
      checking={restart.isPending}
      onCheckAgain={() => {
        setActionError(null)
        restart.mutate(domain.id, {
          onError: showError(
            intl.formatMessage({
              id: 'admin.settings.domains.sending.emailChannelSettings.checkFailed',
              defaultMessage: "Couldn't check the records.",
            })
          ),
        })
      }}
    />
  )

  // Nothing added and nothing left over: the card says what email comes from
  // today and offers the one next step, in place of an empty list.
  const empty = loaded && rows.length === 0 && unused.length === 0
  const unavailable = intl.formatMessage({
    id: 'admin.settings.domains.sending.emailChannelSettings.unavailable',
    defaultMessage: "Custom sending addresses aren't available on this server.",
  })
  const hideRecords = intl.formatMessage({
    id: 'admin.settings.domains.sending.emailChannelSettings.hideRecords',
    defaultMessage: 'Hide DNS records',
  })
  const showRecords = intl.formatMessage({
    id: 'admin.settings.domains.sending.emailChannelSettings.showRecords',
    defaultMessage: 'DNS records',
  })
  const removeLabel = intl.formatMessage({
    id: 'admin.settings.domains.sending.emailChannelSettings.remove',
    defaultMessage: 'Remove',
  })

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.domains.sending.emailChannelSettings.sendingAddresses',
        defaultMessage: 'Sending addresses',
      })}
      flush
      // The empty state carries its own, as the one thing to do there.
      action={
        empty ? undefined : (
          <Button
            ref={addButton}
            variant="outline"
            size="sm"
            disabled={!available}
            onClick={openAdd}
          >
            <FormattedMessage
              id="admin.settings.domains.sending.emailChannelSettings.addAddress"
              defaultMessage="Add address"
            />
          </Button>
        )
      }
    >
      <SettingsList>
        {rows.map(({ a, domain, phase }) => {
          const first = firstOnDomain.has(a.id)
          // A live domain whose ownership record went missing still needs a record.
          const warned = !!domain && first && ownershipWarning(intl, domain, locale) !== null
          // Always open while the domain needs its records; opened from the menu once live.
          const open = domain ? phase !== 'live' || (expanded[domain.id] ?? warned) : false
          const address = a.address ?? ''
          const title = senderLabel(a, workspaceName)
          // Testable wherever real sends would use the address: a live domain,
          // or any address on a server whose guard permits every From.
          const testable = guardPermitsAny || (!!domain && phase === 'live')
          const verifyDomain = testable ? null : verifyLinkFor(a.address)
          const items = [
            {
              label: intl.formatMessage({
                id: 'admin.settings.domains.sending.emailChannelSettings.editName',
                defaultMessage: 'Edit name',
              }),
              onSelect: () => {
                openedByAdd.current = false
                setDialog({ kind: 'rename', id: a.id, address, senderName: a.senderName ?? null })
              },
            },
            ...(domain && first && phase === 'live'
              ? [
                  {
                    label: open ? hideRecords : showRecords,
                    onSelect: () => setExpanded((e) => ({ ...e, [domain.id]: !open })),
                  },
                ]
              : []),
            {
              label: removeLabel,
              destructive: true,
              onSelect: () =>
                setRemoveTarget({
                  id: a.id,
                  address: a.address ?? '',
                  // Removing the last address on a domain removes the domain too.
                  alsoDomain:
                    domain && rows.filter((r) => r.domain?.id === domain.id).length === 1
                      ? domain.domain
                      : null,
                  note: removalNote(intl, a.id, senders, platformFrom, platformName),
                }),
            },
          ]
          return (
            <div key={a.id}>
              <SettingsListRow
                leading={<PhoneHiddenIcon icon={EnvelopeIcon} />}
                title={title}
                meta={
                  (domain && pendingMeta(intl, domain, phase, first, fallbackNote, locale)) ||
                  undefined
                }
                wrapMeta={phase !== 'live' || warned}
                badges={<PhaseBadge phase={phase} />}
                trailing={
                  testable ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={sendTest.isPending}
                      onClick={() => {
                        setActionError(null)
                        sendTest.mutate(a.id, {
                          onSuccess: (r) =>
                            toast.success(
                              intl.formatMessage(
                                {
                                  id: 'admin.settings.domains.sending.emailChannelSettings.testSent',
                                  defaultMessage: 'Test email sent to {address}',
                                },
                                { address: r.to }
                              )
                            ),
                          onError: showError(
                            intl.formatMessage({
                              id: 'admin.settings.domains.sending.emailChannelSettings.testFailed',
                              defaultMessage: "Couldn't send the test email.",
                            })
                          ),
                        })
                      }}
                    >
                      <FormattedMessage
                        id="admin.settings.domains.sending.emailChannelSettings.sendTest"
                        defaultMessage="Send test"
                      />
                    </Button>
                  ) : verifyDomain ? (
                    <VerifyDomainLink target={verifyDomain} />
                  ) : undefined
                }
                actions={items}
              />
              {domain && first && open && setupPanel(domain, phase)}
            </div>
          )
        })}
        {unused.map(({ domain, phase }) => {
          const open = phase !== 'live' || (expanded[domain.id] ?? false)
          return (
            <div key={domain.id}>
              <SettingsListRow
                leading={<PhoneHiddenIcon icon={GlobeAltIcon} />}
                title={domain.domain}
                meta={intl.formatMessage({
                  id: 'admin.settings.domains.sending.emailChannelSettings.noAddressUses',
                  defaultMessage: 'No address uses this domain',
                })}
                badges={<PhaseBadge phase={phase} />}
                actions={[
                  ...(phase === 'live'
                    ? [
                        {
                          label: open ? hideRecords : showRecords,
                          onSelect: () => setExpanded((e) => ({ ...e, [domain.id]: !open })),
                        },
                      ]
                    : []),
                  {
                    label: removeLabel,
                    destructive: true,
                    onSelect: () => setDomainRemoveTarget({ id: domain.id, domain: domain.domain }),
                  },
                ]}
              />
              {open && setupPanel(domain, phase)}
            </div>
          )
        })}
      </SettingsList>
      {empty ? (
        <EmptyState
          size="compact"
          icon={EnvelopeIcon}
          title={intl.formatMessage({
            id: 'admin.settings.domains.sending.emailChannelSettings.noSendingAddressesYet',
            defaultMessage: 'No sending addresses yet',
          })}
          description={
            !available
              ? unavailable
              : platformFrom
                ? intl.formatMessage(
                    {
                      id: 'admin.settings.domains.sending.emailChannelSettings.emptyFrom',
                      defaultMessage:
                        'Email comes from {address}. Add an address to send from your own domain.',
                    },
                    { address: platformFrom }
                  )
                : intl.formatMessage({
                    id: 'admin.settings.domains.sending.emailChannelSettings.emptyNoFrom',
                    defaultMessage: 'Add an address to send email from your own domain.',
                  })
          }
          action={
            available ? (
              <Button ref={addButton} variant="outline" onClick={openAdd}>
                <FormattedMessage
                  id="admin.settings.domains.sending.emailChannelSettings.addAddress"
                  defaultMessage="Add address"
                />
              </Button>
            ) : undefined
          }
        />
      ) : !available || actionError ? (
        <div className="space-y-2 border-t border-border/50 px-4 py-3 sm:px-6">
          {!available && <p className="text-[13px] text-muted-foreground">{unavailable}</p>}
          {actionError && (
            <p role="alert" className="text-sm text-destructive">
              {actionError}
            </p>
          )}
        </div>
      ) : null}
      <SendingAddressDialog
        target={dialog}
        workspaceName={workspaceName}
        domains={domains}
        addressMode={addressMode}
        ownDomains={platformDomains}
        loadVerifiedDomains={loadVerifiedDomains}
        // Through the router, as leaving the page goes, so a blocker asks first.
        onAddDomain={() => void router.navigate(addDomainLink())}
        onClose={() => setDialog(null)}
        finalFocus={() => (openedByAdd.current ? addButton.current : true)}
      />
      <RemoveAddressDialog
        target={removeTarget}
        onClose={() => setRemoveTarget(null)}
        onStart={() => setActionError(null)}
        onError={showError}
      />
      <RemoveDomainDialog
        target={domainRemoveTarget}
        onClose={() => setDomainRemoveTarget(null)}
        onStart={() => setActionError(null)}
        onError={showError}
      />
    </SettingsCard>
  )
}
