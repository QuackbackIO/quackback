/**
 * Ticket and close emails in the reader's language end to end (area
 * LANG-EMT): a ticket reply and a resolved ticket in the requester's chosen
 * Ukrainian, and the close email with its satisfaction survey in a chosen
 * Arabic, right to left. Titles, subjects and replies people wrote stay as
 * written.
 *
 * Languages plan, phase 2 (P2.2). The reply, acknowledgement and mention
 * emails are in languages-emails.spec.ts.
 */
import { test, expect } from '../../support/fixtures'
import {
  agentReply,
  apiAs,
  conversationForMessage,
  conversationTypeId,
  createCustomerTicket,
  enableSupportTickets,
  mailText,
  personalKeyFor,
  seedCustomer,
  sendColdMail,
  setConversationStatus,
  setTicketStatus,
  ticketReply,
  ticketStatusId,
  waitForMailMatching,
} from '../../support/email-journeys'
import { linksIn } from '../../support/mailpit'
import { emailWords, setPersonLanguage } from '../../support/languages-people'

test.describe.configure({ timeout: 90_000 })

const WORKSPACE = 'Acme Corp'

test.describe('ticket and close emails in the reader language', () => {
  test(
    "LANG-EMT-1 a ticket reply and a resolved ticket read in the requester's Ukrainian, the title and reply as written",
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, customerEmail, marker }) => {
      await enableSupportTickets()
      const customer = await seedCustomer(customerEmail, 'Demo User')
      await setPersonLanguage(customer.userUuid, { chosen: 'uk' })
      const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
      try {
        const title = `Broken invoice ${marker}`
        const ticket = await createCustomerTicket(api, customer.principalId, title)
        const label = `#${ticket.number}`
        const reply = `We fixed the invoice ${marker}`
        await ticketReply(api, ticket.id, reply)
        // The reply goes out on the ticket's conversation thread.
        const replied = await waitForMailMatching({ to: customerEmail, body: reply })
        expect(replied.Subject).toBe(`Re: Details for ${title}`)
        const text = mailText(replied)
        expect(text).toContain(
          emailWords('uk', 'email.conversation.personReplied', {
            name: 'Ada Admin',
            workspace: WORKSPACE,
          })
        )
        expect(text).toContain(emailWords('uk', 'email.conversation.view'))
        expect(replied.HTML).toMatch(/<html[^>]*lang="uk"/)

        await setTicketStatus(api, ticket.id, await ticketStatusId('Resolved'))
        const resolved = await waitForMailMatching({
          to: customerEmail,
          subject: emailWords('uk', 'email.ticket.resolvedSubject', { ticket: label }),
        })
        expect(mailText(resolved)).toContain(
          emailWords('uk', 'email.ticket.resolvedIntro', {
            ticket: label,
            title,
            workspace: WORKSPACE,
          })
        )
      } finally {
        await api.dispose()
      }
    }
  )

  test(
    'LANG-EMT-2 the close email and its satisfaction survey read in a chosen Arabic, right to left, the subject as written',
    { tag: '@nightly' },
    async ({ request, playwright, baseURL, people, customerEmail, marker }) => {
      const customer = await seedCustomer(customerEmail, 'Demo User')
      await setPersonLanguage(customer.userUuid, { chosen: 'ar' })
      const subject = `Close me ${marker}`
      const sent = await sendColdMail(request, {
        from: customerEmail,
        subject,
        text: `Hello, I need help with ${marker}.`,
      })
      expect(sent.http).toBe(200)
      const row = await conversationForMessage(sent.messageId)
      const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
      try {
        await agentReply(api, conversationTypeId(row.id), `Done ${marker}`)
        await setConversationStatus(api, conversationTypeId(row.id), 'closed')
        const closed = emailWords('ar', 'email.csat.closed', { workspace: WORKSPACE })
        const mail = await waitForMailMatching({ to: customerEmail, body: closed })
        expect(mail.Subject).toBe(`Re: ${subject}`)
        const text = mailText(mail)
        expect(text).toContain(emailWords('ar', 'email.csat.heading'))
        expect(text).not.toContain(emailWords('en', 'email.csat.heading'))
        expect(mail.HTML).toMatch(/<html[^>]*lang="ar"/)
        expect(mail.HTML).toMatch(/<html[^>]*dir="rtl"/)
        expect(linksIn(mail).filter((href) => href.includes('/csat?token='))).toHaveLength(5)
      } finally {
        await api.dispose()
      }
    }
  )
})
