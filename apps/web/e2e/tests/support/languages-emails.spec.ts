/**
 * Emails in the reader's language end to end (area LANG-EM): customer and
 * teammate emails captured in Mailpit, subject and body, across languages
 * (right to left and region tags too), and each step of the email order:
 * the person's choice, "<main> for everyone" for customers only, the
 * detected language, the main language, then English. Words people wrote
 * (replies, notes, ticket titles) stay as written.
 *
 * Languages plan, phase 2 (P2.2, P2.3; section 4's email order). Existing
 * coverage beside it: email-language.spec.ts (CUS-LANG-E1..E3), the
 * attention and plan limits emails in database tests (they need a domain or
 * a plan limit to change, which the shared run cannot do).
 */
import type { APIRequestContext } from '@playwright/test'
import { test, expect } from '../../support/fixtures'
import { ISOLATED, ISOLATED_SKIP } from '../../support/automation'
import { withSettings } from '../../support/isolated-settings'
import {
  agentReply,
  apiAs,
  createCustomerTicket,
  enableAutoAck,
  enableSupportTickets,
  mailText,
  personalKeyFor,
  seedConversation,
  seedCustomer,
  sendColdMail,
  waitForMailMatching,
} from '../../support/email-journeys'
import {
  apiAs as fnApiAs,
  retireTeammate,
  seedPerson,
  waitForMailWhere,
} from '../../support/sla-csat'
import { supportDb } from '../../support/db'
import { hcLanguages } from '../../support/languages'
import {
  emailWords,
  mentionInNote,
  setPersonLanguage,
  userOfPrincipal,
} from '../../support/languages-people'

test.describe.configure({ timeout: 90_000 })

const WORKSPACE = 'Acme Corp'
const ADMIN_NAME = 'Ada Admin'
const RTL = new Set(['ar'])

/** `<html lang>` of an email in a product language. */
function mailLang(locale: string): string {
  const [language, region] = locale.split('-')
  return region ? `${language}-${region.toUpperCase()}` : language!
}

async function adminApi(
  playwright: Parameters<typeof apiAs>[0],
  baseURL: string,
  people: {
    people: { admin: { email: string } }
  }
): Promise<APIRequestContext> {
  return apiAs(playwright, baseURL, personalKeyFor(people.people.admin.email))
}

/**
 * A customer with an open widget conversation (offline, so a reply goes by
 * email), their languages stored as given.
 */
async function customerWithConversation(
  email: string,
  marker: string,
  languages: { chosen?: string | null; detected?: string | null }
) {
  const customer = await seedCustomer(email, 'Demo User')
  await setPersonLanguage(customer.userUuid, languages)
  const conversation = await seedConversation({
    visitorPrincipalUuid: customer.principalUuid,
    subject: null,
    message: `Where is my order ${marker}?`,
  })
  return { customer, conversationId: conversation.id }
}

/** The reply email a customer gets, checked word by word in `locale`. */
async function expectReplyIn(locale: string, opts: { to: string; reply: string }): Promise<void> {
  const mail = await waitForMailMatching({ to: opts.to, body: opts.reply })
  const text = mailText(mail)
  expect(text, locale).toContain(opts.reply)
  expect(text, locale).toContain(
    emailWords(locale, 'email.conversation.personReplied', {
      name: ADMIN_NAME,
      workspace: WORKSPACE,
    })
  )
  expect(text, locale).toContain(emailWords(locale, 'email.conversation.view'))
  if (locale !== 'en') {
    expect(text, locale).not.toContain(emailWords('en', 'email.conversation.view'))
  }
  expect(mail.Subject, locale).toBe(
    emailWords(locale, 'email.conversation.replyFrom', { workspace: WORKSPACE })
  )
  expect(mail.From.Name, locale).toBe(
    emailWords(locale, 'email.conversation.agentFrom', { name: ADMIN_NAME, workspace: WORKSPACE })
  )
  expect(mail.HTML, locale).toMatch(new RegExp(`<html[^>]*lang="${mailLang(locale)}"`))
  if (RTL.has(locale)) expect(mail.HTML, locale).toMatch(/<html[^>]*dir="rtl"/)
}

