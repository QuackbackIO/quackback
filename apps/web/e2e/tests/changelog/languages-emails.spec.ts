/**
 * The changelog email in each subscriber's language (area LANG-EMC): one
 * publish mails a subscriber who chose Spanish, one who chose Arabic (right
 * to left) and one whose language was detected as French, each in their own
 * language; the entry's title stays as written.
 *
 * Languages plan, phase 2 (P2.2).
 */
import { test, expect } from '../../support/fixtures'
import { mailText } from '../../support/email-journeys'
import { waitForMail } from '../../support/mailpit'
import { personApi } from '../../support/server-fns'
import {
  emailWords,
  expectMailIn,
  setPersonLanguage,
  workspaceName,
} from '../../support/languages-people'
import { changelogSubscriber, createEntry, retireChangelog } from '../../product/changelog'

test.afterEach(async () => {
  await retireChangelog()
})

test(
  "LANG-EMC-1 a published entry mails each subscriber in their own language, the entry's title as written",
  { tag: '@core' },
  async ({ playwright, marker }) => {
    const workspace = await workspaceName()
    const readers = [
      { locale: 'es', languages: { chosen: 'es' } },
      { locale: 'ar', languages: { chosen: 'ar' } },
      { locale: 'fr', languages: { chosen: null, detected: 'fr' } },
    ]
    const subscribers = []
    for (const reader of readers) {
      const sub = await changelogSubscriber(marker, reader.locale)
      await setPersonLanguage(sub.userUuid, reader.languages)
      subscribers.push({ ...reader, email: sub.email })
    }
    const admin = await personApi(playwright, 'admin')
    try {
      const entry = await createEntry(admin, {
        title: `${marker} faster exports`,
        state: 'published',
      })
      for (const { locale, email } of subscribers) {
        const subject = emailWords(locale, 'email.changelog.subject', { title: entry.title })
        const mail = await waitForMail({ to: email, subject })
        expect(mail.Subject, locale).toBe(subject)
        const text = mailText(mail)
        expect(text, locale).toContain(emailWords(locale, 'email.changelog.heading'))
        expect(text, locale).toContain(emailWords(locale, 'email.changelog.body', { workspace }))
        expect(text, locale).toContain(emailWords(locale, 'email.changelog.cta'))
        expect(text, locale).toContain(emailWords(locale, 'email.changelog.unsubscribe'))
        expect(text, locale).not.toContain(emailWords('en', 'email.changelog.cta'))
        expectMailIn(mail, locale)
      }
    } finally {
      await admin.dispose()
    }
  }
)
