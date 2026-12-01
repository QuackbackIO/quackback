/**
 * Rating by email, end to end (journeys EML-CSAT-1..9): the five worded
 * rating links in the closing message and the rating request, the /csat page
 * they open, its thank-you and comment, changing a rating, the expired, used
 * and reopened states, link scanners, and what the team sees afterwards.
 *
 * Oracles: the delivered message in Mailpit, the conversation row
 * (csat_rating / csat_comment), the events the app recorded, the thread's
 * internal notes, and the inbox as a teammate sees it.
 */
import type { APIRequestContext, Page, Playwright } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { conversationReplyAddress } from '../../support/inbound-email'
import { linksIn, type MailpitMessage } from '../../support/mailpit'
import { apiAs as sessionApiAs, withLiveWorkflow } from '../../support/sla-csat'
import { ratingLinks } from '../../product/email-brand'
import {
  apiAs,
  conversation,
  conversationForMessage,
  conversationTypeId,
  deliver,
  eventsFor,
  mailText,
  messagesIn,
  mintCsatToken,
  personalKeyFor,
  principalTypeId,
  seedCustomer,
  sendColdMail,
  setConversationStatus,
  tiptapDoc,
  waitForConversation,
  waitForMailMatching,
} from '../../support/email-journeys'

const WORDS = ['Very bad', 'Bad', 'Okay', 'Good', 'Great']
const RESOLVED = 'marked this conversation as resolved'

/** A cold email from `from` and the email conversation it opened. */
async function coldThread(request: APIRequestContext, from: string, marker: string) {
  const subject = `Rate us ${marker}`
  const sent = await sendColdMail(request, { from, subject, text: `Help please ${marker}` })
  expect(sent.http).toBe(200)
  const row = await conversationForMessage(sent.messageId)
  return { subject, row, id: conversationTypeId(row.id) }
}

/** Close the conversation as the admin and return the closing message. */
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

/** The rating links of a message, rating 1 first, as same-origin paths. */
function ratingPaths(mail: MailpitMessage): string[] {
  return linksIn(mail)
    .filter((href) => href.includes('/csat?token='))
    .map((href) => {
      const url = new URL(href)
      return url.pathname + url.search
    })
}

function choice(page: Page, rating: number) {
  return page.getByRole('radio', { name: WORDS[rating - 1], exact: true })
}

async function send(page: Page) {
  await page.getByRole('button', { name: /^(Send|Update) rating$/ }).click()
  await expect(page.getByRole('heading', { name: 'Thanks for your rating' })).toBeVisible()
}

async function csatEvents(conversationId: string, type: string) {
  return (await eventsFor(conversationId)).filter((e) => e.type === type)
}

/** The cell height of each rating link in a message's HTML. */
function tileHeights(html: string): number[] {
  return [...html.matchAll(/<td\b([^>]*)>\s*(?:<div>)?\s*<a\b[^>]*href="[^"]*\/csat\?token=/g)].map(
    (m) => Number(m[1].match(/\bheight="(\d+)"/)?.[1] ?? 0)
  )
}

test.describe('rating links in the email', () => {
  test(
    'EML-CSAT-1 the closing message carries five worded rating links, each a tile big enough to tap',
    { tag: '@nightly' },
    async ({ request, playwright, baseURL, people, customerEmail, marker }) => {
      const thread = await coldThread(request, customerEmail, marker)
      const mail = await closeAndGetMail(
        playwright,
        baseURL!,
        people.people.admin.email,
        customerEmail,
        thread.id
      )
      expect(ratingLinks(mail.HTML)).toEqual(
        WORDS.map((words, i) => ({ rating: String(i + 1), words }))
      )
      for (const height of tileHeights(mail.HTML)) expect(height).toBeGreaterThanOrEqual(44)
      expect(tileHeights(mail.HTML)).toHaveLength(5)
      // The words read in order, each after its face.
      expect(mailText(mail)).toContain('😞 Very bad 🙁 Bad 😐 Okay 🙂 Good 😄 Great')
    }
  )
})