/** Reply to a customer in each language they chose; check every email. */
async function repliesIn(
  locales: string[],
  ctx: {
    playwright: Parameters<typeof apiAs>[0]
    baseURL: string
    people: { people: { admin: { email: string } } }
    marker: string
    customerEmail: string
  }
) {
  const api = await adminApi(ctx.playwright, ctx.baseURL, ctx.people)
  try {
    const sent: { locale: string; to: string; reply: string }[] = []
    for (const locale of locales) {
      const to = ctx.customerEmail.replace('@', `-${locale}@`)
      const { conversationId } = await customerWithConversation(to, ctx.marker, {
        chosen: locale,
      })
      const reply = `Your order ships tomorrow ${ctx.marker} ${locale}`
      await agentReply(api, conversationId, reply)
      sent.push({ locale, to, reply })
    }
    for (const mail of sent) await expectReplyIn(mail.locale, mail)
  } finally {
    await api.dispose()
  }
}

test.describe('customer emails in the reader language', () => {
  test(
    'LANG-EM-1 reply emails in Arabic (right to left), Brazilian Portuguese and Simplified Chinese, the reply as written',
    { tag: '@core' },
    async ({ playwright, baseURL, people, marker, customerEmail }) => {
      await repliesIn(['ar', 'pt-br', 'zh-cn'], {
        playwright,
        baseURL: baseURL!,
        people,
        marker,
        customerEmail,
      })
    }
  )

  test(
    'LANG-EM-2 reply emails in French, Spanish, Thai, Ukrainian, Traditional Chinese, Russian, Dutch, German and English',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, marker, customerEmail }) => {
      await repliesIn(['fr', 'es', 'th', 'uk', 'zh-tw', 'ru', 'nl', 'de', 'en'], {
        playwright,
        baseURL: baseURL!,
        people,
        marker,
        customerEmail,
      })
    }
  )

  test(
    'LANG-EM-3 a stored language the product lacks falls through to the detected one',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, marker, customerEmail }) => {
      const { conversationId } = await customerWithConversation(customerEmail, marker, {
        chosen: 'ja',
        detected: 'uk',
      })
      const api = await adminApi(playwright, baseURL!, people)
      try {
        const reply = `Here you are ${marker}`
        await agentReply(api, conversationId, reply)
        await expectReplyIn('uk', { to: customerEmail, reply })
      } finally {
        await api.dispose()
      }
    }
  )

  test(
    'LANG-EM-4 a ticket confirmation in Thai keeps the ticket title as written',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, marker, customerEmail }) => {
      await enableSupportTickets()
      const customer = await seedCustomer(customerEmail, 'Demo User')
      await setPersonLanguage(customer.userUuid, { chosen: 'th' })
      const api = await adminApi(playwright, baseURL!, people)
      try {
        const title = `Refund for order ${marker}`
        const ticket = await createCustomerTicket(api, customer.principalId, title)
        const subject = emailWords('th', 'email.ticket.createdSubject', {
          ticket: `#${ticket.number}`,
          title,
        })
        const mail = await waitForMailMatching({ to: customerEmail, subject })
        expect(mail.Subject).toBe(subject)
        expect(mailText(mail)).toContain(emailWords('th', 'email.ticket.createdHeading'))
        expect(mail.HTML).toMatch(/<html[^>]*lang="th"/)
      } finally {
        await api.dispose()
      }
    }
  )
})

test.describe('teammate emails in the reader language', () => {
  test(
    "LANG-EM-8 a note mention reads in a teammate's detected Thai, and in their chosen Simplified Chinese over a detected Arabic",
    { tag: '@nightly' },
    async ({ playwright, request, marker }) => {
      const thai = await seedPerson(marker, 'teammate', { tag: 'th' })
      const chinese = await seedPerson(marker, 'teammate', { tag: 'zh' })
      await setPersonLanguage(await userOfPrincipal(thai.principalUuid), { detected: 'th' })
      await setPersonLanguage(await userOfPrincipal(chinese.principalUuid), {
        chosen: 'zh-cn',
        detected: 'ar',
      })
      const admin = await fnApiAs(playwright, 'admin')
      try {
        for (const [mate, locale] of [
          [thai, 'th'],
          [chinese, 'zh-cn'],
        ] as const) {
          const note = `Please check ${marker} ${locale}`
          await mentionInNote(admin, request, marker, mate, note)
          const subject = emailWords(locale, 'email.mention.notePreview', { name: ADMIN_NAME })
          const mail = await waitForMailWhere(
            mate.email,
            `the ${locale} note mention`,
            (m) => m.Subject === subject
          )
          const text = mailText(mail)
          expect(text).toContain(note)
          expect(text).toContain(emailWords(locale, 'email.mention.internal'))
          expect(mail.HTML).toMatch(new RegExp(`<html[^>]*lang="${mailLang(locale)}"`))
        }
      } finally {
        await admin.dispose()
        await retireTeammate(thai)
        await retireTeammate(chinese)
      }
    }
  )
})

