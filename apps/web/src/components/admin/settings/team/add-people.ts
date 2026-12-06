/**
 * Pure rules behind the Add people dialog: reading emails out of typed or
 * pasted text, the role and seat arithmetic, and the copy that says what
 * happens to each person. Kept apart from the component so each rule is
 * tested on its own.
 */

import type { ReactNode } from 'react'
import type { IntlShape } from 'react-intl'
import { TEAM_INVITATION_VALID_DAYS } from '@/lib/shared/team-people'
import { ENGLISH_INTL } from '@/components/ui/use-optional-intl'

/** Someone already found by search: joins the team as soon as the dialog submits. */
export interface PersonChip {
  kind: 'person'
  principalId: string
  name: string
  avatarUrl: string | null
  detail: string
}

/** An address with no account behind it (yet): gets an email invitation. */
export interface EmailChip {
  kind: 'email'
  address: string
}

export type AddChip = PersonChip | EmailChip

export function chipKey(chip: AddChip): string {
  return chip.kind === 'person' ? `p:${chip.principalId}` : `e:${chip.address}`
}

const EMAIL_CHARS = `[^\\s@,;<>()"'\\[\\]]`
const FULL_EMAIL = new RegExp(`^${EMAIL_CHARS}+@${EMAIL_CHARS}+\\.${EMAIL_CHARS}{2,}$`)
const ANY_EMAIL = new RegExp(`${EMAIL_CHARS}+@${EMAIL_CHARS}+\\.${EMAIL_CHARS}{2,}`, 'g')

/** A complete address, as typed (surrounding spaces allowed). */
export function isFullEmail(text: string): boolean {
  return FULL_EMAIL.test(text.trim())
}

/**
 * Every address in pasted text, lowercased and without repeats, in the order
 * they appear. Handles lists split by commas, semicolons, spaces or new lines
 * and "Name <address>" entries copied from a mail client.
 */
export function extractEmails(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const match of text.match(ANY_EMAIL) ?? []) {
    const address = match.toLowerCase().replace(/\.+$/, '')
    if (!isFullEmail(address) || seen.has(address)) continue
    seen.add(address)
    out.push(address)
  }
  return out
}

/** The role picked in the dialog, as the server takes it plus its display name. */
export interface RoleChoice {
  role: 'admin' | 'member'
  roleId?: string
  label: string
}

/** "a Member", "an Admin", "an Editor": the label with its article. */
/** "an Admin", "a Member": English only; other languages name the role as is. */
export function withArticle(label: string): string {
  return `${/^[aeiou]/i.test(label) ? 'an' : 'a'} ${label}`
}

export interface SeatCheck {
  /** Seats in use once everyone in the dialog is added. */
  needed: number
  limit: number | null
  /** More seats needed than the plan has. */
  over: boolean
  /** How many people to take out to fit the plan. */
  excess: number
}

export function checkSeats(
  usage: { used: number; limit: number | null } | null | undefined,
  adding: number
): SeatCheck | null {
  if (!usage) return null
  const needed = usage.used + adding
  const limit = usage.limit
  const excess = limit == null ? 0 : Math.max(0, needed - limit)
  return { needed, limit, over: adding > 0 && excess > 0, excess }
}

export function peopleCount(n: number, intl: IntlShape = ENGLISH_INTL): string {
  return intl.formatMessage(
    {
      id: 'admin.settings.workspace.addPeople.peopleCount',
      defaultMessage: '{count, plural, one {# person} other {# people}}',
    },
    { count: n }
  )
}

/** A role named in a sentence: "an Admin" in English, the name as is in other languages. */
function roleInSentence(intl: IntlShape, label: string): string {
  return isEnglishIntl(intl) ? withArticle(label) : label
}

/** Several holders of a role: "Admins" in English, the name as is in other languages. */
function rolePlural(intl: IntlShape, label: string): string {
  return isEnglishIntl(intl) ? `${label}s` : label
}

function isEnglishIntl(intl: IntlShape): boolean {
  return intl.locale.split('-')[0]!.toLowerCase() === 'en'
}

/** The values the seat sentences fill in, with the billing link as `link`. */
type SeatValues = { link: (chunks: ReactNode[]) => ReactNode }

/** "Adding 3 people needs 12 seats and the plan has 10. Remove 2, or add seats in Plan & billing." */
export function seatOverMessage(
  intl: IntlShape,
  adding: number,
  check: SeatCheck,
  values: SeatValues
) {
  return intl.formatMessage(
    {
      id: 'admin.settings.workspace.addPeople.seatOver',
      defaultMessage:
        'Adding {people} needs {needed} seats and the plan has {limit}. Remove {excess}, or <link>add seats in Plan & billing</link>.',
    },
    {
      people: peopleCount(adding, intl),
      needed: check.needed,
      limit: check.limit ?? 0,
      excess: check.excess,
      ...values,
    }
  )
}

