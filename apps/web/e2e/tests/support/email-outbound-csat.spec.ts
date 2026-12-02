/**
 * Rating by email: the workflow rating request, the rating links in the close
 * email, the /csat landing page, and an in-thread rating on a resolved ticket
 * (journeys CUS-O-21..27, CUS-O-29).
 *
 * Oracles: Mailpit, the conversation row (csat_rating / csat_comment), its
 * internal notes, and the events the app recorded.
 */
import type { APIRequestContext, Page } from '@playwright/test'
import { generateId, toUuid } from '@quackback/ids'
import { test, expect } from '../../support/fixtures'
import { pollFor, supportDb } from '../../support/db'
import { supportEnv } from '../../support/env'
import { conversationReplyAddress } from '../../support/inbound-email'
import { linksIn } from '../../support/mailpit'
import { apiAs as sessionApiAs, withLiveWorkflow, workflowRuns } from '../../support/sla-csat'
import {
  agentReply,
  apiAs,
  conversation,
  conversationForMessage,
  conversationTypeId,
  createCustomerTicket,
  deliver,
  enableSupportTickets,
  emailLogForConversation,
  eventsFor,
  mailText,
  mailsMatching,
  messagesIn,
  mintCsatToken,
  openWidgetAs,
  personalKeyFor,
  principalForUserEmail,
  principalTypeId,
  seedCustomer,
  sendColdMail,
  setConversationStatus,
  setTicketStatus,
  ticketStatusId,
  tiptapDoc,
  uuidOf,
  waitForConversation,
  waitForMailMatching,
} from '../../support/email-journeys'

const WORKSPACE = 'Acme Corp'
const RESOLVED = 'marked this conversation as resolved'

/** A cold email from `from` and the email conversation it opened. */
async function coldThread(request: APIRequestContext, from: string, marker: string) {
  const subject = `Rate us ${marker}`
  const sent = await sendColdMail(request, { from, subject, text: `Help please ${marker}` })
  expect(sent.http).toBe(200)
  const row = await conversationForMessage(sent.messageId)
  return { subject, row, id: conversationTypeId(row.id) }
}

/** Close an email conversation and return the rating links from its close email. */
async function closeAndGetRatingLinks(
  playwright: import('@playwright/test').Playwright,
  baseURL: string,
  adminEmail: string,
  customerEmail: string,
  conversationId: string
) {
  const api = await apiAs(playwright, baseURL, personalKeyFor(adminEmail))
  await setConversationStatus(api, conversationId, 'closed')
  await api.dispose()
  const mail = await waitForMailMatching({ to: customerEmail, body: RESOLVED })
  return linksIn(mail).filter((href) => href.includes('/csat?token='))
}

/**
 * The page an emailed face link opens, without its `rating` parameter, for the
 * tests of what happens after the page opens. CUS-O-23 opens a link with it.
 */
function tokenOnly(link: string) {
  return csatPath(new URL(link).searchParams.get('token')!)
}

/** The /csat link path (on this suite's origin) for a token and rating. */
function csatPath(token: string, rating?: number | string) {
  const q = new URLSearchParams({ token })
  if (rating !== undefined) q.set('rating', String(rating))
  return `/csat?${q.toString()}`
}

async function csatEvents(conversationId: string, type: string) {
  return (await eventsFor(conversationId)).filter((e) => e.type === type)
}

/** The rating blocks in a conversation's thread. */
async function csatBlocks(conversationUuid: string) {
  return (await messagesIn(conversationUuid)).filter(
    (m) => (m.metadata as { block?: { kind?: string } } | null)?.block?.kind === 'csat'
  )
}

const WORDS = ['Very bad', 'Bad', 'Okay', 'Good', 'Great']

/** The page's choice for a rating (a radio named by its word). */
function choice(page: Page, rating: number) {
  return page.getByRole('radio', { name: WORDS[rating - 1], exact: true })
}

/** Pick a rating on the page and send it. */
async function rateOnPage(page: Page, rating: number) {
  await choice(page, rating).check({ force: true })
  await page.getByRole('button', { name: /^(Send|Update) rating$/ }).click()
  await expect(page.getByRole('heading', { name: 'Thanks for your rating' })).toBeVisible()
}

