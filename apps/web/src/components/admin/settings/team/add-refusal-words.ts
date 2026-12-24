/**
 * The Add people dialog's words for a refusal the server returns as a value.
 * The code and reason pick the sentence; the person it is about is named from
 * the dialog's own chips (a person by name, an address as typed), so the
 * server's English never reaches the page.
 */

import type { IntlShape } from 'react-intl'
import { MAX_TEAM_ADDITIONS, type AddRefusalReason } from '@/lib/shared/team-people'
import type { AddChip } from './add-people'

/** The parts of a refusal the words read. */
export interface AddRefusalShown {
  code: string | null
  reason?: AddRefusalReason
  email?: string
  principalId?: string
  /** Invitations the daily limit still has room for. */
  remaining?: number
}

/** Who a refusal is about: the chip's name, the address, or a plain "this person". */
function refusedWho(intl: IntlShape, refusal: AddRefusalShown, chips: readonly AddChip[]): string {
  if (refusal.principalId) {
    const chip = chips.find(
      (c) => c.kind === 'person' && c.principalId === refusal.principalId && c.name
    )
    if (chip?.kind === 'person') return chip.name
  }
  if (refusal.email) return refusal.email
  return intl.formatMessage({
    id: 'admin.settings.workspace.addPeopleDialog.refusal.thisPerson',
    defaultMessage: 'This person',
  })
}

/**
 * The sentence for a refusal other than the seat and role ones (the dialog
 * shows those beside their own fields). Anything without a known reason reads
 * as the general failure.
 */
export function addRefusalText(
  intl: IntlShape,
  refusal: AddRefusalShown,
  chips: readonly AddChip[]
): string {
  if (refusal.code === 'TEAM_INVITE_LIMIT') {
    return refusal.remaining
      ? intl.formatMessage(
          {
            id: 'admin.settings.workspace.addPeopleDialog.refusal.invitesLeft',
            defaultMessage:
              'Invitations left today: {count, number}. Add fewer people or try again later.',
          },
          { count: refusal.remaining }
        )
      : intl.formatMessage({
          id: 'admin.shell.errorNotice.code.portalInviteLimit',
          defaultMessage: "Today's invitation limit is reached. Try again later.",
        })
  }
  const who = refusedWho(intl, refusal, chips)
  switch (refusal.reason) {
    case 'self':
      return intl.formatMessage({
        id: 'admin.settings.workspace.addPeopleDialog.refusal.self',
        defaultMessage: 'You are already on the team.',
      })
    case 'member':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeopleDialog.refusal.member',
          defaultMessage: '{who} is already on the team.',
        },
        { who }
      )
    case 'invite_pending':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeopleDialog.refusal.invitePending',
          defaultMessage: '{who} already has a pending invitation.',
        },
        { who }
      )
    case 'missing':
      return intl.formatMessage({
        id: 'admin.settings.workspace.addPeopleDialog.refusal.missing',
        defaultMessage: 'One of the selected people no longer exists.',
      })
    case 'not_a_person':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeopleDialog.refusal.notAPerson',
          defaultMessage: "{who} can't be added to the team.",
        },
        { who }
      )
    case 'not_signed_in':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeopleDialog.refusal.notSignedIn',
          defaultMessage: "{who} hasn't signed in yet. Invite them by email instead.",
        },
        { who }
      )
    case 'unverified':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeopleDialog.refusal.unverified',
          defaultMessage: '{who} needs a verified email address to join the team.',
        },
        { who }
      )
    case 'not_invitable':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeopleDialog.refusal.notInvitable',
          defaultMessage: '{who} cannot receive an invitation.',
        },
        { who }
      )
    case 'duplicate':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeopleDialog.refusal.duplicate',
          defaultMessage: '{who} is listed more than once.',
        },
        { who }
      )
    case 'empty':
      return intl.formatMessage({
        id: 'admin.settings.workspace.addPeopleDialog.refusal.empty',
        defaultMessage: 'Choose at least one person to add.',
      })
    case 'too_many':
      return intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeopleDialog.refusal.tooMany',
          defaultMessage: 'Add at most {max, number} people at a time.',
        },
        { max: MAX_TEAM_ADDITIONS }
      )
    default:
      return intl.formatMessage({
        id: 'admin.settings.workspace.addPeopleDialog.addFailed',
        defaultMessage: "Couldn't add people. Try again.",
      })
  }
}
