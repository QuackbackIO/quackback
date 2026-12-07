/**
 * The Send from card's words: what each kind of email is called, and the one
 * line under a row that says where its email actually comes from. Kept apart
 * from the card so the card stays about choosing.
 */
import type { IntlShape } from 'react-intl'

/** A kind of email with its own sender, other than the workspace default. */
export type SenderSurfaceKey = 'support' | 'feedback' | 'changelog' | 'status'

/** What each kind of email with its own sender is called. */
export function senderSurfaceName(intl: IntlShape, surface: SenderSurfaceKey): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.domains.sending.sendFromWords.surface',
      defaultMessage:
        '{surface, select, support {Support} feedback {Feedback board} changelog {Changelog} other {Status page}}',
    },
    { surface }
  )
}

/**
 * A chosen address that cannot send yet (new) or any more (lapsed), and what
 * email leaves from meanwhile: "help@acme.com isn't verified yet, so email
 * comes from {fallback} for now."
 */
export function notLiveWords(
  intl: IntlShape,
  { address, lapsed, fallback }: { address: string; lapsed: boolean; fallback: string }
): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.domains.sending.sendFromWords.notLive',
      defaultMessage:
        "{lapsed, select, yes {{address} is no longer verified, so email comes from {fallback} until it's fixed.} other {{address} isn't verified yet, so email comes from {fallback} for now.}}",
    },
    { address, lapsed: lapsed ? 'yes' : 'no', fallback }
  )
}

/** Where support email that is not a reply to the inbox leaves from. */
export function behindInboxWords(
  intl: IntlShape,
  {
    address,
    live,
    lapsed,
    fallback,
  }: {
    address: string
    live: boolean
    lapsed: boolean
    fallback: string | null
  }
): string | undefined {
  if (live)
    return intl.formatMessage(
      {
        id: 'admin.settings.domains.sending.sendFromWords.behindInbox',
        defaultMessage: 'Conversations not started by email use {address}.',
      },
      { address }
    )
  if (!fallback) return undefined
  return intl.formatMessage(
    {
      id: 'admin.settings.domains.sending.sendFromWords.behindInboxNotLive',
      defaultMessage:
        "{lapsed, select, yes {{address} is no longer verified, so conversations not started by email use {fallback} until it's fixed.} other {{address} isn't verified yet, so conversations not started by email use {fallback} for now.}}",
    },
    { address, lapsed: lapsed ? 'yes' : 'no', fallback }
  )
}

/** A reply that cannot leave from the inbox address, because its domain is not verified. */
export function unverifiedInboxWords(intl: IntlShape, domain: string, fallback: string): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.domains.sending.sendFromWords.unverifiedInbox',
      defaultMessage: "{domain} isn't verified, so replies come from {fallback}.",
    },
    { domain, fallback }
  )
}

/** Where the default sends from with nothing chosen, or that nothing can send. */
export function defaultWords(intl: IntlShape, platformFrom: string | null): string {
  return platformFrom
    ? intl.formatMessage(
        {
          id: 'admin.settings.domains.sending.sendFromWords.defaultFrom',
          defaultMessage: 'Email comes from {address}.',
        },
        { address: platformFrom }
      )
    : intl.formatMessage({
        id: 'admin.settings.domains.sending.sendFromWords.noDefault',
        defaultMessage: "No default address is set, so email can't be sent until you choose one.",
      })
}

/** A row that follows the default, on a page that shows that row alone. */
export function followsDefaultWords(
  intl: IntlShape,
  surface: SenderSurfaceKey,
  address: string
): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.domains.sending.sendFromWords.followsDefault',
      defaultMessage:
        '{surface, select, support {Replies come from {address}.} other {Email comes from {address}.}}',
    },
    { surface, address }
  )
}
