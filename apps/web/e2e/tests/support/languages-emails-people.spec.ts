/**
 * More emails in the reader's language (area LANG-EM, continued from
 * languages-emails.spec.ts): the sign-in provider's language is not a step of
 * the email order, the address check (the signed-in person asking is the
 * reader, never the browser), the team invitation (in the main language,
 * whatever the inviting teammate's browser), and the teammate emails: a
 * ticket assignment and the new-message alert, each in the teammate's own
 * language before the main language.
 *
 * Languages plan, phase 2 (P2.2, P2.3; section 4's email order).
 */
import type { APIRequestContext, PlaywrightWorkerArgs } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import { supportDb, pollFor } from '../../support/db'
import { supportEnv } from '../../support/env'
import { clientIp } from '../../support/api-client'
import { personStatePath } from '../../support/people'
import {
  agentReply,
  apiAs as keyApiAs,
  mailText,
  personalKeyFor,
  seedConversation,
  seedCustomer,
} from '../../support/email-journeys'
import {
  apiAs,
  ensureSupportTickets,
  fnOk,
  restAs,
  retireTeammate,
  seedPerson,
  startPortalConversation,
  ticketRow,
  uuidOf,
  waitForMailWhere,
  type SeededPerson,
} from '../../support/sla-csat'
import { hcLanguages } from '../../support/languages'
import { enableMagicLinkMethod } from '../../utils/db-helpers'
import {
  acceptLanguage,
  emailWords,
  expectMailIn,
  setPersonLanguage,
  userOfPrincipal,
} from '../../support/languages-people'
import type { MailpitMessage } from '../../support/mailpit'

test.describe.configure({ timeout: 90_000 })

const WORKSPACE = 'Acme Corp'
const ADMIN_NAME = 'Ada Admin'

type Playwright = PlaywrightWorkerArgs['playwright']

/** A request context signed in as `who`, from a browser set to `tag`, with its own address. */
function contextAs(
  playwright: Playwright,
  who: SeededPerson | 'admin',
  tag: string
): Promise<APIRequestContext> {
  return playwright.request.newContext({
    baseURL: supportEnv().baseUrl,
    storageState: who === 'admin' ? personStatePath('admin') : who.statePath,
    extraHTTPHeaders: { 'Accept-Language': acceptLanguage(tag), 'x-e2e-client-ip': clientIp() },
  })
}

/** The address check email to `to`, checked word by word in `locale`. */
async function expectAddressCheckIn(to: string, locale: string): Promise<MailpitMessage> {
  const subject = emailWords(locale, 'email.verifyAddress.subject')
  const mail = await waitForMailWhere(
    to,
    `the ${locale} address check`,
    (m) => m.Subject === subject
  )
  const text = mailText(mail)
  expect(text, locale).toContain(emailWords(locale, 'email.verifyAddress.heading'))
  expect(text, locale).toContain(emailWords(locale, 'email.verifyAddress.ignore'))
  expectMailIn(mail, locale)
  return mail
}

test.describe('the sign-in provider language', () => {
  test(
    "LANG-EM-9 a customer with only the sign-in provider's Dutch gets the main language; one also detected in Ukrainian gets Ukrainian",
    { tag: '@nightly' },
    async ({ playwright, baseURL, marker, customerEmail }) => {
      const api = await keyApiAs(
        playwright,
        baseURL!,
        personalKeyFor('e2e-support-admin@example.com')
      )
      try {
        const sent: { to: string; locale: string; reply: string }[] = []
        for (const [tag, languages, locale] of [
          ['nl', { chosen: null, detected: null, account: 'nl' }, 'en'],
          ['uk', { chosen: null, detected: 'uk', account: 'nl' }, 'uk'],
        ] as const) {
          const to = customerEmail.replace('@', `-${tag}@`)
          const customer = await seedCustomer(to, 'Demo User')
          await setPersonLanguage(customer.userUuid, languages)
          const conversation = await seedConversation({
            visitorPrincipalUuid: customer.principalUuid,
            subject: null,
            message: `Where is my order ${marker}?`,
          })
          const reply = `On its way ${marker} ${tag}`
          await agentReply(api, conversation.id, reply)
          sent.push({ to, locale, reply })
        }
        for (const { to, locale, reply } of sent) {
          const subject = emailWords(locale, 'email.conversation.replyFrom', {
            workspace: WORKSPACE,
          })
          const mail = await waitForMailWhere(
            to,
            `the ${locale} reply`,
            (m) => m.Subject === subject && m.HTML.includes(reply)
          )
          expect(mailText(mail), locale).toContain(emailWords(locale, 'email.conversation.view'))
          expectMailIn(mail, locale)
        }
      } finally {
        await api.dispose()
      }
    }
  )
})

