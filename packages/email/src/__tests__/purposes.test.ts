import { describe, expect, it } from 'vitest'
import { EMAIL_VOICE } from '../mail-class'
import {
  type EmailPurposeTemplate,
  CONVERSATION_MESSAGE_AUDIENCES,
  EMAIL_PURPOSES,
  TICKET_EMAIL_AUDIENCES,
  TICKET_EMAIL_KINDS,
  emailPurposeFor,
  getEmailPurpose,
  isEmailPurposeId,
  ticketEmailPurpose,
} from '../purposes'

/** Every template the package sends under a name of its own. RawEmail is a
 *  prerendered message with no template, so it carries no purpose. */
const TEMPLATE_TYPES = Object.keys(EMAIL_VOICE).filter((t) => t !== 'RawEmail')

/** The emails one template sends for more than one reason. */
const SPLIT_TYPES = new Set(['TicketEventEmail', 'ConversationMessageEmail'])

function matches(query: { emailType: string; kind?: string; audience?: string }): string[] {
  return EMAIL_PURPOSES.filter((p) =>
    (p.templates as readonly EmailPurposeTemplate[]).some(
      (t) =>
        t.emailType === query.emailType &&
        t.kind === query.kind &&
        (t.audience === undefined || t.audience === query.audience)
    )
  ).map((p) => p.id)
}

describe('email purposes registry', () => {
  it('gives every purpose a unique id that starts with its module', () => {
    const ids = EMAIL_PURPOSES.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const p of EMAIL_PURPOSES) {
      expect(p.id.startsWith(`${p.module}.`)).toBe(true)
      expect(p.templates.length).toBeGreaterThan(0)
    }
  })

  it('maps every single-reason template to exactly one purpose', () => {
    for (const emailType of TEMPLATE_TYPES.filter((t) => !SPLIT_TYPES.has(t))) {
      expect({ emailType, purposes: matches({ emailType }) }).toEqual({
        emailType,
        purposes: [emailPurposeFor({ emailType })],
      })
    }
  })

  it('maps every ticket email kind, for each audience, to exactly one purpose', () => {
    for (const kind of TICKET_EMAIL_KINDS) {
      for (const audience of TICKET_EMAIL_AUDIENCES) {
        const found = matches({ emailType: 'TicketEventEmail', kind, audience })
        expect({ kind, audience, found }).toEqual({
          kind,
          audience,
          found: [ticketEmailPurpose(kind, audience)],
        })
      }
    }
  })

  it('maps the conversation message email to one purpose per audience', () => {
    for (const audience of CONVERSATION_MESSAGE_AUDIENCES) {
      expect(matches({ emailType: 'ConversationMessageEmail', audience })).toHaveLength(1)
    }
    expect(emailPurposeFor({ emailType: 'ConversationMessageEmail', audience: 'team' })).toBe(
      'support.new_message'
    )
    // The card sent to a visitor who is not on the page is an offline cover,
    // not the reply itself (that is the human reply template).
    expect(emailPurposeFor({ emailType: 'ConversationMessageEmail', audience: 'customers' })).toBe(
      'support.offline_reply'
    )
    expect(emailPurposeFor({ emailType: 'ConversationReplyEmail' })).toBe('support.team_reply')
  })

  it('gives both workflow templates their own customer switch', () => {
    for (const emailType of ['ConversationMessageEmail', 'ConversationReplyEmail']) {
      expect(emailPurposeFor({ emailType, kind: 'workflow', audience: 'customers' })).toBe(
        'support.workflow_message'
      )
    }
  })

  it('names only templates the package sends', () => {
    for (const p of EMAIL_PURPOSES) {
      for (const t of p.templates) {
        expect(TEMPLATE_TYPES).toContain(t.emailType)
      }
    }
  })

  it('refuses a template it cannot place, and one it places twice', () => {
    expect(() => emailPurposeFor({ emailType: 'NoSuchEmail' })).toThrow()
    // Without an audience the conversation message email has two purposes.
    expect(() => emailPurposeFor({ emailType: 'ConversationMessageEmail' })).toThrow()
  })

  it('splits a ticket reply by who reads it', () => {
    expect(ticketEmailPurpose('reply', 'customers')).toBe('support.team_reply')
    expect(ticketEmailPurpose('reply', 'team')).toBe('tickets.reply')
    expect(ticketEmailPurpose('created', 'customers')).toBe('tickets.received')
    expect(ticketEmailPurpose('status_resolved', 'customers')).toBe('tickets.resolved')
    expect(ticketEmailPurpose('status_resolved', 'team')).toBe('tickets.resolved_watching')
    expect(ticketEmailPurpose('assigned_team', 'team')).toBe('tickets.assigned')
    expect(ticketEmailPurpose('sla_warning', 'team')).toBe('support.sla_warning')
    expect(ticketEmailPurpose('sla_breach', 'team')).toBe('support.sla_breach')
    expect(ticketEmailPurpose('shared', 'customers')).toBe('tickets.shared')
  })

  it('gives every purpose one audience', () => {
    expect(EMAIL_PURPOSES.filter((p) => p.audience === 'both').map((p) => p.id)).toEqual([
      'feedback.status_update',
      'feedback.new_comment',
      'feedback.mention',
    ])
    expect(getEmailPurpose('tickets.resolved').audience).toBe('customers')
    expect(getEmailPurpose('tickets.resolved_watching').audience).toBe('team')
    expect(getEmailPurpose('support.offline_reply')).toMatchObject({
      audience: 'customers',
      mode: 'switch',
    })
  })

  it('looks a purpose up by id', () => {
    expect(isEmailPurposeId('feedback.status_update')).toBe(true)
    expect(isEmailPurposeId('feedback.nope')).toBe(false)
    expect(getEmailPurpose('support.rating_request')).toMatchObject({
      module: 'support',
      mode: 'workflow',
    })
  })
})
