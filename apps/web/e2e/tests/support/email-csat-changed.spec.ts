/**
 * A changed rating, end to end (journeys EML-CSAT-10..12): changing a rating
 * from the emailed link raises conversation.csat_changed for webhooks and
 * workflows, the first rating stays the only csat_submitted, sending the
 * same rating again raises nothing, and a teammate with the conversation open
 * sees the new rating without reloading.
 *
 * Oracles: the delivered message in Mailpit (the rating links), the webhook
 * sink, the events the app recorded, workflow runs, and the inbox as a
 * teammate sees it.
 */
import type { APIRequestContext, Page, Playwright } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { waitForHydration } from '../../utils/helpers'
import { linksIn, type MailpitMessage } from '../../support/mailpit'
import { sink } from '../../support/webhook-sink-client'
import {
  apiAs as sessionApiAs,
  restAs,
  withLiveWorkflow,
  workflowRuns,
} from '../../support/sla-csat'
import {
  apiAs,
  conversationForMessage,
  conversationTypeId,
  eventsFor,
  messagesIn,
  personalKeyFor,
  seedCustomer,
  sendColdMail,
  setConversationStatus,
  waitForConversation,
  waitForMailMatching,
} from '../../support/email-journeys'

const WORDS = ['Very bad', 'Bad', 'Okay', 'Good', 'Great']
const RESOLVED = 'marked this conversation as resolved'

async function coldThread(request: APIRequestContext, from: string, marker: string) {
  const subject = `Rate us ${marker}`
  const sent = await sendColdMail(request, { from, subject, text: `Help please ${marker}` })
  expect(sent.http).toBe(200)
  const row = await conversationForMessage(sent.messageId)
  return { subject, row, id: conversationTypeId(row.id) }
}

async function closeAndGetMail(
  playwright: Playwright,
  baseURL: string,
  adminEmail: string,
  customerEmail: string,
  conversationId: string
): Promise<MailpitMessage> {
  const api = await apiAs(playwright, baseURL, personalKeyFor(adminEmail))
  await setConversationStatus(api, conversationId, 'closed')
  await api.dispose()
  return waitForMailMatching({ to: customerEmail, body: RESOLVED })
}

function ratingPaths(mail: MailpitMessage): string[] {
  return linksIn(mail)
    .filter((href) => href.includes('/csat?token='))
    .map((href) => {
      const url = new URL(href)
      return url.pathname + url.search
    })
}

/** Open a rating link and send the rating it carries. */
async function rateFrom(page: Page, path: string) {
  // A fresh load each time, as opening the link from the email again would be.
  await page.goto('about:blank')
  await page.goto(path)
  const sendButton = page.getByRole('button', { name: /^(Send|Update) rating$/ })
  await waitForHydration(sendButton)
  await sendButton.click()
  await expect(page.getByRole('heading', { name: 'Thanks for your rating' })).toBeVisible()
}

async function csatEvents(conversationId: string, type: string) {
  return (await eventsFor(conversationId)).filter((e) => e.type === type)
}