test.describe('the email order', { tag: '@isolated' }, () => {
  test.beforeEach(() => {
    test.skip(!ISOLATED, ISOLATED_SKIP)
  })

  test(
    'LANG-EM-5 "German for everyone" beats a customer\'s detected French; their own Spanish beats it; a teammate is never a visitor',
    { tag: '@core' },
    async ({ playwright, baseURL, people, marker, customerEmail, request }) => {
      await withSettings(hcLanguages({ main: 'de', visitors: 'main' }), async () => {
        const api = await adminApi(playwright, baseURL!, people)
        const mate = await seedPerson(marker, 'teammate', { tag: 'fr' })
        const admin = await fnApiAs(playwright, 'admin')
        try {
          const detected = await customerWithConversation(customerEmail, marker, {
            detected: 'fr',
          })
          const chosenTo = customerEmail.replace('@', '-es@')
          const chosen = await customerWithConversation(chosenTo, marker, {
            chosen: 'es',
            detected: 'fr',
          })
          await agentReply(api, detected.conversationId, `One ${marker}`)
          await agentReply(api, chosen.conversationId, `Two ${marker}`)
          await expectReplyIn('de', { to: customerEmail, reply: `One ${marker}` })
          await expectReplyIn('es', { to: chosenTo, reply: `Two ${marker}` })

          // A teammate detected as French gets French, not "for everyone".
          await setPersonLanguage(await userOfPrincipal(mate.principalUuid), { detected: 'fr' })
          const note = `Look at this ${marker}`
          await mentionInNote(admin, request, marker, mate, note)
          const mail = await waitForMailWhere(
            mate.email,
            'the French note mention',
            (m) => m.Subject === emailWords('fr', 'email.mention.notePreview', { name: ADMIN_NAME })
          )
          expect(mailText(mail)).toContain(note)
          expect(mail.HTML).toMatch(/<html[^>]*lang="fr"/)
        } finally {
          await api.dispose()
          await admin.dispose()
          await retireTeammate(mate)
        }
      })
    }
  )

  test(
    'LANG-EM-6 with no choice and nothing detected, a Spanish main language words the reply; an English main language gives English',
    { tag: '@nightly' },
    async ({ playwright, baseURL, people, marker, customerEmail }) => {
      const api = await adminApi(playwright, baseURL!, people)
      try {
        await withSettings(hcLanguages({ main: 'es' }), async () => {
          const { conversationId } = await customerWithConversation(customerEmail, marker, {})
          await agentReply(api, conversationId, `Hola ${marker}`)
          await expectReplyIn('es', { to: customerEmail, reply: `Hola ${marker}` })
        })
        await withSettings(hcLanguages({ main: 'en' }), async () => {
          const to = customerEmail.replace('@', '-en@')
          const { conversationId } = await customerWithConversation(to, marker, {})
          await agentReply(api, conversationId, `Hello ${marker}`)
          await expectReplyIn('en', { to, reply: `Hello ${marker}` })
        })
      } finally {
        await api.dispose()
      }
    }
  )

  test(
    'LANG-EM-7 a cold email from an address with no account gets its acknowledgement in the main language, Brazilian Portuguese',
    { tag: '@nightly' },
    async ({ request, marker, customerEmail }) => {
      await enableAutoAck()
      await withSettings(hcLanguages({ main: 'pt-br' }), async () => {
        const sent = await sendColdMail(request, {
          from: customerEmail,
          subject: `Help with ${marker}`,
          text: `Hello, I need help with ${marker}.`,
        })
        expect(sent.http).toBe(200)
        const ack = await waitForMailMatching({
          to: customerEmail,
          body: emailWords('pt-br', 'email.conversation.ackBody'),
        })
        expect(ack.HTML).toMatch(/<html[^>]*lang="pt-BR"/)
        const [row] = await supportDb()`SELECT count(*)::int AS n FROM "user"
          WHERE lower(email) = ${customerEmail.toLowerCase()} AND preferred_language IS NOT NULL`
        expect(row.n).toBe(0)
      })
    }
  )
})
