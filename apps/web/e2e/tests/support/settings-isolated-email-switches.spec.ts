/**
 * Workspace email switches on ticket email: one ticket email goes to two
 * audiences for two reasons, and each has its own switch. Turning off
 * Ticket resolved (customers) stops the customer's email while the teammate
 * who watches the ticket still gets theirs (Ticket resolved, team).
 *
 * Closing message is sent straight from the close, not queued per target, so
 * EML-SWITCH-6 shows the check the send itself makes: the email is logged as
 * skipped because the workspace turned it off.
 *
 * Journeys: EML-SWITCH-3 (@isolated), EML-SWITCH-6 (@isolated). EML-SWITCH-1,
 * 2, 4 and 5 are in tests/platform/email-switches.spec.ts.
 *
 * A switch is workspace-wide: the test runs in the support-isolated job and
 * puts every switch back in `finally`. The customer and the watcher are fresh,
 * so every email found by their address is this test's own.
 */
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { waitForEventHandled } from '../../support/bells'
import { emailLogFor, waitForEmailLog } from '../../support/mailpit'
import { INBOX_PERMISSIONS, newTeammate } from '../../support/api-client'
import { addWatcherRow } from '../../support/tickets'
import {
  apiAs,
  createCustomerTicket,
  enableSupportTickets,
  mailsMatching,
  personalKeyFor,
  seedCustomer,
  setTicketStatus,
  ticketStatusId,
  waitForMailMatching,
} from '../../support/email-journeys'
import {
  apiAs as apiAsPerson,
  fnOk,
  fullMailTo,
  seedPerson,
  startEmailConversation,
} from '../../support/sla-csat'
import { setSwitch, withEmailSwitchesRestored } from '../../product/email-switches'

test(
  'EML-SWITCH-3 turning off Ticket resolved stops the customer email, and the watching teammate still gets theirs',
  { tag: ['@core', '@isolated'] },
  async ({ playwright, baseURL, people, customerEmail, marker }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    test.setTimeout(90_000)
    await enableSupportTickets()
    const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
    try {
      await withEmailSwitchesRestored(async () => {
        const customer = await seedCustomer(customerEmail)
        const title = `Printer on fire ${marker}`
        const ticket = await createCustomerTicket(api, customer.principalId, title)
        const label = `#${ticket.number}`
        // The confirmation still goes: only the resolved email is off.
        await waitForMailMatching({
          to: customerEmail,
          subject: `We received your ticket ${label}`,
        })
        const watcher = newTeammate(`Watcher ${marker}`, [...INBOX_PERMISSIONS, 'ticket.view_all'])
        await addWatcherRow(ticket.id, watcher.principalId)

        await setSwitch(api, 'tickets.resolved', false)
        await setTicketStatus(api, ticket.id, await ticketStatusId('Resolved'))

        // The watcher's copy is the same email for another audience.
        await waitForEmailLog(
          watcher.email,
          { email_type: 'TicketEventEmail', purpose: 'tickets.resolved_watching', status: 'sent' },
          30_000
        )
        const watcherMail = await waitForMailMatching({ to: watcher.email, subject: label })
        expect(watcherMail.Subject).toContain(label)
        await waitForEventHandled(ticket.id, { type: 'ticket.status_changed', timeoutMs: 30_000 })

        expect(await mailsMatching({ to: customerEmail, subject: 'was resolved' })).toEqual([])
        expect(
          (await emailLogFor(customerEmail)).filter((r) => r.purpose === 'tickets.resolved')
        ).toEqual([])
      })
    } finally {
      await api.dispose()
    }
  }
)

test(
  'EML-SWITCH-6 turning off Closing message stops the close email at the send, logged as skipped because the workspace turned it off',
  { tag: ['@nightly', '@isolated'] },
  async ({ playwright, baseURL, people, request, marker }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    test.setTimeout(90_000)
    const key = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
    const admin = await apiAsPerson(playwright, 'admin')
    try {
      await withEmailSwitchesRestored(async () => {
        const customer = await seedPerson(marker, 'customer')
        const thread = await startEmailConversation(request, marker, { customer })
        await setSwitch(key, 'support.closing_message', false)

        await fnOk(admin, 'setConversationStatusFn', {
          conversationId: thread.id,
          status: 'closed',
        })

        const row = await waitForEmailLog(
          customer.email,
          { email_type: 'ConversationClosedEmail', status: 'skipped' },
          30_000
        )
        expect(row.error).toBe('workspace_off')
        expect(row.purpose).toBe('support.closing_message')
        expect(
          (await fullMailTo(customer.email)).filter((m) =>
            m.HTML.includes('marked this conversation as resolved')
          )
        ).toEqual([])
      })
    } finally {
      await key.dispose()
      await admin.dispose()
    }
  }
)
