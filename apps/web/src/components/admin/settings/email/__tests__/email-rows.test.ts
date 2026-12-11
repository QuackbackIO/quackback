import { describe, expect, it } from 'vitest'
import type { MessageDescriptor } from 'react-intl'
import { EMAIL_PURPOSES, type EmailPurposeId } from '@quackback/email/purposes'
import { DEFAULT_FEATURE_FLAGS } from '@/lib/shared/types/settings'
import { englishIntl } from '@/test/english-intl'
import { senderSurfacesFor } from '../sender-tab'
import {
  EMAIL_ROWS,
  SECURITY_ROWS,
  alwaysSentRows,
  buildEmailGroups,
  rowAudience,
  rowMode,
  rowNeedsConfirm,
  turnOffCopy,
  type EmailGroupView,
  type EmailRowDef,
  type SwitchState,
} from '../email-rows'

const intl = englishIntl
const say = (descriptor: MessageDescriptor) => intl.formatMessage(descriptor)
const groupNames = (groups: readonly EmailGroupView[]) => groups.map((g) => say(g.name))
const build = buildEmailGroups
const turnOff = (r: EmailRowDef, stopping?: readonly EmailPurposeId[]) =>
  turnOffCopy(intl, r, stopping)
const ALL_ON = {
  feedback: true,
  supportInbox: true,
  supportTickets: true,
  changelog: true,
  statusPage: true,
}

function switches(over: Partial<Record<EmailPurposeId, Partial<SwitchState>>> = {}) {
  return EMAIL_PURPOSES.map((p) => ({
    id: p.id,
    on: true,
    canChange: p.mode === 'switch',
    ...over[p.id],
  }))
}

const row = (key: string) => EMAIL_ROWS.find((r) => r.key === key)!