/** The page is open on its picker with nothing recorded yet. */
async function expectPicker(page: Page, selected: number | null) {
  await expect(page.getByRole('heading', { name: 'How did we do?' })).toBeVisible()
  for (let r = 1; r <= 5; r++) {
    if (r === selected) await expect(choice(page, r)).toBeChecked()
    else await expect(choice(page, r)).not.toBeChecked()
  }
}

test.describe('rating request emails', () => {
  test(
    'CUS-O-21 a workflow rating block on a closed email conversation asks once per close, with the close email',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, customerEmail, marker }) => {
      test.setTimeout(90_000)
      await seedCustomer(customerEmail, 'Rhea Rater')
      const thread = await coldThread(request, customerEmail, marker)
      const prompt = `How was your help today ${marker}?`
      const admin = await sessionApiAs(playwright, 'admin')
      const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
      try {
        await withLiveWorkflow(
          admin,
          {
            name: `Rating ${marker}`,
            class: 'customer_facing',
            triggerType: 'conversation.status_changed',
            onlyFor: customerEmail,
            alsoWhen: [{ field: 'conversation.status', op: 'eq', value: 'closed' }],
            steps: [
              {
                id: 'csat',
                type: 'request_csat',
                body: tiptapDoc(prompt),
                allowTypingInterrupt: true,
              },
            ],
          },
          async (workflow) => {
            // A rating is only asked for once the conversation is closed. The
            // teammate closes it with their personal key, which counts as them
            // and so starts the workflow like a close in the app. One ask per
            // close: the close email's links or the workflow's rating email,
            // whichever asks first, never both. The workflow's own email is
            // EML-CSAT-15 (settings-isolated-email-rating-ask.spec.ts).
            const asksSoFar = async () => {
              const closeEmails = await mailsMatching({ to: customerEmail, body: RESOLVED })
              return {
                withLinks: closeEmails.filter((m) =>
                  linksIn(m).some((h) => h.includes('/csat?token='))
                ).length,
                ratingEmails: (await mailsMatching({ to: customerEmail, body: prompt })).length,
              }
            }
            await setConversationStatus(api, thread.id, 'closed')
            await waitForMailMatching({ to: customerEmail, body: RESOLVED })
            await expect
              .poll(async () => (await workflowRuns(workflow.id)).map((r) => r.state).join(','), {
                timeout: 20_000,
              })
              .toMatch(/^(done|waiting)$/)
            await new Promise((r) => setTimeout(r, 2_000))
            const first = await asksSoFar()
            expect(first.withLinks + first.ratingEmails).toBe(1)
            // Whichever asked, its five links open this app's rating page with
            // one token, in an email from this workspace.
            const [asked] = await mailsMatching({
              to: customerEmail,
              body: first.ratingEmails ? prompt : RESOLVED,
            })
            const links = linksIn(asked).filter((h) => h.includes('/csat?token='))
            expect(links.map((h) => new URL(h).searchParams.get('rating'))).toEqual([
              '1',
              '2',
              '3',
              '4',
              '5',
            ])
            expect(new Set(links.map((h) => new URL(h).searchParams.get('token'))).size).toBe(1)
            expect(new URL(links[0]).origin).toBe(supportEnv().baseUrl)
            expect(mailText(asked)).toContain(
              first.ratingEmails
                ? `You received this email because you had a conversation with ${WORKSPACE}.`
                : `${WORKSPACE} marked this conversation as resolved.`
            )
            expect(await csatBlocks(thread.row.id)).toHaveLength(first.ratingEmails)
            expect((await conversation(thread.row.id)).status).toBe('closed')

            // The customer writes again (which reopens it), a teammate
            // answers, and it is closed a second time: at most one ask on that
            // close too, and the workflow never asks a conversation twice.
            await deliver(request, {
              from: customerEmail,
              to: conversationReplyAddress(thread.id),
              subject: `Re: ${thread.subject}`,
              text: `One more thing ${marker}`,
            })
            await waitForConversation(thread.row.id, 'reopened', (r) => r.status === 'open')
            await agentReply(api, thread.id, `Sentinel answer ${marker}`)
            await waitForMailMatching({ to: customerEmail, body: `Sentinel answer ${marker}` })
            await setConversationStatus(api, thread.id, 'closed')
            await expect
              .poll(async () => (await workflowRuns(workflow.id)).length, { timeout: 20_000 })
              .toBe(2)
            await expect
              .poll(async () => (await mailsMatching({ to: customerEmail, body: RESOLVED })).length)
              .toBe(2)
            await new Promise((r) => setTimeout(r, 2_000))
            const second = await asksSoFar()
            expect(
              second.withLinks - first.withLinks + (second.ratingEmails - first.ratingEmails)
            ).toBeLessThanOrEqual(1)
            expect(second.ratingEmails).toBeLessThanOrEqual(1)
            expect(
              (await emailLogForConversation(thread.row.id)).filter(
                (r) => r.email_type === 'CsatRequestEmail'
              )
            ).toHaveLength(second.ratingEmails)
            expect(await csatBlocks(thread.row.id)).toHaveLength(second.ratingEmails)
          }
        )
      } finally {
        await Promise.all([admin.dispose(), api.dispose()])
      }
    }
  )

  test(
    'CUS-O-21 a workflow rating block on an open email conversation sends nothing',
    { tag: '@core' },
    async ({ request, playwright, customerEmail, marker }) => {
      test.setTimeout(90_000)
      await seedCustomer(customerEmail, 'Oren Open')
      const thread = await coldThread(request, customerEmail, marker)
      const prompt = `How was your help today ${marker}?`
      const reached = `Reached the rating step ${marker}`
      const admin = await sessionApiAs(playwright, 'admin')
      try {
        await withLiveWorkflow(
          admin,
          {
            name: `Rating open ${marker}`,
            class: 'customer_facing',
            triggerType: 'message.created',
            onlyFor: customerEmail,
            steps: [
              // Runs in the same pass as the ask, just before it: proof that
              // the workflow got to the rating step.
              { id: 'note', type: 'action', action: { type: 'add_note', body: reached } },
              {
                id: 'csat',
                type: 'request_csat',
                body: tiptapDoc(prompt),
                allowTypingInterrupt: true,
              },
            ],
          },
          async (workflow) => {
            const sent = await deliver(request, {
              from: customerEmail,
              to: conversationReplyAddress(thread.id),
              subject: `Re: ${thread.subject}`,
              text: `Any news ${marker}?`,
            })
            expect(sent.status).toBe('ingested')

            await pollFor('the note written just before the rating step', async () =>
              (await messagesIn(thread.row.id)).find((m) => m.content === reached)
            )
            // The run reached the ask, asked nobody, and ended there rather
            // than waiting on an answer that cannot come.
            await expect
              .poll(async () => (await workflowRuns(workflow.id)).map((r) => r.state), {
                timeout: 20_000,
              })
              .toEqual(['done'])
            await new Promise((r) => setTimeout(r, 2_000))
            expect((await conversation(thread.row.id)).status).toBe('open')
            expect(await csatBlocks(thread.row.id)).toEqual([])
            expect(
              (await emailLogForConversation(thread.row.id)).filter(
                (r) => r.email_type === 'CsatRequestEmail'
              )
            ).toEqual([])
            expect(await mailsMatching({ to: customerEmail, body: prompt })).toEqual([])
          }
        )
      } finally {
        await admin.dispose()
      }
    }
  )

  test(
    'CUS-O-22 the close email carries rating links only while unrated and never asked',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, customerEmail, marker }) => {
      const admin = people.people.admin.email
      // Never rated, never asked: links.
      const fresh = await coldThread(request, customerEmail, marker)
      expect(
        await closeAndGetRatingLinks(playwright, baseURL!, admin, customerEmail, fresh.id)
      ).toHaveLength(5)

      // Already rated: the close email keeps its follow-up line but drops the faces.
      const ratedEmail = `rated-${customerEmail}`
      const rated = await coldThread(request, ratedEmail, `${marker}-rated`)
      await supportDb()`
        UPDATE conversations SET csat_rating = 5, csat_submitted_at = now() WHERE id = ${rated.row.id}`
      expect(
        await closeAndGetRatingLinks(playwright, baseURL!, admin, ratedEmail, rated.id)
      ).toEqual([])
      const ratedMail = await waitForMailMatching({ to: ratedEmail, body: RESOLVED })
      expect(mailText(ratedMail)).not.toContain('How did we do?')
      expect(mailText(ratedMail)).toContain('Not sorted? Just reply to this email')

      // A rating request email already went out on the thread: no links.
      const askedEmail = `asked-${customerEmail}`
      const asked = await coldThread(request, askedEmail, `${marker}-asked`)
      await supportDb()`
        INSERT INTO email_log (id, direction, email_type, provider, address, subject, status,
                               conversation_id)
        VALUES (${crypto.randomUUID()}, 'outbound', 'CsatRequestEmail', 'smtp', ${askedEmail},
                ${`Re: ${asked.subject}`}, 'sent', ${asked.row.id})`
      expect(
        await closeAndGetRatingLinks(playwright, baseURL!, admin, askedEmail, asked.id)
      ).toEqual([])
    }
  )
})