test.describe('the address check', () => {
  test.beforeAll(() => {
    // The signed-out request rides the emailed-code sign-in method.
    enableMagicLinkMethod()
  })

  test(
    "LANG-EM-10 the address check reads the signed-in person's chosen Arabic over a French browser, a chosen Ukrainian at a new address nobody holds, else the Thai their session recorded as detected; signed out, the address's own chosen Polish",
    { tag: '@nightly' },
    async ({ playwright, marker }) => {
      const arabic = await seedPerson(marker, 'customer', { tag: 'ar' })
      const ukrainian = await seedPerson(marker, 'customer', { tag: 'uk' })
      const thai = await seedPerson(marker, 'customer', { tag: 'th' })
      const polish = await seedPerson(marker, 'customer', { tag: 'pl' })
      await setPersonLanguage(await userOfPrincipal(polish.principalUuid), { chosen: 'pl' })
      await setPersonLanguage(await userOfPrincipal(arabic.principalUuid), { chosen: 'ar' })
      // An account with no reachable address yet: the code goes straight to
      // the new address, which no account holds.
      const ukrainianUser = await userOfPrincipal(ukrainian.principalUuid)
      await supportDb()`UPDATE "user" SET email = ${`temp-${ukrainianUser}@anon.quackback.io`}
        WHERE id = ${ukrainianUser}`
      await setPersonLanguage(ukrainianUser, { chosen: 'uk' })
      const contexts = [
        await contextAs(playwright, arabic, 'fr'),
        await contextAs(playwright, ukrainian, 'fr'),
        await contextAs(playwright, thai, 'th'),
        await playwright.request.newContext({
          baseURL: supportEnv().baseUrl,
          extraHTTPHeaders: {
            origin: supportEnv().baseUrl,
            'Accept-Language': acceptLanguage('fr'),
            'x-e2e-client-ip': clientIp(),
          },
        }),
      ]
      const [asArabic, asUkrainian, asThai, signedOut] = contexts
      try {
        await fnOk(asArabic!, 'sendCurrentAddressCodeFn')
        await expectAddressCheckIn(arabic.email, 'ar')

        const fresh = `${marker}-claimed@customers.example`
        await fnOk(asUkrainian!, 'requestEmailChangeFn', { email: fresh })
        await expectAddressCheckIn(fresh, 'uk')

        // No choice: the language recorded as detected from the Thai
        // browser's session. (That the browser asking plays no part on its
        // own is LANG-DET-1, LANG-DET-6 and LANG-DET-7.)
        await fnOk(asThai!, 'sendCurrentAddressCodeFn')
        await expectAddressCheckIn(thai.email, 'th')

        // Outside a session the reader is whoever holds the address.
        const res = await signedOut!.post('/api/auth/email-otp/send-verification-otp', {
          data: { email: polish.email, type: 'email-verification' },
        })
        expect(res.status(), await res.text()).toBe(200)
        await expectAddressCheckIn(polish.email, 'pl')
      } finally {
        for (const context of contexts) await context.dispose()
      }
    }
  )
})

test.describe('the team invitation', () => {
  test(
    "LANG-EM-11 a team invitation is in the main language, whatever the inviting teammate's browser: German, then Arabic",
    { tag: '@nightly' },
    async ({ playwright, marker }) => {
      const invitees: string[] = []
      try {
        for (const locale of ['de', 'ar']) {
          const invitee = `${marker}-${locale}@invitees.example`
          invitees.push(invitee)
          const admin = await contextAs(playwright, 'admin', locale)
          try {
            await fnOk(admin, 'addTeamMembersFn', {
              principalIds: [],
              emails: [invitee],
              role: 'member',
            })
          } finally {
            await admin.dispose()
          }
          // The main language, English: the invitee has no language here yet.
          const subject = emailWords('en', 'email.invite.subject', {
            inviter: ADMIN_NAME,
            workspace: WORKSPACE,
          })
          const mail = await waitForMailWhere(
            invitee,
            `the invitation from a ${locale} browser`,
            (m) => m.Subject === subject
          )
          const text = mailText(mail)
          expect(text, locale).toContain(
            emailWords('en', 'email.invite.body', { inviter: ADMIN_NAME, workspace: WORKSPACE })
          )
          expect(text, locale).toContain(emailWords('en', 'email.invite.cta'))
          expect(text, locale).not.toContain(emailWords(locale, 'email.invite.cta'))
          expectMailIn(mail, 'en')
        }
      } finally {
        // A pending invitation holds a seat.
        for (const invitee of invitees) {
          await supportDb()`UPDATE invitation SET status = 'canceled'
            WHERE lower(email) = ${invitee} AND status = 'pending'`
        }
      }
    }
  )
})