test.describe('the rating page', () => {
  test(
    'EML-CSAT-2 a rating link opens with its rating chosen, and one press records exactly that rating',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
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
      await page.goto(links[3])
      await expect(page.getByRole('heading', { name: 'How did we do?' })).toBeVisible()
      await expect(choice(page, 4)).toBeChecked()
      // Opening the page recorded nothing, once its script has loaded and run
      // (a check before then could pass on a page that writes on load).
      await page.waitForLoadState('networkidle')
      expect((await conversation(thread.row.id)).csat_rating).toBeNull()

      await send(page)
      await expect(page.getByText('You rated this conversation 🙂 Good.')).toBeVisible()
      const row = await waitForConversation(thread.row.id, 'rated', (r) => r.csat_rating === 4)
      expect(row.csat_comment).toBeNull()
      await expect
        .poll(async () => (await csatEvents(thread.id, 'conversation.csat_submitted')).length)
        .toBe(1)
    }
  )

  test(
    'EML-CSAT-3 a comment after rating is saved, and the team sees the rating word and the comment',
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
      await page.goto(links[1])
      await send(page)
      const comment = `The fix did not stick ${marker}`
      await page.getByLabel('Anything to add? (optional)').fill(comment)
      await page.getByRole('button', { name: 'Send comment' }).click()
      await expect(page.getByText('Thanks, your comment has been added.')).toBeVisible()
      await expect(page.getByText(comment)).toBeVisible()
      await waitForConversation(thread.row.id, 'commented', (r) => r.csat_comment === comment)

      // The team: internal notes in the thread, and the rating in the details.
      const notes = (await messagesIn(thread.row.id))
        .filter((m) => m.sender_type === 'system')
        .map((m) => [m.content, m.is_internal])
      expect(notes).toContainEqual(['The customer rated this conversation Bad (2 out of 5)', true])
      expect(notes).toContainEqual([`The customer commented: "${comment}"`, true])

      const admin = await asPerson('admin')
      // The details panel sits beside the thread from 1680px wide.
      await admin.setViewportSize({ width: 1800, height: 1000 })
      await admin.goto(`/admin/inbox?i=${thread.id}`)
      await expect(
        admin.getByText('The customer rated this conversation Bad (2 out of 5)')
      ).toBeVisible()
      await expect(admin.getByText(`The customer commented: "${comment}"`)).toBeVisible()
      await expect(admin.getByText('2/5')).toBeVisible()
      await expect(admin.getByRole('blockquote').filter({ hasText: comment })).toBeVisible()
    }
  )

  test(
    'EML-CSAT-4 another rating from the same email changes the rating, and the team sees the change',
    { tag: '@nightly' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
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
      await page.goto(links[3])
      await send(page)
      await waitForConversation(thread.row.id, 'rated', (r) => r.csat_rating === 4)

      // A second link from the same email: the page says what is on file.
      await page.goto(links[0])
      await expect(
        page.getByText('You rated this 🙂 Good earlier.', { exact: false })
      ).toBeVisible()
      await expect(choice(page, 1)).toBeChecked()
      await expect(page.getByRole('button', { name: 'Update rating' })).toBeVisible()
      await send(page)
      await waitForConversation(thread.row.id, 'changed', (r) => r.csat_rating === 1)

      // And from the thank-you view, change it again.
      await page.getByRole('button', { name: 'Change your rating' }).click()
      await choice(page, 3).check({ force: true })
      await send(page)
      await waitForConversation(thread.row.id, 'changed again', (r) => r.csat_rating === 3)

      expect(await csatEvents(thread.id, 'conversation.csat_submitted')).toHaveLength(1)
      const notes = (await messagesIn(thread.row.id))
        .map((m) => m.content)
        .filter((c) => c.startsWith('The customer'))
      expect(notes).toEqual([
        'The customer rated this conversation Good (4 out of 5)',
        'The customer changed their rating from Good to Very bad (1 out of 5)',
        'The customer changed their rating from Very bad to Okay (3 out of 5)',
      ])
    }
  )

  test(
    'EML-CSAT-5 expired, incomplete and already used links show friendly states and record nothing',
    { tag: '@nightly' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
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
      const visitor = principalTypeId(thread.row.visitor_principal_id)

      const expired = mintCsatToken(thread.id, visitor, -60_000)
      await page.goto(`/csat?token=${encodeURIComponent(expired)}&rating=5`)
      await expect(page.getByRole('heading', { name: 'This link has expired' })).toBeVisible()
      await expect(
        page.getByText('If there is anything else, reply to the email and we will pick it up.')
      ).toBeVisible()
      await expect(page.getByRole('radio')).toHaveCount(0)

      await page.goto('/csat?rating=5')
      await expect(page.getByRole('heading', { name: 'This link is incomplete' })).toBeVisible()

      // Used: rated, then the same link again opens on the thank-you view.
      await page.goto(links[4])
      await send(page)
      await waitForConversation(thread.row.id, 'rated', (r) => r.csat_rating === 5)
      await page.goto(links[4])
      await expect(page.getByRole('heading', { name: 'Thanks for your rating' })).toBeVisible()
      await expect(page.getByText('You rated this conversation 😄 Great.')).toBeVisible()
      expect(await csatEvents(thread.id, 'conversation.csat_submitted')).toHaveLength(1)
      expect((await conversation(thread.row.id)).csat_rating).toBe(5)
    }
  )

  test(
    'EML-CSAT-6 link scanners (a bare GET, a HEAD and a full page load) never record a rating',
    { tag: '@core' },
    async ({ request, playwright, baseURL, people, browser, customerEmail, marker }) => {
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
      for (const link of links) {
        // A scanner without a browser: plain GET and HEAD, following redirects.
        expect((await request.get(link)).status()).toBe(200)
        expect((await request.head(link)).status()).toBeLessThan(500)
      }
      // A scanner that renders the page and runs its scripts.
      const context = await browser.newContext()
      const scanner = await context.newPage()
      for (const link of links) {
        await scanner.goto(link)
        await expect(scanner.getByRole('heading', { name: 'How did we do?' })).toBeVisible()
        await scanner.waitForLoadState('networkidle')
      }
      await context.close()

      const row = await conversation(thread.row.id)
      expect(row.csat_rating).toBeNull()
      expect(row.csat_submitted_at).toBeNull()
      expect(await csatEvents(thread.id, 'conversation.csat_submitted')).toEqual([])
    }
  )

  test(
    'EML-CSAT-7 a conversation reopened after the email says so as the page opens',
    { tag: '@nightly' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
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
      await deliver(request, {
        from: customerEmail,
        to: conversationReplyAddress(thread.id),
        subject: `Re: ${thread.subject}`,
        text: `Still broken ${marker}`,
      })
      await waitForConversation(thread.row.id, 'reopened', (r) => r.status === 'open')
      await page.goto(links[4])
      await expect(
        page.getByRole('heading', { name: 'This conversation is open again' })
      ).toBeVisible()
      await expect(page.getByRole('button', { name: 'Send rating' })).toHaveCount(0)
      expect((await conversation(thread.row.id)).csat_rating).toBeNull()
    }
  )
})