test.describe('the /csat landing page', () => {
  test(
    'CUS-O-23 a valid link shows the five ratings and records nothing on load',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
      const thread = await coldThread(request, customerEmail, marker)
      const links = await closeAndGetRatingLinks(
        playwright,
        baseURL!,
        people.people.admin.email,
        customerEmail,
        thread.id
      )
      await page.goto(tokenOnly(links[3]))
      await expectPicker(page, null)
      await expect(page.getByRole('button', { name: 'Send rating' })).toBeDisabled()
      // As a prefetching mail scanner would: load it twice. Nothing is recorded.
      await page.reload()
      await expectPicker(page, null)
      const row = await conversation(thread.row.id)
      expect(row.csat_rating).toBeNull()
      expect(row.csat_submitted_at).toBeNull()
      expect(await csatEvents(thread.id, 'conversation.csat_submitted')).toEqual([])
    }
  )

  test(
    'CUS-O-23 an emailed rating link opens with its rating selected and records nothing',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
      const thread = await coldThread(request, customerEmail, marker)
      const links = await closeAndGetRatingLinks(
        playwright,
        baseURL!,
        people.people.admin.email,
        customerEmail,
        thread.id
      )
      await page.goto(new URL(links[3]).pathname + new URL(links[3]).search)
      await expectPicker(page, 4)
      // Give a prefetching mail scanner every chance: nothing is recorded.
      await page.reload()
      await expectPicker(page, 4)
      const row = await conversation(thread.row.id)
      expect(row.csat_rating).toBeNull()
      expect(row.csat_submitted_at).toBeNull()
      expect(await csatEvents(thread.id, 'conversation.csat_submitted')).toEqual([])
    }
  )

  test(
    'CUS-O-24 sending a rating from the close email records it',
    { tag: '@smoke' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
      const thread = await coldThread(request, customerEmail, marker)
      const links = await closeAndGetRatingLinks(
        playwright,
        baseURL!,
        people.people.admin.email,
        customerEmail,
        thread.id
      )
      await page.goto(tokenOnly(links[3]))
      await rateOnPage(page, 4)
      await expect(page.getByText('You rated this conversation 🙂 Good.')).toBeVisible()
      await expect(page.getByLabel('Anything to add? (optional)')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Send comment' })).toBeVisible()

      const row = await waitForConversation(thread.row.id, 'the rating', (r) => r.csat_rating === 4)
      expect(row.csat_submitted_at).not.toBeNull()
      const notes = (await messagesIn(thread.row.id)).filter((m) => m.sender_type === 'system')
      expect(notes.map((m) => [m.content, m.is_internal])).toContainEqual([
        'The customer rated this conversation Good (4 out of 5)',
        true,
      ])
      const [submitted] = await pollFor('csat_submitted', async () => {
        const rows = await csatEvents(thread.id, 'conversation.csat_submitted')
        return rows.length ? rows : null
      })
      expect(submitted.payload).toMatchObject({ rating: 4 })
    }
  )

  test(
    'CUS-O-25 a comment after rating is saved once, announced once, and shown again',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
      const thread = await coldThread(request, customerEmail, marker)
      const links = await closeAndGetRatingLinks(
        playwright,
        baseURL!,
        people.people.admin.email,
        customerEmail,
        thread.id
      )
      const link = tokenOnly(links[4])
      await page.goto(link)
      await rateOnPage(page, 5)
      await page.getByLabel('Anything to add? (optional)').fill('  Quick and kind  ')
      await page.getByRole('button', { name: 'Send comment' }).click()
      await expect(page.getByText('Thanks, your comment has been added.')).toBeVisible()
      await waitForConversation(
        thread.row.id,
        'the comment',
        (r) => r.csat_comment === 'Quick and kind'
      )
      await expect
        .poll(async () => (await csatEvents(thread.id, 'conversation.csat_comment_added')).length)
        .toBe(1)

      // The same link again opens on the thank-you view with the comment.
      await page.goto(link)
      await expect(page.getByRole('heading', { name: 'Thanks for your rating' })).toBeVisible()
      await expect(page.getByText('Quick and kind')).toBeVisible()
      const row = await conversation(thread.row.id)
      expect(row.csat_rating).toBe(5)
      expect(await csatEvents(thread.id, 'conversation.csat_comment_added')).toHaveLength(1)
      expect(await csatEvents(thread.id, 'conversation.csat_submitted')).toHaveLength(1)
    }
  )

  test(
    'CUS-O-26 another rating from the same email changes the rating, announced once',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
      const thread = await coldThread(request, customerEmail, marker)
      const links = await closeAndGetRatingLinks(
        playwright,
        baseURL!,
        people.people.admin.email,
        customerEmail,
        thread.id
      )
      await page.goto(tokenOnly(links[1]))
      await rateOnPage(page, 2)
      await waitForConversation(thread.row.id, 'first rating', (r) => r.csat_rating === 2)

      await page.goto(links[4])
      await expect(page.getByText('You rated this 🙁 Bad earlier.', { exact: false })).toBeVisible()
      await expectPicker(page, 5)
      await rateOnPage(page, 5)
      const row = await waitForConversation(thread.row.id, 'changed', (r) => r.csat_rating === 5)
      expect(row.csat_rating).toBe(5)
      // The public event stays once per survey; the team sees the change.
      expect(await csatEvents(thread.id, 'conversation.csat_submitted')).toHaveLength(1)
      const notes = (await messagesIn(thread.row.id)).filter((m) =>
        m.content.startsWith('The customer')
      )
      expect(notes.map((m) => m.content)).toEqual([
        'The customer rated this conversation Bad (2 out of 5)',
        'The customer changed their rating from Bad to Great (5 out of 5)',
      ])
    }
  )

  test(
    'CUS-O-27 missing, tampered, expired and out-of-range links show their states',
    { tag: '@core' },
    async ({ request, page, playwright, baseURL, people, customerEmail, marker }) => {
      const thread = await coldThread(request, customerEmail, marker)
      const visitor = principalTypeId(thread.row.visitor_principal_id)
      // A rating is only taken once the conversation is closed: close it so
      // the valid link below records.
      const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
      await setConversationStatus(api, thread.id, 'closed')
      await api.dispose()

      await page.goto('/csat')
      await expect(page.getByText('This link is incomplete')).toBeVisible()
      await expect(page.getByText('Open the rating link from your email again.')).toBeVisible()

      const valid = mintCsatToken(thread.id, visitor)
      const tampered = valid.slice(0, -2) + (valid.endsWith('AA') ? 'BB' : 'AA')
      await page.goto(csatPath(tampered))
      await expect(page.getByText('This link has expired')).toBeVisible()
      await expect(
        page.getByText('If there is anything else, reply to the email and we will pick it up.')
      ).toBeVisible()

      const expired = mintCsatToken(thread.id, visitor, -1_000)
      await page.goto(csatPath(expired))
      await expect(page.getByText('This link has expired')).toBeVisible()

      for (const rating of ['abc']) {
        await page.goto(csatPath(valid, rating))
        await expectPicker(page, null)
      }
      await rateOnPage(page, 3)
      await waitForConversation(thread.row.id, 'the rating', (r) => r.csat_rating === 3)
    }
  )

  test(
    'CUS-O-27 an out-of-range numeric rating still opens the page with nothing preselected',
    { tag: '@core' },
    async ({ request, page, playwright, baseURL, people, customerEmail, marker }) => {
      const thread = await coldThread(request, customerEmail, marker)
      const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
      await setConversationStatus(api, thread.id, 'closed')
      await api.dispose()
      const valid = mintCsatToken(thread.id, principalTypeId(thread.row.visitor_principal_id))
      await page.goto(csatPath(valid, 9))
      await expectPicker(page, null)
    }
  )
})

