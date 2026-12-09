import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

// Mock nodemailer so we can capture sendMail invocations without a real socket.
const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'test-msg-id' })
vi.mock('nodemailer', () => ({
  default: {
    createTransport: () => ({ sendMail: sendMailMock }),
  },
}))

import { sendTicketEventEmail, ticketEmailPurpose, type TicketEmailKind } from '../index'
import { sendingAs } from './brands'
import type { EmailLocale } from '../i18n'

const ENV_KEYS = [
  'EMAIL_SMTP_HOST',
  'EMAIL_SMTP_PORT',
  'EMAIL_SMTP_USER',
  'EMAIL_SMTP_PASS',
  'EMAIL_SES_ACCESS_KEY_ID',
  'EMAIL_SES_SECRET_ACCESS_KEY',
  'EMAIL_FROM',
]

const baseParams = {
  to: 'requester@example.com',
  ticketLabel: '#142',
  title: 'Export fails on large CSV',
  workspaceName: 'Acme',
  ctaUrl: 'https://acme.example.com/support/ticket/ticket_1',
}

describe('sendTicketEventEmail', () => {
  const saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
    process.env.EMAIL_SMTP_HOST = 'smtp.example.com'
    process.env.EMAIL_FROM = 'noreply@example.com'
    sendMailMock.mockClear()
  })

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] !== undefined) {
        process.env[key] = saved[key]
      } else {
        delete process.env[key]
      }
    }
  })

  it("words a close with no public stage in the reader's language", async () => {
    const french: EmailLocale = {
      lang: 'fr',
      dir: 'ltr',
      t: (message) =>
        message.id === 'portal.tickets.stage.closed' ? 'Fermé' : message.defaultMessage,
    }
    await sendTicketEventEmail({
      ...baseParams,
      kind: 'status_resolved',
      purpose: ticketEmailPurpose('status_resolved', 'customers'),
      closedGeneric: true,
      statusChange: { previousLabel: 'Received', newLabel: null },
      i18n: french,
    })
    const call = sendMailMock.mock.calls[0][0]
    expect(call.html).toContain('Received → Fermé')
    expect(call.html).not.toContain('→ Closed')
  })

  it.each<[TicketEmailKind, string]>([
    ['created', 'We received your ticket #142: Export fails on large CSV'],
    ['reply', 'New reply on #142: Export fails on large CSV'],
    ['status_resolved', 'Your ticket #142 was resolved'],
    ['assigned', 'Ticket #142 assigned to you'],
    ['assigned_team', 'Ticket #142 assigned to your team'],
  ])('sends kind %s with the mapped subject', async (kind, subject) => {
    const result = await sendTicketEventEmail({
      ...baseParams,
      kind,
      purpose: ticketEmailPurpose(kind, 'customers'),
    })
    expect(result.sent).toBe(true)
    expect(sendMailMock).toHaveBeenCalledTimes(1)
    const call = sendMailMock.mock.calls[0][0]
    expect(call.subject).toBe(subject)
    expect(call.to).toBe('requester@example.com')
    // The platform address, under the workspace's name.
    expect(call.from).toEqual({ name: 'Acme', address: 'noreply@example.com' })
  })

  it('sends SLA kinds with the clock facts in the subject', async () => {
    await sendTicketEventEmail({
      ...baseParams,
      kind: 'sla_warning',
      purpose: 'support.sla_warning',
      title: 'jane@customer.io',
      clockLabel: 'first response',
      dueLabel: 'in 32 minutes',
    })
    expect(sendMailMock.mock.calls[0][0].subject).toBe(
      'SLA at risk: first response due in 32 minutes'
    )
  })

  it.each<[TicketEmailKind, string, string, string]>([
    ['due_soon', 'Ticket #142 is due Oct 21, 21:59 UTC', 'A ticket is due soon', 'Due Oct 21'],
    ['overdue', 'Ticket #142 is overdue', 'A ticket is overdue', 'Was due Oct 21'],
  ])('sends due-date kind %s with its subject, heading and fact line', async (kind, ...copy) => {
    const [subject, heading, factLine] = copy
    const result = await sendTicketEventEmail({
      ...baseParams,
      kind,
      purpose: ticketEmailPurpose(kind, 'team'),
      ctaUrl: 'https://acme.example.com/admin/inbox?i=ticket_1',
      dueLabel: 'Oct 21, 21:59 UTC',
    })
    expect(result.sent).toBe(true)
    const call = sendMailMock.mock.calls[0][0]
    expect(call.subject).toBe(subject)
    for (const text of [heading, factLine, 'Open inbox', 'responsible for this ticket']) {
      expect(call.html).toContain(text)
    }
    expect(`${call.subject} ${call.text ?? ''}`).not.toMatch(/[!—]/)
  })

  it('B22: status_resolved with closedGeneric says "closed", never "resolved"', async () => {
    const result = await sendTicketEventEmail({
      ...baseParams,
      kind: 'status_resolved',
      purpose: 'tickets.resolved',
      statusChange: { previousLabel: 'In progress', newLabel: 'Closed' },
      closedGeneric: true,
    })
    expect(result.sent).toBe(true)
    const call = sendMailMock.mock.calls[0][0]
    expect(call.subject).toBe('Your ticket #142 was closed')
  })

  it('tells a customer who shared a ticket with them, and why they got the email', async () => {
    await sendTicketEventEmail({
      ...baseParams,
      kind: 'shared',
      purpose: 'tickets.shared',
      authorName: 'Rita',
    })
    const call = sendMailMock.mock.calls[0][0]
    expect(call.subject).toBe('Rita shared ticket #142 with you')
    expect(call.text).toContain('was shared with you')

    sendMailMock.mockClear()
    await sendTicketEventEmail({ ...baseParams, kind: 'shared', purpose: 'tickets.shared' })
    expect(sendMailMock.mock.calls[0][0].subject).toBe('The Acme team shared ticket #142 with you')
  })

  it('never calls the ticket "yours" when it was shared with the reader', async () => {
    await sendTicketEventEmail({
      ...baseParams,
      kind: 'status_resolved',
      purpose: 'tickets.resolved',
      audience: 'participant',
      statusChange: { previousLabel: 'In progress', newLabel: 'Done' },
    })
    const call = sendMailMock.mock.calls[0][0]
    expect(call.subject).toBe('The ticket #142 was resolved')
    expect(call.text).not.toMatch(/your ticket|you opened/i)
    expect(call.text).toContain('was shared with you')
  })

  describe('to a teammate who watches the ticket', () => {
    const watcher = async (overrides: Record<string, unknown>) => {
      await sendTicketEventEmail({
        ...baseParams,
        to: 'sam@acme.example.com',
        ctaUrl: 'https://acme.example.com/admin/inbox/ticket_1',
        ...overrides,
      } as Parameters<typeof sendTicketEventEmail>[0])
      const call = sendMailMock.mock.calls[0][0]
      // The html escapes an apostrophe; read it as the reader sees it.
      const html = (call.html as string).replace(/&#x27;|&#39;/g, "'")
      return { subject: call.subject as string, body: `${html}\n${call.text}` }
    }
    const customerWords = [
      'Your ticket',
      'your ticket',
      'you opened ticket',
      'View your ticket',
      "isn't fixed for you",
    ]

    it('says a watched ticket was resolved, with no customer words', async () => {
      const { subject, body } = await watcher({
        kind: 'status_resolved',
        purpose: 'tickets.resolved_watching',
        statusChange: { previousLabel: 'In progress', newLabel: 'Resolved' },
      })
      expect(subject).toBe('Ticket #142 was resolved')
      expect(body).toContain("A ticket you're watching was resolved")
      expect(body).toContain('Open inbox')
      expect(body).toContain("You're receiving this because you're watching ticket #142.")
      for (const words of customerWords) expect(subject + body).not.toContain(words)
    })

    it('says a watched ticket was closed when the close is generic', async () => {
      const { subject, body } = await watcher({
        kind: 'status_resolved',
        purpose: 'tickets.resolved_watching',
        closedGeneric: true,
      })
      expect(subject).toBe('Ticket #142 was closed')
      expect(body).toContain("A ticket you're watching was closed")
      for (const words of customerWords) expect(subject + body).not.toContain(words)
    })

    it('says a watched ticket has a new reply, with no customer words', async () => {
      const { subject, body } = await watcher({
        kind: 'reply',
        purpose: 'tickets.reply',
        authorName: 'Riley',
        messageBody: 'Fixed in the next build.',
      })
      expect(subject).toBe('New reply on #142: Export fails on large CSV')
      expect(body).toContain("New reply on a ticket you're watching")
      expect(body).toContain('Open inbox')
      expect(body).toContain("You're receiving this because you're watching ticket #142.")
      for (const words of customerWords) expect(subject + body).not.toContain(words)
    })
  })

  it('forwards threading headers, replyTo, and the from override when provided', async () => {
    await sendTicketEventEmail({
      ...baseParams,
      kind: 'reply',
      purpose: 'support.team_reply',
      messageBody: 'Full reply body',
      authorName: 'Sarah',
      from: sendingAs('support@acme-support.example.com'),
      replyTo: 'inbound+tkt-ticket_1-abc123@mail.example.com',
      messageId: 'msg-1@mail.example.com',
      inReplyTo: 'ticket-ticket_1@mail.example.com',
      references: ['ticket-ticket_1@mail.example.com'],
    })
    const call = sendMailMock.mock.calls[0][0]
    expect(call.from).toBe('support@acme-support.example.com')
    expect(call.replyTo).toBe('inbound+tkt-ticket_1-abc123@mail.example.com')
    expect(call.messageId).toBe('<msg-1@mail.example.com>')
    expect(call.inReplyTo).toBe('<ticket-ticket_1@mail.example.com>')
    expect(call.references).toBe('<ticket-ticket_1@mail.example.com>')
  })

  it('omits threading headers and replyTo when not provided', async () => {
    await sendTicketEventEmail({
      ...baseParams,
      kind: 'created',
      purpose: 'tickets.received',
    })
    const call = sendMailMock.mock.calls[0][0]
    expect(call.replyTo).toBeUndefined()
    expect(call.messageId).toBeUndefined()
    expect(call.references).toBeUndefined()
  })

  it('returns { sent: false } from the console provider without sending', async () => {
    delete process.env.EMAIL_SMTP_HOST
    const result = await sendTicketEventEmail({
      ...baseParams,
      kind: 'created',
      purpose: 'tickets.received',
    })
    expect(result.sent).toBe(false)
    expect(sendMailMock).not.toHaveBeenCalled()
  })
})
