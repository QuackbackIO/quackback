/**
 * One rating ask per close (journeys EML-CSAT-13, 14, 18): the close email's
 * rating links and a workflow's rating step both ask on a close, and the
 * customer gets exactly one of them. Whichever asks first wins; the close
 * email usually does, as it is sent from the close itself, but these journeys
 * assert the rule, not the order. A rating step that did not ask still waits
 * for the close's rating and branches on it (EML-CSAT-18). The fixed orders
 * are proven in csat-ask-once-per-close.db.test.ts and workflow.engine.test.ts.
 * EML-CSAT-15 (closing message off, the workflow asks) is in
 * settings-isolated-email-rating-ask.spec.ts.
 *
 * Oracles: the delivered messages in Mailpit, the email log, and the rating
 * blocks in the thread.
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { waitForHydration } from '../../utils/helpers'
import { conversationReplyAddress } from '../../support/inbound-email'
import { linksIn, type MailpitMessage } from '../../support/mailpit'
import {
  apiAs as sessionApiAs,
  fnOk,
  takeDownWorkflow,
  WORKFLOW_PREFIX,
  withLiveWorkflow,
  workflowRuns,
} from '../../support/sla-csat'
import {
  agentReply,
  apiAs,
  conversationForMessage,
  conversationTypeId,
  deliver,
  emailLogForConversation,
  mailsMatching,
  messagesIn,
  personalKeyFor,
  seedCustomer,
  sendColdMail,
  setConversationStatus,
  tiptapDoc,
  waitForConversation,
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

  test(
    'EML-CSAT-14 a reopened conversation closed again is asked at most once on that close too',
    { tag: '@nightly' },
    async ({ request, playwright, baseURL, people, customerEmail, marker }) => {
      test.setTimeout(120_000)
      await seedCustomer(customerEmail, 'Rae Reclose')
      const thread = await coldThread(request, customerEmail, marker)
      const prompt = `How did we do this time ${marker}?`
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
            const first = await asks(customerEmail, prompt)
            expect(first.withLinks + first.ratingEmails).toBe(1)

            // The customer writes again (which reopens it), a teammate
            // answers, and it is closed a second time.
            await deliver(request, {
              from: customerEmail,
              to: conversationReplyAddress(thread.id),
              subject: `Re: ${thread.subject}`,
              text: `One more thing ${marker}`,
            })
            await waitForConversation(thread.row.id, 'reopened', (r) => r.status === 'open')
            await agentReply(api, thread.id, `Sorted now ${marker}`)
            await waitForMailMatching({ to: customerEmail, body: `Sorted now ${marker}` })
            await setConversationStatus(api, thread.id, 'closed')
            await expect
              .poll(async () => (await mailsMatching({ to: customerEmail, body: RESOLVED })).length)
              .toBe(2)
            await waitForRuns(workflow.id, thread.row.id, 2)

            const second = await asks(customerEmail, prompt)
            expect(
              second.withLinks - first.withLinks + (second.ratingEmails - first.ratingEmails)
            ).toBeLessThanOrEqual(1)
            // The workflow emails a conversation at most once in its life.
            expect(second.ratingEmails).toBeLessThanOrEqual(1)
            if (first.withLinks === 1) {
              // The close email asked the first time and nobody has rated: it
              // asks again on this close, and the workflow still does not.
              expect(second.withLinks).toBe(2)
              expect(second.ratingEmails).toBe(0)
            }
          }
        )
      } finally {
        await Promise.all([admin.dispose(), api.dispose()])
      }
    }
  )

  test(
    'EML-CSAT-18 a rating step that branches on the score: one email, and its rating drives the branch',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
      test.setTimeout(90_000)
      await seedCustomer(customerEmail, 'Bea Branch')
      const thread = await coldThread(request, customerEmail, marker)
      const prompt = `Rate your help ${marker}`
      const low = `Low rating ${marker}`
      const high = `High rating ${marker}`
      const admin = await sessionApiAs(playwright, 'admin')
      const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
      // A rating step with a path per score: 1 or 2 notes the low rating for
      // the team, 4 or 5 the high one.
      const workflow = await fnOk<{ id: string }>(admin, 'createWorkflowFn', {
        name: `${WORKFLOW_PREFIX}Branch on rating ${marker}`,
        class: 'customer_facing',
        triggerType: 'conversation.status_changed',
        triggerSettings: {
          audience: {
            all: [
              { field: 'person.email', op: 'eq', value: customerEmail },
              { field: 'conversation.status', op: 'eq', value: 'closed' },
            ],
          },
        },
        graph: {
          nodes: [
            { id: 'trigger', type: 'trigger' },
            {
              id: 'csat',
              type: 'request_csat',
              body: tiptapDoc(prompt),
              allowTypingInterrupt: true,
            },
            { id: 'low', type: 'action', action: { type: 'add_note', body: low } },
            { id: 'high', type: 'action', action: { type: 'add_note', body: high } },
          ],
          edges: [
            { from: 'trigger', to: 'csat' },
            { from: 'csat', to: 'low', branch: '1' },
            { from: 'csat', to: 'low', branch: '2' },
            { from: 'csat', to: 'high', branch: '4' },
            { from: 'csat', to: 'high', branch: '5' },
          ],
        },
      })
      try {
        await fnOk(admin, 'setWorkflowStatusFn', { id: workflow.id, status: 'live' })
        await setConversationStatus(api, thread.id, 'closed')
        await waitForMailMatching({ to: customerEmail, body: RESOLVED })
        // The step is waiting for the rating: its own ask, or the closing
        // message's when that asked first.
        await expect
          .poll(async () => (await workflowRuns(workflow.id)).map((r) => r.state), {
            timeout: 20_000,
          })
          .toEqual(['waiting'])
        await new Promise((r) => setTimeout(r, 2_000))
        const withLinks = (mails: MailpitMessage[]) =>
          mails.filter((m) => linksIn(m).some((h) => h.includes('/csat?token=')))
        const [ask, ...more] = withLinks(await mailsMatching({ to: customerEmail }))
        expect(ask).toBeDefined()
        // One email asks, whichever it is.
        expect(more).toEqual([])

        const two = new URL(linksIn(ask).filter((h) => h.includes('/csat?token='))[1])
        await page.goto(two.pathname + two.search)
        const sendButton = page.getByRole('button', { name: 'Send rating' })
        await waitForHydration(sendButton)
        await sendButton.click()
        await expect(page.getByRole('heading', { name: 'Thanks for your rating' })).toBeVisible()
        await waitForConversation(thread.row.id, 'rated', (r) => r.csat_rating === 2)

        // The rating drives the low branch, as if the step had asked itself.
        await expect
          .poll(async () => (await messagesIn(thread.row.id)).filter((m) => m.content === low))
          .toHaveLength(1)
        await expect
          .poll(async () => (await workflowRuns(workflow.id)).map((r) => r.state))
          .toEqual(['done'])
        expect((await messagesIn(thread.row.id)).filter((m) => m.content === high)).toEqual([])
        expect(withLinks(await mailsMatching({ to: customerEmail }))).toHaveLength(1)
      } finally {
        await takeDownWorkflow(admin, workflow.id)
        await Promise.all([admin.dispose(), api.dispose()])
      }
    }
  )
})
