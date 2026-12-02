/**
 * One rating ask per close (journey EML-CSAT-13): the close
 * email's rating links and a workflow's rating step both ask on a close, and
 * the customer gets exactly one of them. Whichever asks first wins; the
 * close email usually does, as it is sent from the close itself, but these
 * journeys assert the rule, not the order. The fixed orders are proven in
 * csat-ask-once-per-close.db.test.ts. A second close after a reopen is
 * CUS-O-21 (email-outbound-csat.spec.ts). EML-CSAT-15 (closing message off,
 * the workflow asks) is in settings-isolated-email-rating-ask.spec.ts.
 *
 * Oracles: the delivered messages in Mailpit, the email log, and the rating
 * blocks in the thread.
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { linksIn } from '../../support/mailpit'
import { apiAs as sessionApiAs, withLiveWorkflow, workflowRuns } from '../../support/sla-csat'
import {
  apiAs,
  conversationForMessage,
  conversationTypeId,
  emailLogForConversation,
  mailsMatching,
  messagesIn,
  personalKeyFor,
  seedCustomer,
  sendColdMail,
  setConversationStatus,
  tiptapDoc,
  waitForMailMatching,
} from '../../support/email-journeys'

const RESOLVED = 'marked this conversation as resolved'

async function coldThread(request: APIRequestContext, from: string, marker: string) {
  const subject = `Rate us ${marker}`
  const sent = await sendColdMail(request, { from, subject, text: `Help please ${marker}` })
  expect(sent.http).toBe(200)
  const row = await conversationForMessage(sent.messageId)
  return { subject, row, id: conversationTypeId(row.id) }
}

/** A live workflow that asks for a rating when this customer's conversation closes. */
function askOnClose(customerEmail: string, marker: string, prompt: string) {
  return {
    name: `Ask on close ${marker}`,
    class: 'customer_facing' as const,
    triggerType: 'conversation.status_changed',
    onlyFor: customerEmail,
    alsoWhen: [{ field: 'conversation.status', op: 'eq', value: 'closed' }],
    steps: [
      { id: 'csat', type: 'request_csat', body: tiptapDoc(prompt), allowTypingInterrupt: true },
    ],
  }
}

/** Every ask the customer has received: close emails with rating links, and rating emails. */
async function asks(customerEmail: string, prompt: string) {
  const closeEmails = await mailsMatching({ to: customerEmail, body: RESOLVED })
  const withLinks = closeEmails.filter((m) => linksIn(m).some((h) => h.includes('/csat?token=')))
  const ratingEmails = await mailsMatching({ to: customerEmail, body: prompt })
  return {
    closeEmails: closeEmails.length,
    withLinks: withLinks.length,
    ratingEmails: ratingEmails.length,
  }
}

async function csatBlocks(conversationUuid: string) {
  return (await messagesIn(conversationUuid)).filter(
    (m) => (m.metadata as { block?: { kind?: string } } | null)?.block?.kind === 'csat'
  )
}

/** Wait for the workflow to have run `count` times and finished deciding. */
async function waitForRuns(workflowId: string, conversationUuid: string, count: number) {
  await expect
    .poll(
      async () =>
        (await workflowRuns(workflowId)).filter(
          (r) => r.conversation_id === conversationUuid && r.state !== 'running'
        ).length,
      { timeout: 20_000 }
    )
    .toBe(count)
  // Give a late ask every chance to land before counting.
  await new Promise((r) => setTimeout(r, 2_000))
}

test.describe('one rating ask per close', () => {
  test(
    'EML-CSAT-13 closing with a rating workflow live asks the customer once, never by both the close email and the workflow',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, customerEmail, marker }) => {
      test.setTimeout(90_000)
      await seedCustomer(customerEmail, 'Una Once')
      const thread = await coldThread(request, customerEmail, marker)
      const prompt = `How was your help today ${marker}?`
      const admin = await sessionApiAs(playwright, 'admin')
      const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
      try {
        await withLiveWorkflow(
          admin,
          askOnClose(customerEmail, marker, prompt),
          async (workflow) => {
            await setConversationStatus(api, thread.id, 'closed')
            await waitForMailMatching({ to: customerEmail, body: RESOLVED })
            await waitForRuns(workflow.id, thread.row.id, 1)

            const got = await asks(customerEmail, prompt)
            expect(got.closeEmails).toBe(1)
            // Exactly one ask: the close email's links or the workflow's email.
            expect(got.withLinks + got.ratingEmails).toBe(1)
            const logged = (await emailLogForConversation(thread.row.id)).filter(
              (r) => r.email_type === 'CsatRequestEmail'
            )
            expect(logged).toHaveLength(got.ratingEmails)
            // The workflow's block is its ask: there only when it asked.
            expect(await csatBlocks(thread.row.id)).toHaveLength(got.ratingEmails)
          }
        )
      } finally {
        await Promise.all([admin.dispose(), api.dispose()])
      }
    }
  )
})
