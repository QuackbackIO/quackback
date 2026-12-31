/**
 * Every outbound email records why it was sent: a purpose id on its email_log
 * row, one per thing sent to one audience for one reason. Later work switches
 * purposes off and counts them, so the id must be on the row the send wrote.
 *
 * Each recipient is fresh to the test, so every row found by address is this
 * test's own.
 *
 * Journeys: EML-PURPOSE-1
 */
import { test, expect } from '../../support/fixtures'
import { waitForEmailLog } from '../../support/mailpit'
import { statusIdBySlug } from '../../product/feedback-admin'
import { fn, followedPost } from '../../product/feedback-admin-notify'
import { apiAs, ensureSupportTickets, fnOk, seedPerson } from '../../support/sla-csat'

test(
  'EML-PURPOSE-1 a status update and a ticket confirmation each log the purpose they were sent for',
  { tag: '@core' },
  async ({ playwright, browser, marker, newTeammate }) => {
    const mate = await newTeammate({ roleKey: 'admin' })
    const actor = await mate.api(playwright as never)
    const fp = await followedPost(actor, browser, marker)
    const requester = await seedPerson(marker, 'customer')
    await ensureSupportTickets(playwright)
    const customerApi = await apiAs(playwright, requester)
    try {
      // A teammate moves the idea on: its author gets the status email.
      await fn(actor, 'changePostStatusFn', {
        id: fp.postId,
        statusId: await statusIdBySlug('planned'),
      })
      const status = await waitForEmailLog(
        fp.author.email,
        { email_type: 'StatusChangeEmail', status: 'sent' },
        30_000
      )
      expect(status.purpose).toBe('feedback.status_update')

      // A customer files a ticket: they get the received email.
      await fnOk(customerApi, 'createMyTicketFn', {
        title: `Purpose ${marker}`,
        description: 'Please help',
      })
      const received = await waitForEmailLog(
        requester.email,
        { email_type: 'TicketEventEmail', status: 'sent' },
        30_000
      )
      expect(received.purpose).toBe('tickets.received')
    } finally {
      await customerApi.dispose()
      await fp.close()
    }
  }
)
