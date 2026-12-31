/**
 * Removing a sending address or a sending domain: what the confirmation says
 * and what it does, in one place for every page that offers it (Settings →
 * Email and a domain's own page).
 */
import { useIntl, type IntlShape } from 'react-intl'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import {
  useDeleteChannelAccount,
  useDeleteSendingDomain,
} from '@/lib/client/mutations/channel-accounts'
import type { EmailSendersDTO, SendingDomainDTO } from '@/lib/server/functions/channel-accounts'
import { SENDER_SURFACES, senderSurfaceName } from './send-from-card'

export type SendingAddress = {
  id: string
  address: string | null
  senderName?: string | null
  config: Record<string, unknown>
  sendingDomainId?: string | null
  sendingDomain: { domain: string; status: string } | null
  createdAt?: string
  /** Whether email can leave from it right now (the send guard's answer). */
  sendable: boolean
}

/**
 * "Feedback board and Changelog", "Support, Feedback board and Changelog" in
 * English, as these pages have always listed them; each other language joins
 * them its own way.
 */
const listOf = (intl: IntlShape, items: string[]): string => {
  if (intl.locale.split('-')[0]!.toLowerCase() !== 'en')
    return intl.formatList(items, { type: 'conjunction' })
  return items.length <= 1
    ? (items[0] ?? '')
    : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/**
 * The domain row an address sends through: the one it is linked to, else the
 * one whose zone it is in (addresses added before linking carry no id).
 */
export function domainOf(
  a: Pick<SendingAddress, 'address' | 'sendingDomainId'>,
  domains: SendingDomainDTO[]
): SendingDomainDTO | null {
  if (a.sendingDomainId) {
    const linked = domains.find((d) => d.id === a.sendingDomainId)
    if (linked) return linked
  }
  const at = a.address?.split('@')[1]?.toLowerCase()
  if (!at) return null
  return domains.find((d) => at === d.domain || at.endsWith(`.${d.domain}`)) ?? null
}

/**
 * What removing an address does to the email that sends from it, in one
 * sentence: the kinds that override to it fall back to the default, and when
 * it is the default, everything it sends falls to the platform address.
 * Support counts as using the address behind its inbox.
 */
export function removalNote(
  intl: IntlShape,
  id: string,
  senders: EmailSendersDTO,
  platformFrom: string | null,
  platformName: string
): string | null {
  if (senders.default?.mode === 'address' && senders.default.id === id) {
    return platformFrom
      ? intl.formatMessage(
          {
            id: 'admin.settings.domains.sending.sendingRemoval.defaultFallsToFrom',
            defaultMessage: "It's your default address, so email will come from {from} instead.",
          },
          { from: platformFrom }
        )
      : intl.formatMessage(
          {
            id: 'admin.settings.domains.sending.sendingRemoval.defaultFallsToPlatform',
            defaultMessage:
              "It's your default address, so email will come from the {name} instead.",
          },
          // English names the platform address mid-sentence in lower case.
          { name: intl.locale.startsWith('en') ? platformName.toLowerCase() : platformName }
        )
  }
  const using = SENDER_SURFACES.filter((s) => {
    const choice = senders[s]
    return (
      (choice?.mode === 'address' && choice.id === id) ||
      (choice?.mode === 'inbox' && choice.fallbackId === id)
    )
  })
  if (using.length === 0) return null
  return intl.formatMessage(
    {
      id: 'admin.settings.domains.sending.sendingRemoval.surfacesFallBack',
      defaultMessage: '{surfaces} email will come from your default address instead.',
    },
    {
      surfaces: listOf(
        intl,
        using.map((s) => senderSurfaceName(intl, s))
      ),
    }
  )
}

export interface AddressRemoval {
  id: string
  address: string
  /** The domain that goes with it, when this is the last address on it. */
  alsoDomain: string | null
  note: string | null
}

export interface DomainRemoval {
  id: string
  domain: string
}

interface RemovalDialogProps<T> {
  /** What is being removed; null keeps the dialog closed. */
  target: T | null
  onClose: () => void
  /** Called as the removal starts, to clear an earlier error. */
  onStart?: () => void
  /** Makes the handler for a failure, given the line to fall back to. */
  onError: (fallback: string) => (error: unknown) => void
  /** Called once everything the dialog removes has been tried. */
  onRemoved?: () => void
}

/** Confirms and removes one sending address, and its domain when it was the last on it. */
export function RemoveAddressDialog({
  target,
  onClose,
  onStart,
  onError,
  onRemoved,
}: RemovalDialogProps<AddressRemoval>) {
  const intl = useIntl()
  const del = useDeleteChannelAccount()
  const removeDomain = useDeleteSendingDomain()
  return (
    <ConfirmDialog
      open={target !== null}
      onOpenChange={(open) => !open && onClose()}
      title={
        target?.address
          ? intl.formatMessage(
              {
                id: 'admin.settings.domains.sending.sendingRemoval.removeTitle',
                defaultMessage: 'Remove {address}?',
              },
              { address: target.address }
            )
          : intl.formatMessage({
              id: 'admin.settings.domains.sending.sendingRemoval.removeTitleNoAddress',
              defaultMessage: 'Remove address?',
            })
      }
      description={[
        target?.note ??
          intl.formatMessage({
            id: 'admin.settings.domains.sending.sendingRemoval.noLongerSent',
            defaultMessage: 'Email can no longer be sent from this address.',
          }),
        target?.alsoDomain
          ? intl.formatMessage(
              {
                id: 'admin.settings.domains.sending.sendingRemoval.alsoDomain',
                defaultMessage: '{domain} stops sending email too.',
              },
              { domain: target.alsoDomain }
            )
          : null,
      ]
        .filter(Boolean)
        .join(' ')}
      confirmLabel={intl.formatMessage({
        id: 'admin.settings.domains.sending.sendingRemoval.removeAddress',
        defaultMessage: 'Remove address',
      })}
      variant="destructive"
      isPending={del.isPending}
      onConfirm={() => {
        if (target) {
          const { id, alsoDomain } = target
          onStart?.()
          del.mutate(id, {
            // Only the domain the dialog named, and only when the server
            // agrees no address uses it any more.
            onSuccess: ({ lastOnDomain }) => {
              if (alsoDomain && lastOnDomain?.domain === alsoDomain) {
                removeDomain.mutate(lastOnDomain.id, {
                  onError: onError(
                    intl.formatMessage({
                      id: 'admin.settings.domains.sending.sendingRemoval.removeDomainFailed',
                      defaultMessage: "Couldn't remove the domain.",
                    })
                  ),
                  onSettled: onRemoved,
                })
              } else {
                onRemoved?.()
              }
            },
            onError: onError(
              intl.formatMessage({
                id: 'admin.settings.domains.sending.sendingRemoval.removeAddressFailed',
                defaultMessage: "Couldn't remove the address.",
              })
            ),
          })
        }
        onClose()
      }}
    />
  )
}

/**
 * Confirms and removes a sending domain no address uses. Worded as what
 * stops, since the domain may have other uses this does not touch.
 */
export function RemoveDomainDialog({
  target,
  onClose,
  onStart,
  onError,
  onRemoved,
}: RemovalDialogProps<DomainRemoval>) {
  const intl = useIntl()
  const removeDomain = useDeleteSendingDomain()
  return (
    <ConfirmDialog
      open={target !== null}
      onOpenChange={(open) => !open && onClose()}
      title={
        target
          ? intl.formatMessage(
              {
                id: 'admin.settings.domains.sending.sendingRemoval.stopTitle',
                defaultMessage: 'Stop sending email from {domain}?',
              },
              { domain: target.domain }
            )
          : intl.formatMessage({
              id: 'admin.settings.domains.sending.sendingRemoval.stopTitleNoDomain',
              defaultMessage: 'Stop sending email?',
            })
      }
      description={intl.formatMessage({
        id: 'admin.settings.domains.sending.sendingRemoval.itsEmailDnsRecords',
        defaultMessage: 'Its email DNS records can be deleted afterwards.',
      })}
      confirmLabel={intl.formatMessage({
        id: 'admin.settings.domains.sending.sendingRemoval.stopSendingEmail',
        defaultMessage: 'Stop sending email',
      })}
      variant="destructive"
      isPending={removeDomain.isPending}
      onConfirm={() => {
        if (target) {
          onStart?.()
          removeDomain.mutate(target.id, {
            onError: onError(
              intl.formatMessage({
                id: 'admin.settings.domains.sending.sendingRemoval.removeDomainFailed',
                defaultMessage: "Couldn't remove the domain.",
              })
            ),
            onSuccess: onRemoved,
          })
        }
        onClose()
      }}
    />
  )
}
