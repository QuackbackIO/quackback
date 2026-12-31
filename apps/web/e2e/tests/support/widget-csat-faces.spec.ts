/**
 * The Messenger rates with the same faces and words as the rating emails and
 * the rating page (journeys EML-CSAT-16, EML-CSAT-17): the end-of-thread
 * prompt and a workflow's rating block both show the five faces, each named
 * by its word, low to high, and a tap records that rating.
 *
 * Shown on the portal's support page, which renders the same thread as the
 * widget. The customer is fresh per test, and the workflow is scoped to them.
 */
import type { Page } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import {
  apiAs,
  fnOk,
  seedPerson,
  startPortalConversation,
  textDoc,
  waitForRating,
  withLiveWorkflow,
} from '../../support/sla-csat'

const FACES = ['😞', '🙁', '😐', '🙂', '😄']
const WORDS = ['Very bad', 'Bad', 'Okay', 'Good', 'Great']

/** The rating buttons on the page, as the customer reads them, in order. */
async function ratingButtons(page: Page): Promise<string[]> {
  const names: string[] = []
  for (const word of WORDS) {
    const button = page.getByRole('button', { name: word, exact: true })
    await expect(button).toBeVisible({ timeout: 20_000 })
    names.push((await button.textContent()) ?? '')
  }
  return names
}

test.describe('the Messenger rating faces', () => {
  test(
    'EML-CSAT-16 the end-of-thread prompt shows the five faces with their words, and a tap records that rating',
    { tag: '@core' },
    async ({ browser, playwright, marker }) => {
      test.setTimeout(90_000)
      const admin = await apiAs(playwright, 'admin')
      const customer = await seedPerson(marker, 'customer')
      const customerApi = await apiAs(playwright, customer)
      const conversation = await startPortalConversation(customerApi, customer, `Q ${marker}`)
      await fnOk(admin, 'sendAgentMessageFn', {
        conversationId: conversation.id,
        content: `Answer ${marker}`,
      })
      await fnOk(admin, 'setConversationStatusFn', {
        conversationId: conversation.id,
        status: 'closed',
      })

      const context = await browser.newContext({ storageState: customer.statePath })
      const portal = await context.newPage()
      await portal.goto(`/support/${conversation.id}`)
      await expect(portal.getByText('How was your conversation?')).toBeVisible({
        timeout: 20_000,
      })
      expect(await ratingButtons(portal)).toEqual(FACES.map((face, i) => `${face}${WORDS[i]}`))
      await expect(portal.getByText('★')).toHaveCount(0)

      // "Bad", not "Very bad": each face is its own word.
      await portal.getByRole('button', { name: 'Bad', exact: true }).click()
      expect((await waitForRating(conversation.uuid)).csat_rating).toBe(2)
      await expect(portal.getByText('Thanks! Anything we could improve?')).toBeVisible()
      await context.close()
      await Promise.all([admin.dispose(), customerApi.dispose()])
    }
  )

  test(
    'EML-CSAT-17 a workflow rating block shows the same faces and words, and a tap records that rating',
    { tag: '@nightly' },
    async ({ browser, playwright, marker }) => {
      test.setTimeout(90_000)
      const admin = await apiAs(playwright, 'admin')
      const customer = await seedPerson(marker, 'customer')
      const customerApi = await apiAs(playwright, customer)
      const conversation = await startPortalConversation(customerApi, customer, `Q ${marker}`)
      await fnOk(admin, 'sendAgentMessageFn', {
        conversationId: conversation.id,
        content: `Answer ${marker}`,
      })
      await withLiveWorkflow(
        admin,
        {
          name: `Ask ${marker}`,
          class: 'customer_facing',
          triggerType: 'conversation.status_changed',
          onlyFor: customer.email,
          alsoWhen: [{ field: 'conversation.status', op: 'eq', value: 'closed' }],
          steps: [
            {
              id: 'csat',
              type: 'request_csat',
              body: textDoc(`How did we do ${marker}?`),
              allowTypingInterrupt: false,
            },
          ],
        },
        async () => {
          await fnOk(admin, 'setConversationStatusFn', {
            conversationId: conversation.id,
            status: 'closed',
          })
          const context = await browser.newContext({ storageState: customer.statePath })
          const portal = await context.newPage()
          await portal.goto(`/support/${conversation.id}`)
          await expect(portal.getByText(`How did we do ${marker}?`)).toBeVisible({
            timeout: 20_000,
          })
          expect(await ratingButtons(portal)).toEqual(FACES.map((face, i) => `${face}${WORDS[i]}`))
          // The block is the ask: no second row of faces from the prompt.
          await expect(portal.getByRole('button', { name: 'Okay', exact: true })).toHaveCount(1)
          await portal.getByRole('button', { name: 'Okay', exact: true }).click()
          expect((await waitForRating(conversation.uuid)).csat_rating).toBe(3)
          await context.close()
        }
      )
      await Promise.all([admin.dispose(), customerApi.dispose()])
    }
  )
})