test.describe('teammate emails in their own language', () => {
  test(
    "LANG-EM-12 a ticket assignment reads in the assignee's chosen Russian; with no choice, their detected Thai",
    { tag: '@nightly' },
    async ({ playwright, marker }) => {
      const russian = await seedPerson(marker, 'teammate', { tag: 'ru' })
      const thai = await seedPerson(marker, 'teammate', { tag: 'th' })
      const requester = await seedPerson(marker, 'customer')
      await setPersonLanguage(await userOfPrincipal(russian.principalUuid), {
        chosen: 'ru',
        detected: 'de',
      })
      await setPersonLanguage(await userOfPrincipal(thai.principalUuid), { detected: 'th' })
      await ensureSupportTickets(playwright)
      const rest = await restAs(playwright)
      const admin = await apiAs(playwright, 'admin')
      try {
        for (const [mate, locale] of [
          [russian, 'ru'],
          [thai, 'th'],
        ] as const) {
          const title = `Assign me ${marker} ${locale}`
          const res = await rest.post('/api/v1/tickets', {
            data: { type: 'customer', title, requesterPrincipalId: requester.principalId },
          })
          expect(res.status(), await res.text()).toBe(201)
          const id = ((await res.json()) as { data: { id: string } }).data.id
          const ticket = `#${(await ticketRow(uuidOf(id))).number}`
          await fnOk(admin, 'assignTicketFn', {
            ticketId: id,
            assigneePrincipalId: mate.principalId,
          })
          const subject = emailWords(locale, 'email.ticket.assignedSubject', { ticket })
          const mail = await waitForMailWhere(
            mate.email,
            `the ${locale} assignment`,
            (m) => m.Subject === subject
          )
          const text = mailText(mail)
          expect(text, locale).toContain(emailWords(locale, 'email.ticket.assignedHeading'))
          expect(text, locale).toContain(title)
          expectMailIn(mail, locale)
        }
      } finally {
        await rest.dispose()
        await admin.dispose()
        await retireTeammate(russian)
        await retireTeammate(thai)
      }
    }
  )
})

/** Is any teammate's live inbox open right now (an in-scope teammate online)? */
async function anyAgentPresent(): Promise<boolean> {
  const [row] = await supportDb()<{ n: number }[]>`
    SELECT count(*)::int AS n FROM presence_stream
    WHERE is_agent = true AND heartbeat_at > now() - interval '45 seconds'`
  return row!.n > 0
}

test.describe('the new-message alert', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-EM-13 under a German main language the new-message alert reaches a teammate in their chosen Arabic and another in their detected French, never German',
    { tag: '@nightly' },
    async ({ playwright, marker }) => {
      test.setTimeout(240_000)
      await withSettings(hcLanguages({ main: 'de' }), async () => {
        const arabic = await seedPerson(marker, 'teammate', { tag: 'ar' })
        const french = await seedPerson(marker, 'teammate', { tag: 'fr' })
        const customer = await seedPerson(marker, 'customer')
        await setPersonLanguage(await userOfPrincipal(arabic.principalUuid), { chosen: 'ar' })
        await setPersonLanguage(await userOfPrincipal(french.principalUuid), { detected: 'fr' })
        const customerApi = await apiAs(playwright, customer)
        try {
          // Any open inbox silences the alert, by design: send in a quiet
          // moment and retry only when someone was online during the attempt.
          let delivered: { attempt: number } | null = null
          for (let attempt = 1; attempt <= 4 && !delivered; attempt++) {
            await pollFor(
              'no teammate online',
              async () => ((await anyAgentPresent()) ? null : true),
              {
                timeoutMs: 60_000,
                intervalMs: 500,
              }
            )
            await startPortalConversation(
              customerApi,
              customer,
              `Need a hand ${marker} attempt ${attempt}`
            )
            const busy = await anyAgentPresent()
            try {
              await waitForMailWhere(
                arabic.email,
                'the team alert',
                (m) => m.Subject.includes(`attempt ${attempt}`),
                15_000
              )
              delivered = { attempt }
            } catch (err) {
              if (!busy && !(await anyAgentPresent())) throw err
            }
          }
          expect(delivered, 'a quiet attempt delivered the team alert').not.toBeNull()
          for (const [mate, locale] of [
            [arabic, 'ar'],
            [french, 'fr'],
          ] as const) {
            const mail = await waitForMailWhere(mate.email, `the ${locale} team alert`, (m) =>
              m.Subject.includes(`attempt ${delivered!.attempt}`)
            )
            const text = mailText(mail)
            expect(text, locale).toContain(
              emailWords(locale, 'email.conversation.started', {
                name: customer.name,
                workspace: WORKSPACE,
              })
            )
            expect(text, locale).toContain(emailWords(locale, 'email.conversation.openInbox'))
            expect(text, locale).not.toContain(emailWords('de', 'email.conversation.openInbox'))
            expectMailIn(mail, locale)
          }
        } finally {
          await customerApi.dispose()
          await retireTeammate(arabic)
          await retireTeammate(french)
        }
      })
    }
  )
})
