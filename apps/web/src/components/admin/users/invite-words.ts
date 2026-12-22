/**
 * The words of portal invitations. The invitations hook keeps what went wrong
 * as a value (it also runs on the portal settings page, outside the people
 * area's strings); the dialog and the lists word it in the teammate's language.
 */
import type { IntlShape } from 'react-intl'
import { errorText } from '@/lib/client/error-text'

export type InviteFormError =
  | { kind: 'empty' }
  | { kind: 'tooMany' }
  | { kind: 'invalid'; emails: string[] }
  | { kind: 'failed'; error: unknown }

export type InviteActionError = { kind: 'resend' | 'revoke'; error: unknown }

/** One address the server could not invite, with its refusal code when it gave one. */
export interface InviteFailure {
  email: string
  error: string
  code?: string
}

export function inviteFormErrorText(intl: IntlShape, error: InviteFormError): string {
  switch (error.kind) {
    case 'empty':
      return intl.formatMessage({
        id: 'admin.people.invites.error.empty',
        defaultMessage: 'Enter at least one email address.',
      })
    case 'tooMany':
      return intl.formatMessage({
        id: 'admin.people.invites.error.tooMany',
        defaultMessage: 'You can send at most 50 invites at a time. Trim the list and try again.',
      })
    case 'invalid':
      return intl.formatMessage(
        {
          id: 'admin.people.invites.error.invalid',
          defaultMessage: '{count, plural, one {Invalid email} other {Invalid emails}}: {emails}',
        },
        {
          count: error.emails.length,
          emails: intl.formatList(error.emails, { type: 'unit', style: 'short' }),
        }
      )
    case 'failed':
      return errorText(
        error.error,
        intl.formatMessage({
          id: 'admin.people.invites.error.sendFailed',
          defaultMessage: 'Failed to send invites.',
        })
      )
  }
}

export function inviteActionErrorText(intl: IntlShape, error: InviteActionError): string {
  return errorText(
    error.error,
    error.kind === 'resend'
      ? intl.formatMessage({
          id: 'admin.people.invites.error.resendFailed',
          defaultMessage: 'Failed to resend invite.',
        })
      : intl.formatMessage({
          id: 'admin.people.invites.error.revokeFailed',
          defaultMessage: 'Failed to revoke invite.',
        })
  )
}

/**
 * Why one address was not invited. The two refusals an invitation itself
 * raises are worded here; anything else shows as the server wrote it.
 */
export function inviteFailureText(intl: IntlShape, failure: InviteFailure): string {
  if (failure.code === 'ALREADY_MEMBER') {
    return intl.formatMessage({
      id: 'admin.people.invites.failure.alreadyMember',
      defaultMessage: 'This person is already a team member and has access to the portal.',
    })
  }
  if (failure.code === 'INVITE_PENDING') {
    return intl.formatMessage({
      id: 'admin.people.invites.failure.pending',
      defaultMessage: 'A pending portal invitation has already been sent to this email address.',
    })
  }
  return failure.error
}

/** One address of a send, as the server answers it. */
export type InviteSendResult =
  | { email: string; ok: true; inviteId: string; emailSent: boolean; held?: true }
  | ({ ok: false } & InviteFailure)

/**
 * What became of a send: how many invitations went out, how many are held
 * (over the daily invitation limit, sent automatically when it allows) and
 * which addresses were refused.
 */
export function inviteSendOutcome(results: InviteSendResult[]): {
  sent: number
  held: number
  failed: Array<InviteFailure & { ok: false }>
} {
  const held = results.filter((r) => r.ok && r.held === true).length
  const failed = results.filter((r): r is InviteFailure & { ok: false } => !r.ok)
  return { sent: results.length - held - failed.length, held, failed }
}

export function inviteHeldText(intl: IntlShape, held: number): string {
  return intl.formatMessage(
    {
      id: 'admin.people.invites.held',
      defaultMessage:
        "{count, plural, one {# invite held until today's limit allows.} other {# invites held until today's limit allows.}}",
    },
    { count: held }
  )
}

export function inviteSentText(intl: IntlShape, sent: number): string {
  return intl.formatMessage(
    {
      id: 'admin.people.invites.sent',
      defaultMessage: '{count, plural, one {Sent # invite.} other {Sent # invites.}}',
    },
    { count: sent }
  )
}
