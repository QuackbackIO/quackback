/**
 * A workflow's rating request email (journey EML-CSAT-15). One ask per close:
 * the close email's rating links usually ask first, and then a workflow's
 * rating step on the same close asks nobody (EML-CSAT-13, CUS-O-21). With the
 * closing message switched off the close email never goes out, so it never
 * asks, and the workflow's rating step asks instead: by a block in the thread
 * and by email, with the same worded links, which record the same way.
 *
 * Replaces CSAT-11, WFL-52 and EML-CSAT-8, which watched the workflow's email
 * on a close that now asks by the close email.
 *
 * A switch is workspace-wide: the test runs in the support-isolated job and
 * puts every switch back in `finally`. The customer is fresh, so every email
 * found by their address is this test's own.
 */
import { test, expect } from '../../support/fixtures'
import { waitForHydration } from '../../utils/helpers'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { linksIn, waitForEmailLog } from '../../support/mailpit'
import { supportEnv } from '../../support/env'
import { apiAs as sessionApiAs, withLiveWorkflow, workflowRuns } from '../../support/sla-csat'
import { ratingLinks } from '../../product/email-brand'
import {
  apiAs,
  conversationForMessage,
  conversationTypeId,
  emailLogForConversation,
  mailText,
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
import { setSwitch, withEmailSwitchesRestored } from '../../product/email-switches'

const WORDS = ['Very bad', 'Bad', 'Okay', 'Good', 'Great']
const WORKSPACE = 'Acme Corp'

/** The cell height of each rating link in a message's HTML. */
function tileHeights(html: string): number[] {
  return [...html.matchAll(/<td\b([^>]*)>\s*(?:<div>)?\s*<a\b[^>]*href="[^"]*\/csat\?token=/g)].map(
    (m) => Number(m[1].match(/\bheight="(\d+)"/)?.[1] ?? 0)
  )
}

test(
  'EML-CSAT-15 with the closing message off, the workflow rating step asks by email with the same worded links',
  { tag: ['@core', '@isolated'] },
  async ({ request, playwright, baseURL, people, page, customerEmail, marker }) => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
    test.setTimeout(90_000)
    const key = await apiAs(playwright, baseURL!, personalKeyFor(people.people.admin.email))
    const admin = await sessionApiAs(playwright, 'admin')
    try {
      await withEmailSwitchesRestored(async () => {
        await seedCustomer(customerEmail, 'Sol Switch')
        const subject = `Rate us ${marker}`
        const sent = await sendColdMail(request, {
          from: customerEmail,
          subject,
          text: `Help please ${marker}`,
        })
        expect(sent.http).toBe(200)
        const row = await conversationForMessage(sent.messageId)
        const conversationId = conversationTypeId(row.id)
        const prompt = `How was your help today ${marker}?`
        await setSwitch(key, 'support.closing_message', false)

        await withLiveWorkflow(
          admin,
          {
            name: `Ask on close ${marker}`,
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
            // A teammate's personal key counts as them, so the close starts
            // the workflow like a close in the app.
            await setConversationStatus(key, conversationId, 'closed')

            const closeEmail = await waitForEmailLog(
              customerEmail,
              { email_type: 'ConversationClosedEmail', status: 'skipped' },
              30_000
            )
            expect(closeEmail.error).toBe('workspace_off')

            const mail = await waitForMailMatching({ to: customerEmail, body: prompt }, 30_000)
            expect(mail.Subject).toBe(`Re: ${subject}`)
            const text = mailText(mail)
            expect(text).toContain('How did we do?')
            expect(text).toContain('Pick the one that fits. You can add a comment next.')
            expect(text).not.toContain('Click a face')
            expect(text).toContain(
              `You're receiving this because you had a conversation with ${WORKSPACE}.`
            )
            expect(ratingLinks(mail.HTML)).toEqual(
              WORDS.map((words, i) => ({ rating: String(i + 1), words }))
            )
            expect(tileHeights(mail.HTML)).toHaveLength(5)
            expect(tileHeights(mail.HTML).every((h) => h >= 44)).toBe(true)
            const links = linksIn(mail).filter((h) => h.includes('/csat?token='))
            expect(new Set(links.map((h) => new URL(h).searchParams.get('token'))).size).toBe(1)
            expect(new URL(links[0]).origin).toBe(supportEnv().baseUrl)

            // The run waits on its block in the thread; one ask, one email.
            await expect
              .poll(async () => (await workflowRuns(workflow.id)).map((r) => r.state))
              .toEqual(['waiting'])
            await new Promise((r) => setTimeout(r, 2_000))
            expect(await mailsMatching({ to: customerEmail, body: prompt })).toHaveLength(1)
            expect(
              await mailsMatching({
                to: customerEmail,
                body: 'marked this conversation as resolved',
              })
            ).toEqual([])
            const logged = (await emailLogForConversation(row.id)).filter(
              (r) => r.email_type === 'CsatRequestEmail'
            )
            expect(logged.map((r) => r.status)).toEqual(['sent'])
            expect(
              (await messagesIn(row.id)).filter(
                (m) => (m.metadata as { block?: { kind?: string } } | null)?.block?.kind === 'csat'
              )
            ).toHaveLength(1)

            // Its link records the same way as the close email's.
            const third = new URL(links[2])
            await page.goto(third.pathname + third.search)
            await expect(page.getByRole('radio', { name: WORDS[2], exact: true })).toBeChecked()
            const sendButton = page.getByRole('button', { name: 'Send rating' })
            await waitForHydration(sendButton)
            await sendButton.click()
            await expect(
              page.getByRole('heading', { name: 'Thanks for your rating' })
            ).toBeVisible()
            await waitForConversation(row.id, 'rated', (r) => r.csat_rating === 3)
          }
        )
      })
    } finally {
      await Promise.all([key.dispose(), admin.dispose()])
    }
  }
)
