import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'test-msg-id' })
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: sendMailMock }) },
}))

import * as email from '../index'
import type { EmailLogSinkEntry } from '../index'
import { ENGLISH_EMAIL, type EmailLocale } from '../i18n'
import { EMAIL_PURPOSES, type EmailPurposeTemplate } from '../purposes'
import { previewEmail } from '../preview'
import { emailSample, emailSampleTemplates, type EmailSampleContext } from '../samples'

/**
 * Every email the registry lists has sample content, so any of them can be
 * previewed: each template, copy and audience of each purpose renders through
 * its real sender as that template, for that purpose, in English and right to
 * left.
 */

let entries: EmailLogSinkEntry[]

beforeEach(() => {
  entries = []
  sendMailMock.mockClear()
  email.setEmailLogSink((entry) => {
    entries.push(entry)
  })
})

afterEach(() => {
  email.setEmailLogSink(null)
})

/** Right to left, with the English words: the direction is what is checked. */
const RTL: EmailLocale = { lang: 'ar', dir: 'rtl', t: ENGLISH_EMAIL.t }

const ctx = (i18n: EmailLocale): EmailSampleContext => ({
  workspaceName: 'Northwind Studio',
  to: 'avery@northwind.test',
  recipientName: 'Avery',
  baseUrl: 'https://northwind.test',
  i18n,
  // The app words the team invitation itself; a right-to-left reader gets it so.
  invitationCopy:
    i18n.dir === 'rtl'
      ? {
          lang: 'ar',
          dir: 'rtl',
          subject: 'Invitation',
          preview: 'Invitation',
          heading: 'Invitation',
          body: 'Join the team',
          cta: 'Join',
          fallback: 'Or open this link',
          footer: 'Sent by Northwind Studio',
        }
      : undefined,
})

const cases = EMAIL_PURPOSES.flatMap((purpose) =>
  (purpose.templates as readonly EmailPurposeTemplate[]).map((template, index) => ({
    id: purpose.id,
    index,
    template,
    name: `${purpose.id} #${index} ${template.emailType}${template.kind ? `/${template.kind}` : ''}`,
  }))
)

describe('email samples', () => {
  it('lists each purpose its templates in registry order', () => {
    for (const purpose of EMAIL_PURPOSES) {
      expect(emailSampleTemplates(purpose.id)).toEqual(purpose.templates)
    }
  })

  it.each(cases)('$name renders as itself in English', async ({ id, index, template }) => {
    const preview = await previewEmail(() => emailSample(id, index)(ctx(ENGLISH_EMAIL)))
    expect(preview.emailType).toBe(template.emailType)
    expect(preview.purpose).toBe(id)
    expect(preview.subject.trim()).not.toBe('')
    expect(preview.text.trim()).not.toBe('')
    expect(preview.html).toContain('dir="ltr"')
    expect(preview.html).toContain('Northwind Studio')
  })

  it.each(cases)('$name renders right to left', async ({ id, index }) => {
    const preview = await previewEmail(() => emailSample(id, index)(ctx(RTL)))
    expect(preview.html).toContain('dir="rtl"')
  })

  it('never sends or logs while previewing', async () => {
    for (const { id, index } of cases) {
      await previewEmail(() => emailSample(id, index)(ctx(ENGLISH_EMAIL)))
    }
    expect(sendMailMock).not.toHaveBeenCalled()
    expect(entries).toEqual([])
  })

  it('refuses a template index the purpose does not have', () => {
    expect(() => emailSample('feedback.new_comment', 1)).toThrow()
  })

  it('uses clearly fake codes and links in sign-in and security emails', async () => {
    const preview = await previewEmail(() =>
      emailSample('security.magic_link', 0)(ctx(ENGLISH_EMAIL))
    )
    expect(preview.subject).toContain('000000')
    expect(preview.html).toContain('https://northwind.test/email-preview/sample-link')
  })

  it('points the preferences link at the page the real emails use', async () => {
    const preview = await previewEmail(() =>
      emailSample('feedback.new_comment', 0)(ctx(ENGLISH_EMAIL))
    )
    expect(preview.html).toContain('https://northwind.test/settings/preferences')
    expect(preview.html).not.toContain('/settings/notifications')
  })
})