test(
  'EML-CSAT-9 pressing Send with scripts off comes back to the same link and records nothing',
  { tag: '@nightly' },
  async ({ request, playwright, baseURL, people, browser, customerEmail, marker }) => {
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
    const token = new URL(links[3]!, baseURL).searchParams.get('token')
    // As a press before the page's script has loaded: a plain form submit.
    const context = await browser.newContext({ javaScriptEnabled: false })
    const page = await context.newPage()
    await page.goto(links[3]!)
    await expect(choice(page, 4)).toBeChecked()
    await page.getByRole('button', { name: 'Send rating' }).click()
    await page.waitForLoadState('load')

    const landed = new URL(page.url())
    expect(landed.pathname).toBe('/csat')
    expect(landed.searchParams.get('token')).toBe(token)
    expect(landed.searchParams.get('rating')).toBe('4')
    await expect(page.getByRole('heading', { name: 'How did we do?' })).toBeVisible()
    await expect(page.getByText('This link is incomplete')).toHaveCount(0)
    await context.close()
    expect((await conversation(thread.row.id)).csat_rating).toBeNull()
  }
)

test.describe('the rating request email', () => {
  test(
    'EML-CSAT-8 the workflow rating request has the same worded links, and its link records the same way',
    { tag: '@nightly' },
    async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
      test.setTimeout(90_000)
      await seedCustomer(customerEmail, 'Rita Request')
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
          async () => {
            await setConversationStatus(api, thread.id, 'closed')
            const mail = await waitForMailMatching({ to: customerEmail, body: prompt })
            expect(ratingLinks(mail.HTML)).toEqual(
              WORDS.map((words, i) => ({ rating: String(i + 1), words }))
            )
            expect(tileHeights(mail.HTML).every((h) => h >= 44)).toBe(true)
            const text = mailText(mail)
            expect(text).toContain('Pick the one that fits. You can add a comment next.')
            expect(text).not.toContain('Click a face')

            await page.goto(ratingPaths(mail)[2])
            await expect(choice(page, 3)).toBeChecked()
            await send(page)
            await waitForConversation(thread.row.id, 'rated', (r) => r.csat_rating === 3)
          }
        )
      } finally {
        await Promise.all([admin.dispose(), api.dispose()])
      }
    }
  )
})