test.describe('a changed rating', () => {
  test(
    'EML-CSAT-10 a change from the email fires csat_changed with the old rating; the same rating again fires nothing',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
      test.setTimeout(90_000)
      const rest = await restAs(playwright)
      const hook = await rest.post('/api/v1/webhooks', {
        data: {
          url: sink.url(marker),
          events: ['conversation.csat_submitted', 'conversation.csat_changed'],
        },
      })
      expect(hook.status(), await hook.text()).toBe(201)
      const { data: webhook } = (await hook.json()) as { data: { id: string } }
      try {
        const thread = await coldThread(request, customerEmail, marker)
        const links = ratingPaths(
          await closeAndGetMail(
            playwright,
            baseURL!,
            people.people.admin.email,
            customerEmail,
            thread.id
          )
        )
        await rateFrom(page, links[3])
        await waitForConversation(thread.row.id, 'rated', (r) => r.csat_rating === 4)
        // The first rating is a submission, never a change.
        await expect
          .poll(async () => (await csatEvents(thread.id, 'conversation.csat_submitted')).length)
          .toBe(1)
        expect(await csatEvents(thread.id, 'conversation.csat_changed')).toEqual([])

        await rateFrom(page, links[0])
        await waitForConversation(thread.row.id, 'changed', (r) => r.csat_rating === 1)
        const deliveries = await sink.waitForDeliveries(marker, {
          count: 2,
          where: (d) => d.body.includes(thread.id),
        })
        const changed = deliveries.filter(
          (d) => d.headers['x-quackback-event'] === 'conversation.csat_changed'
        )
        expect(changed).toHaveLength(1)
        const body = JSON.parse(changed[0].body) as { data: Record<string, unknown> }
        expect(body.data).toMatchObject({ rating: 1, previousRating: 4 })
        expect(typeof body.data.submittedAt).toBe('string')
        expect(typeof body.data.changedAt).toBe('string')

        // The same rating again: nothing changed, nothing fires. The link
        // for the rating on file opens on the thank-you, so choose it again.
        await page.goto('about:blank')
        await page.goto(links[0])
        const changeButton = page.getByRole('button', { name: 'Change your rating' })
        await waitForHydration(changeButton)
        await changeButton.click()
        await page.getByRole('radio', { name: WORDS[0], exact: true }).check({ force: true })
        await page.getByRole('button', { name: 'Update rating' }).click()
        await expect(page.getByRole('heading', { name: 'Thanks for your rating' })).toBeVisible()
        await new Promise((r) => setTimeout(r, 2_000))
        expect(await csatEvents(thread.id, 'conversation.csat_changed')).toHaveLength(1)
        expect(await csatEvents(thread.id, 'conversation.csat_submitted')).toHaveLength(1)
        const all = await sink.deliveries(marker)
        expect(
          all.filter(
            (d) =>
              d.headers['x-quackback-event'] === 'conversation.csat_changed' &&
              d.body.includes(thread.id)
          )
        ).toHaveLength(1)
      } finally {
        await rest.delete(`/api/v1/webhooks/${webhook.id}`)
        await rest.dispose()
      }
    }
  )

  test(
    'EML-CSAT-11 a workflow on a changed rating runs on the change, not on the first rating',
    { tag: '@nightly' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
      test.setTimeout(90_000)
      await seedCustomer(customerEmail, 'Cora Change')
      const admin = await sessionApiAs(playwright, 'admin')
      const noted = `Rating changed ${marker}`
      try {
        await withLiveWorkflow(
          admin,
          {
            name: `Changed ${marker}`,
            triggerType: 'conversation.csat_changed',
            onlyFor: customerEmail,
            steps: [{ id: 'note', type: 'action', action: { type: 'add_note', body: noted } }],
          },
          async (workflow) => {
            const thread = await coldThread(request, customerEmail, marker)
            const links = ratingPaths(
              await closeAndGetMail(
                playwright,
                baseURL!,
                people.people.admin.email,
                customerEmail,
                thread.id
              )
            )
            await rateFrom(page, links[4])
            await waitForConversation(thread.row.id, 'rated', (r) => r.csat_rating === 5)
            await expect
              .poll(async () => (await csatEvents(thread.id, 'conversation.csat_submitted')).length)
              .toBe(1)
            await new Promise((r) => setTimeout(r, 2_000))
            const mine = async () =>
              (await workflowRuns(workflow.id)).filter((r) => r.conversation_id === thread.row.id)
            expect(await mine()).toEqual([])

            await rateFrom(page, links[1])
            await expect.poll(async () => (await mine()).length, { timeout: 20_000 }).toBe(1)
            await expect
              .poll(async () =>
                (await messagesIn(thread.row.id)).filter((m) => m.content === noted)
              )
              .toHaveLength(1)
          }
        )
      } finally {
        await admin.dispose()
      }
    }
  )

  test(
    'EML-CSAT-12 a teammate with the conversation open sees the changed rating without reloading',
    { tag: '@nightly' },
    async ({ request, playwright, baseURL, people, page, asPerson, customerEmail, marker }) => {
      const thread = await coldThread(request, customerEmail, marker)
      const links = ratingPaths(
        await closeAndGetMail(
          playwright,
          baseURL!,
          people.people.admin.email,
          customerEmail,
          thread.id
        )
      )
      await rateFrom(page, links[3])
      await waitForConversation(thread.row.id, 'rated', (r) => r.csat_rating === 4)

      const admin = await asPerson('admin')
      // The details panel sits beside the thread from 1680px wide.
      await admin.setViewportSize({ width: 1800, height: 1000 })
      // The inbox's live stream, to know when it is up.
      const streams: string[] = []
      admin.on('response', (res) => {
        if (res.url().includes('/api/chat/stream') && res.status() === 200) streams.push(res.url())
      })
      await admin.goto(`/admin/inbox?i=${thread.id}`)
      await expect(admin.getByText('4/5')).toBeVisible()
      // Change only once the thread's live stream is open, so the change is
      // seen live rather than raced against the subscription.
      await expect
        .poll(() => streams.some((url) => url.includes('scope=inbox')), { timeout: 20_000 })
        .toBe(true)

      await rateFrom(page, links[1])
      await expect(
        admin.getByText(`The customer changed their rating from ${WORDS[3]} to ${WORDS[1]}`, {
          exact: false,
        })
      ).toBeVisible()
      await expect(admin.getByText('2/5')).toBeVisible()
    }
  )
})
