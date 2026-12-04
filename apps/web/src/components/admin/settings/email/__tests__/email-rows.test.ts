import { describe, expect, it } from 'vitest'
import { EMAIL_PURPOSES, type EmailPurposeId } from '@quackback/email/purposes'
import { DEFAULT_FEATURE_FLAGS } from '@/lib/shared/types/settings'
import { senderSurfacesFor } from '../sender-tab'
import {
  EMAIL_ROWS,
  SECURITY_EMAILS,
  buildEmailGroups,
  rowMode,
  rowNeedsConfirm,
  rowSentTo,
  securityMatches,
  turnOffCopy,
  type SwitchState,
} from '../email-rows'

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
    expect(SECURITY_EMAILS.map((e) => e.id)).toEqual(
      EMAIL_PURPOSES.filter((p) => p.module === 'security').map((p) => p.id)
    )
    expect(SECURITY_EMAILS).toHaveLength(8)
    for (const e of SECURITY_EMAILS) expect(e.name).not.toContain('.')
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
    expect(rowSentTo(row('status-update'))).toBe('Customers and team')
    expect(rowSentTo(row('new-message'))).toBe('Your team')
    expect(rowSentTo(row('closing-message'))).toBe('Customers')
    expect(rowSentTo(row('ticket-resolved'))).toBe('Customers and team')
    expect(rowSentTo(row('changelog-entry'))).toBe('Subscribers')
  })

  it('groups in settings-menu order with Tickets under Support', () => {
    const groups = buildEmailGroups({ switches: switches(), flags: ALL_ON })
    expect(groups.map((g) => g.name)).toEqual([
      'Feedback & Roadmaps',
      'Support',
      'Changelog',
      'Status',
    ])
    const support = groups.find((g) => g.key === 'support')!
    expect(support.ticketRows.map((r) => r.name)).toEqual([
      'Ticket received',
      'Ticket resolved',
      'Ticket reply',
      'Assigned ticket',
      'Ticket due soon',
      'Ticket overdue',
      'Ticket shared',
    ])
    expect(support.rows.map((r) => r.name)).toContain('Reply while offline')
  })

  it('hides the groups of modules that are off, Feedback included', () => {
    const groups = buildEmailGroups({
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
    const none = buildEmailGroups({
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
    const inboxOnly = buildEmailGroups({
      switches: switches(),
      flags: { ...ALL_ON, supportTickets: false },
    }).find((g) => g.key === 'support')!
    expect(inboxOnly.ticketRows).toEqual([])
    const ticketsOnly = buildEmailGroups({
      switches: switches(),
      flags: { ...ALL_ON, supportInbox: false },
    }).find((g) => g.key === 'support')!
    expect(ticketsOnly.ticketRows).toHaveLength(7)
  })

  it('filters rows by name and drops groups left empty', () => {
    const groups = buildEmailGroups({ switches: switches(), flags: ALL_ON, query: ' ticket R' })
    expect(groups.map((g) => g.key)).toEqual(['support'])
    expect(groups[0].rows).toEqual([])
    expect(groups[0].ticketRows.map((r) => r.name)).toEqual([
      'Ticket received',
      'Ticket resolved',
      'Ticket reply',
    ])
    expect(securityMatches('ticket r')).toEqual([])
    expect(securityMatches('password').map((e) => e.name)).toEqual(['Password reset'])
    expect(securityMatches('sign-in and')).toHaveLength(8)
  })

  it('finds a module by its heading: every email of that module', () => {
    const keysFor = (query: string, flags: typeof ALL_ON = ALL_ON) =>
      buildEmailGroups({ switches: switches(), flags, query }).map((g) => ({
        key: g.key,
        rows: g.rows.map((r) => r.key),
        ticketRows: g.ticketRows.map((r) => r.key),
      }))
    const all = (group: string) => EMAIL_ROWS.filter((r) => r.group === group)

    expect(keysFor('changelog')).toEqual([
      { key: 'changelog', rows: ['changelog-entry'], ticketRows: [] },
    ])
    expect(keysFor(' Feedback')).toEqual([
      {
        key: 'feedback',
        rows: all('feedback').map((r) => r.key),
        ticketRows: [],
      },
    ])
    expect(keysFor('roadmaps')[0]?.key).toBe('feedback')
    // The Tickets sub-heading finds the ticket emails, not the rest of Support.
    expect(keysFor('Tickets')).toEqual([
      {
        key: 'support',
        rows: [],
        ticketRows: all('support')
          .filter((r) => r.tickets)
          .map((r) => r.key),
      },
    ])
    // The Support heading finds the ticket emails too: they sit under it.
    const support = keysFor('support')
    expect(support.map((g) => g.key)).toEqual(['support'])
    expect([...support[0].rows, ...support[0].ticketRows].sort()).toEqual(
      all('support')
        .map((r) => r.key)
        .sort()
    )
    // A module that is off stays hidden, even searched for by name.
    expect(keysFor('changelog', { ...ALL_ON, changelog: false })).toEqual([])
    expect(keysFor('tickets', { ...ALL_ON, supportTickets: false })).toEqual([])
  })

  it('gives a switch the viewer cannot change its reason', () => {
    const feedback = buildEmailGroups({
      switches: switches({ 'feedback.moderation_decision': { canChange: false } }),
      flags: ALL_ON,
    })[0]
    const moderation = feedback.rows.find((r) => r.key === 'moderation-decision')!
    expect(moderation).toMatchObject({ canChange: false, lockedReason: 'Needs Moderation access' })
    expect(feedback.rows.find((r) => r.key === 'new-comment')).toMatchObject({
      canChange: true,
      lockedReason: null,
    })
  })

  it('shows a half-off combined row as off, saying who still gets it', () => {
    const support = buildEmailGroups({
      switches: switches({ 'tickets.resolved': { on: false } }),
      flags: ALL_ON,
    }).find((g) => g.key === 'support')!
    expect(support.ticketRows.find((r) => r.key === 'ticket-resolved')).toMatchObject({
      on: false,
      onlyTo: 'Your team',
      onPurposes: ['tickets.resolved_watching'],
    })
    const bothOff = buildEmailGroups({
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
    expect(turnOffCopy(resolved, ['tickets.resolved']).body).toMatch(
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
      const groups = buildEmailGroups({ switches: switches(), flags }).map((g) => g.key)
      expect(groups.sort(), JSON.stringify(flags)).toEqual([...senderSurfacesFor(flags)].sort())
    }
    // With no stored flags, tickets follow the defaults like every other module.
    const noFlags = buildEmailGroups({ switches: switches(), flags: null })
    expect(noFlags.some((g) => g.ticketRows.length > 0)).toBe(DEFAULT_FEATURE_FLAGS.supportTickets)
  })

  it('words the confirm for who stops getting it', () => {
    expect(turnOffCopy(row('closing-message'))).toEqual({
      title: 'Turn off Closing message?',
      body: 'Customers stop getting this email, and the rating links it carries stop too. New emails stop now; any already on their way may still arrive.',
      note: 'You can turn it back on any time.',
    })
    expect(turnOffCopy(row('ticket-resolved')).body).toMatch(
      /^Customers and your team both stop getting this email\. New emails stop now/
    )
    expect(turnOffCopy(row('changelog-entry')).body).toMatch(/^Subscribers stop getting/)
  })
})