test.describe('in-thread rating', () => {
  test(
    'CUS-O-29 rating a resolved ticket in the thread records it and reopens nothing',
    { tag: '@core' },
    async ({ browser, playwright, baseURL, people, customerEmail, marker }) => {
      await enableSupportTickets()
      const identity = { id: marker, email: customerEmail, name: 'Tess Ticket' }
      // The widget creates the customer on first identify.
      let context = await browser.newContext()
      await openWidgetAs(await context.newPage(), identity)
      await context.close()
      const principalUuid = await principalForUserEmail(customerEmail)

      const api = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
      const ticket = await createCustomerTicket(
        api,
        principalTypeId(principalUuid),
        `Rate ticket ${marker}`
      )
      await setTicketStatus(api, ticket.id, await ticketStatusId('Resolved'))
      await api.dispose()
      const [pair] = await supportDb()<{ conversation_id: string }[]>`
        SELECT conversation_id FROM ticket_conversations WHERE ticket_id = ${uuidOf(ticket.id)}`
      const pairId = conversationTypeId(pair.conversation_id)
      // Closed by a teammate (the thread records the close), then the ask.
      const closer = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
      await setConversationStatus(closer, pairId, 'closed')
      await closer.dispose()
      await waitForConversation(pair.conversation_id, 'closed', (r) => r.status === 'closed')
      // A rating block in the thread with no workflow run waiting on it.
      const block = {
        v: 1,
        runId: `no-run-${marker}`,
        nodeId: 'csat',
        waiting: true,
        kind: 'csat',
        allowTypingInterrupt: false,
      }
      await supportDb()`
        INSERT INTO conversation_messages
          (id, conversation_id, principal_id, sender_type, content, is_internal, metadata, created_at)
        VALUES (${toUuid(generateId('conversation_msg'))}, ${pair.conversation_id},
                ${uuidOf(people.people.admin.principalId)}, 'agent', ${`Rate us ${marker}`}, false,
                ${supportDb().json({ block } as never)}, now())`
      await supportDb()`UPDATE conversations SET last_message_preview = ${`Rate us ${marker}`},
                        last_message_at = now() WHERE id = ${pair.conversation_id}`

      context = await browser.newContext()
      const widget = await openWidgetAs(await context.newPage(), identity)
      await widget.getByRole('button', { name: /^(?:\d+ unread )?Messages$/ }).click()
      await widget.getByText(`Rate us ${marker}`).first().click()
      await widget.getByRole('button', { name: '5 of 5' }).click()
      await expect(widget.getByText(/thanks/i).first()).toBeVisible({ timeout: 10_000 })
      await context.close()

      const row = await waitForConversation(
        pair.conversation_id,
        'the rating',
        (r) => r.csat_rating === 5
      )
      expect(row.status).toBe('closed')
      await expect
        .poll(async () => (await csatEvents(pairId, 'conversation.csat_submitted')).length)
        .toBe(1)
      // The visitor's answer is announced as a block reply of kind csat.
      await expect
        .poll(async () =>
          (await eventsFor(pairId)).some(
            (e) =>
              e.type === 'message.created' &&
              (e.payload as { message?: { blockReplyKind?: string } }).message?.blockReplyKind ===
                'csat'
          )
        )
        .toBe(true)
      // Give the queued reopen hook its chance, then: still resolved.
      await new Promise((r) => setTimeout(r, 3_000))
      const [t] = await supportDb()<{ category: string }[]>`
        SELECT s.category FROM tickets t JOIN ticket_statuses s ON s.id = t.status_id
        WHERE t.id = ${uuidOf(ticket.id)}`
      expect(t.category).toBe('closed')
      expect((await conversation(pair.conversation_id)).status).toBe('closed')
    }
  )
})