/** "Adding 3 people needs 3 seats, and 1 is free. Remove 2, or add seats in Plan & billing." */
export function seatRefusalMessage(
  intl: IntlShape,
  needed: number,
  free: number,
  values: SeatValues
) {
  return intl.formatMessage(
    {
      id: 'admin.settings.workspace.addPeople.seatRefusal',
      defaultMessage:
        'Adding {people} needs {needed, plural, one {# seat} other {# seats}}, and {free, plural, one {# is} other {# are}} free. Remove {remove}, or <link>add seats in Plan & billing</link>.',
    },
    {
      people: peopleCount(needed, intl),
      needed,
      free,
      remove: Math.max(1, needed - free),
      ...values,
    }
  )
}

/** "Maya", "Maya and Omar", "Maya, Omar and Tess". */
export function joinNames(names: string[], intl: IntlShape = ENGLISH_INTL): string {
  if (names.length <= 1) return names[0] ?? ''
  // English keeps its own join ("Maya, Omar and Tess"); other languages use theirs.
  if (isEnglishIntl(intl)) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
  return intl.formatList(names, { type: 'conjunction' })
}

/** What happens when the dialog submits: one sentence for who joins, one for who is invited. */
export function summarySentences(
  chips: AddChip[],
  role: RoleChoice,
  intl: IntlShape = ENGLISH_INTL
): string[] {
  const people = chips.flatMap((c) => (c.kind === 'person' ? [c.name] : []))
  const invites = chips.flatMap((c) => (c.kind === 'email' ? [c.address] : []))
  const out: string[] = []
  if (people.length === 1) {
    out.push(
      intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeople.joinsNow',
          defaultMessage: '{name} joins now as {role} and keeps signing in the way they do today.',
        },
        { name: people[0], role: roleInSentence(intl, role.label) }
      )
    )
  } else if (people.length > 1) {
    out.push(
      intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeople.joinNow',
          defaultMessage: '{names} join now as {roles} and keep signing in the way they do today.',
        },
        { names: joinNames(people, intl), roles: rolePlural(intl, role.label) }
      )
    )
  }
  if (invites.length > 0) {
    out.push(
      intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeople.getsInvitation',
          defaultMessage:
            '{count, plural, one {{names} gets an email invitation that works for {days} days.} other {{names} get an email invitation that works for {days} days.}}',
        },
        { count: invites.length, names: joinNames(invites, intl), days: TEAM_INVITATION_VALID_DAYS }
      )
    )
  }
  return out
}

/** "Add 2 people" when anyone joins now, "Invite 2 people" when everyone is new. */
export function primaryLabel(chips: AddChip[], intl: IntlShape = ENGLISH_INTL): string {
  if (chips.length === 0) {
    return intl.formatMessage({
      id: 'admin.settings.workspace.addPeople.addPeople',
      defaultMessage: 'Add people',
    })
  }
  return chips.every((c) => c.kind === 'email')
    ? intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeople.invitePeople',
          defaultMessage: '{count, plural, one {Invite # person} other {Invite # people}}',
        },
        { count: chips.length }
      )
    : intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeople.addCount',
          defaultMessage: '{count, plural, one {Add # person} other {Add # people}}',
        },
        { count: chips.length }
      )
}

/** The toast after a successful add: "Maya Chen is now a Member. Their ideas, votes and comments stay with them." */
export function successMessage(
  added: Array<{ name: string }>,
  invited: Array<{ email: string }>,
  role: RoleChoice,
  intl: IntlShape = ENGLISH_INTL
): string {
  const parts: string[] = []
  if (added.length === 1) {
    parts.push(
      intl.formatMessage(
        { id: 'admin.settings.workspace.addPeople.isNow', defaultMessage: '{name} is now {role}.' },
        { name: added[0].name, role: roleInSentence(intl, role.label) }
      )
    )
  } else if (added.length > 1) {
    parts.push(
      intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeople.areNow',
          defaultMessage: '{names} are now {roles}.',
        },
        {
          names: joinNames(
            added.map((a) => a.name),
            intl
          ),
          roles: rolePlural(intl, role.label),
        }
      )
    )
  }
  if (added.length > 0) {
    parts.push(
      intl.formatMessage({
        id: 'admin.settings.workspace.addPeople.contributionsStay',
        defaultMessage: 'Their posts, votes and comments stay with them.',
      })
    )
  }
  if (invited.length === 1) {
    parts.push(
      intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeople.invitationSent',
          defaultMessage: 'Invitation sent to {email}.',
        },
        { email: invited[0].email }
      )
    )
  } else if (invited.length > 1) {
    parts.push(
      intl.formatMessage(
        {
          id: 'admin.settings.workspace.addPeople.invitationsSent',
          defaultMessage: 'Invitations sent to {people}.',
        },
        { people: peopleCount(invited.length, intl) }
      )
    )
  }
  return parts.join(' ')
}