describe('Emails tab rows', () => {
  it('lists every switchable, always-sent and workflow email in exactly one row', () => {
    const listed = EMAIL_ROWS.flatMap((r) => r.purposes)
    expect(new Set(listed).size).toBe(listed.length)
    const expected = EMAIL_PURPOSES.filter(
      (p) => p.module !== 'security' && p.module !== 'notices'
    ).map((p) => p.id)
    expect([...listed].sort()).toEqual([...expected].sort())
    for (const r of EMAIL_ROWS) {
      const modes = new Set(r.purposes.map((id) => EMAIL_PURPOSES.find((p) => p.id === id)!.mode))
      expect(modes.size, r.key).toBe(1)
    }
  })

  it('lists every sign-in and security email, all always sent', () => {
    expect(SECURITY_ROWS.map((r) => r.key)).toEqual(
      EMAIL_PURPOSES.filter((p) => p.module === 'security').map((p) => p.id)
    )
    for (const r of SECURITY_ROWS) {
      expect(rowMode(r), r.key).toBe('always')
      expect(say(rowAudience(r))).toBe('Account holders')
    }
  })

  it('lists what nobody can turn off apart from the groups, for the modules that are on', () => {
    const names = (flags: typeof ALL_ON) => alwaysSentRows(flags).map((r) => say(r.name))
    expect(names(ALL_ON)).toEqual([
      'Reply from your team',
      'Subscription confirmation',
      ...SECURITY_ROWS.map((r) => say(r.name)),
    ])
    expect(
      names({ ...ALL_ON, supportInbox: false, supportTickets: false, statusPage: false })
    ).toEqual(SECURITY_ROWS.map((r) => say(r.name)))
    const grouped = build({ switches: switches(), flags: ALL_ON }).flatMap((g) => [
      ...g.rows,
      ...g.ticketRows,
    ])
    expect(grouped.map(rowMode)).not.toContain('always')
    // Between them, every email once.
    expect([...grouped, ...alwaysSentRows(ALL_ON)].map((r) => r.key).sort()).toEqual(
      [...EMAIL_ROWS, ...SECURITY_ROWS].map((r) => r.key).sort()
    )
  })

  it('puts switch rows first in each group', () => {
    for (const group of ['feedback', 'support', 'changelog', 'status'] as const) {
      for (const tickets of [false, true]) {
        const modes = EMAIL_ROWS.filter((r) => r.group === group && !!r.tickets === tickets).map(
          rowMode
        )
        const firstOther = modes.findIndex((m) => m !== 'switch')
        if (firstOther >= 0) expect(modes.slice(firstOther)).not.toContain('switch')
      }
    }
  })

  it('names who gets each row in plain words', () => {
    const sentTo = (key: string) => say(rowAudience(row(key)))
    expect(sentTo('status-update')).toBe('Customers and team')
    expect(sentTo('new-message')).toBe('Your team')
    expect(sentTo('closing-message')).toBe('Customers')
    expect(sentTo('ticket-resolved')).toBe('Customers and team')
    expect(sentTo('changelog-entry')).toBe('Subscribers')
  })

  it('groups in settings-menu order with Tickets under Support', () => {
    const groups = build({ switches: switches(), flags: ALL_ON })
    expect(groupNames(groups)).toEqual(['Feedback & Roadmaps', 'Support', 'Changelog', 'Status'])
    const support = groups.find((g) => g.key === 'support')!
    expect(support.ticketRows.map((r) => say(r.name))).toEqual([
      'Ticket received',
      'Ticket resolved',
      'Ticket reply',
      'Assigned ticket',
      'Ticket due soon',
      'Ticket overdue',
      'Ticket shared',
    ])
    expect(support.rows.map((r) => say(r.name))).toContain('Reply while offline')
  })

  it('hides the groups of modules that are off, Feedback included', () => {
    const groups = build({
      switches: switches(),
      flags: {
        feedback: true,
        supportInbox: false,
        supportTickets: false,
        changelog: false,
        statusPage: false,
      },
    })
    expect(groups.map((g) => g.key)).toEqual(['feedback'])
    const none = build({
      switches: switches(),
      flags: {
        ...ALL_ON,
        feedback: false,
        supportInbox: false,
        supportTickets: false,
        changelog: false,
        statusPage: false,
      },
    })
    expect(none).toEqual([])
  })

  it('shows the Tickets sub-group only with tickets on, and Support with tickets alone', () => {
    const inboxOnly = build({
      switches: switches(),
      flags: { ...ALL_ON, supportTickets: false },
    }).find((g) => g.key === 'support')!
    expect(inboxOnly.ticketRows).toEqual([])
    const ticketsOnly = build({
      switches: switches(),
      flags: { ...ALL_ON, supportInbox: false },
    }).find((g) => g.key === 'support')!
    expect(ticketsOnly.ticketRows).toHaveLength(7)
  })

  it('gives a switch the viewer cannot change its reason', () => {
    const feedback = build({
      switches: switches({ 'feedback.moderation_decision': { canChange: false } }),
      flags: ALL_ON,
    })[0]
    const moderation = feedback.rows.find((r) => r.key === 'moderation-decision')!
    expect(moderation.canChange).toBe(false)
    expect(say(moderation.lockedReason!)).toBe('Needs Moderation access')
    expect(feedback.rows.find((r) => r.key === 'new-comment')).toMatchObject({
      canChange: true,
      lockedReason: null,
    })
  })

  it('shows a half-off combined row as off, saying who still gets it', () => {
    const support = build({
      switches: switches({ 'tickets.resolved': { on: false } }),
      flags: ALL_ON,
    }).find((g) => g.key === 'support')!
    expect(support.ticketRows.find((r) => r.key === 'ticket-resolved')).toMatchObject({
      on: false,
      onlyTo: 'team',
      onPurposes: ['tickets.resolved_watching'],
    })
    const bothOff = build({
      switches: switches({
        'tickets.resolved': { on: false },
        'tickets.resolved_watching': { on: false },
      }),
      flags: ALL_ON,
    }).find((g) => g.key === 'support')!
    expect(bothOff.ticketRows.find((r) => r.key === 'ticket-resolved')).toMatchObject({
      on: false,
      onlyTo: null,
    })
  })

  it('asks before turning off anything that reaches people outside the team', () => {
    expect(rowNeedsConfirm(row('new-message'))).toBe(false)
    expect(rowNeedsConfirm(row('sla-breach'))).toBe(false)
    expect(rowNeedsConfirm(row('closing-message'))).toBe(true)
    expect(rowNeedsConfirm(row('new-comment'))).toBe(true)
    expect(rowNeedsConfirm(row('ticket-resolved'))).toBe(true)
    expect(rowNeedsConfirm(row('changelog-entry'))).toBe(true)
  })

  it('asks and words the confirm from only the copies still going', () => {
    const resolved = row('ticket-resolved')
    expect(rowNeedsConfirm(resolved, ['tickets.resolved_watching'])).toBe(false)
    expect(rowNeedsConfirm(resolved, ['tickets.resolved'])).toBe(true)
    expect(turnOff(resolved, ['tickets.resolved']).body).toMatch(
      /^Customers stop getting this email\./
    )
  })

  it('shows a module group exactly when the Sender tab gives it a row', () => {
    const cases = [
      ALL_ON,
      { ...ALL_ON, feedback: false },
      { ...ALL_ON, supportInbox: false },
      { ...ALL_ON, supportTickets: false, supportInbox: false },
      null,
    ]
    for (const flags of cases) {
      const groups = build({ switches: switches(), flags }).map((g) => g.key)
      expect(groups.sort(), JSON.stringify(flags)).toEqual([...senderSurfacesFor(flags)].sort())
    }
    // With no stored flags, tickets follow the defaults like every other module.
    const noFlags = build({ switches: switches(), flags: null })
    expect(noFlags.some((g) => g.ticketRows.length > 0)).toBe(DEFAULT_FEATURE_FLAGS.supportTickets)
  })

  it('words the confirm for who stops getting it', () => {
    expect(turnOff(row('closing-message'))).toEqual({
      title: 'Turn off Closing message?',
      body: 'Customers stop getting this email, and the rating links it carries stop too. New emails stop now; any already on their way may still arrive.',
      note: 'You can turn it back on any time.',
    })
    expect(turnOff(row('ticket-resolved')).body).toMatch(
      /^Customers and your team both stop getting this email\. New emails stop now/
    )
    expect(turnOff(row('changelog-entry')).body).toMatch(/^Subscribers stop getting/)
  })
})
