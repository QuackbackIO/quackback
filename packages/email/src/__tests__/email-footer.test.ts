import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { createElement } from 'react'
import { render as renderHtml } from '@react-email/components'
import baseHashes from './email-footer-base-hashes.json'

const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'test-msg-id' })
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: sendMailMock }) },
}))

import * as email from '../index'
import { ENGLISH_EMAIL } from '../i18n'
import { EMAIL_PURPOSES, type EmailPurposeTemplate } from '../purposes'
import { previewEmail } from '../preview'
import { emailSample, type EmailSampleContext } from '../samples'
import { EmailBrandingProvider } from '../branding'
import { NoteMentionEmail } from '../templates/note-mention'
import { PostMentionEmail } from '../templates/post-mention'
import { ModerationDecisionEmail } from '../templates/moderation-decision'

/**
 * The workspace footer text reaches every email through the branding the send
 * point resolves: the layout and the plain conversation templates draw it above
 * their unsubscribe and preference lines, escaped, and an empty footer leaves
 * the email exactly as it was.
 */

const ctx: EmailSampleContext = {
  workspaceName: 'Northwind Studio',
  to: 'avery@northwind.test',
  recipientName: 'Avery',
  baseUrl: 'https://northwind.test',
  i18n: ENGLISH_EMAIL,
}

const FOOTER = 'Northwind Labs Ltd, 20 Station Road, Leeds'

function setFooter(footerText: string | null | undefined) {
  email.setEmailBrandingResolver(async () => ({ wordmarkUrl: null, footerText }))
}

const templateOf = (id: string, index: number) =>
  (EMAIL_PURPOSES.find((p) => p.id === id)!.templates as readonly EmailPurposeTemplate[])[index]!

const cases = EMAIL_PURPOSES.flatMap((purpose) =>
  (purpose.templates as readonly EmailPurposeTemplate[]).map((template, index) => ({
    id: purpose.id,
    index,
    name: `${purpose.id} #${index} ${template.emailType}${template.kind ? `/${template.kind}` : ''}`,
  }))
)

const render = (id: (typeof cases)[number]['id'], index: number) =>
  previewEmail(() => emailSample(id, index)(ctx))

beforeEach(() => {
  sendMailMock.mockClear()
  email.setEmailPoweredByResolver(async () => true)
})

afterEach(() => {
  email.setEmailBrandingResolver(async () => ({ wordmarkUrl: null }))
})

describe('workspace footer text in emails', () => {
  it.each(cases)('$name shows it once, in the html and the plain text', async ({ id, index }) => {
    setFooter(FOOTER)
    const preview = await render(id, index)
    expect(preview.html.split(FOOTER)).toHaveLength(2)
    expect(preview.text.split(FOOTER)).toHaveLength(2)
  })

  it.each(cases)('$name is unchanged byte for byte with no footer', async ({ id, index }) => {
    setFooter(undefined)
    const baseline = await render(id, index)
    for (const empty of ['', '   \n  ', null]) {
      setFooter(empty)
      const preview = await render(id, index)
      expect(preview.html).toBe(baseline.html)
      expect(preview.text).toBe(baseline.text)
    }
    expect(baseline.html).not.toContain('pre-line')
  })

  // The fixture holds a hash of each sample as it rendered before the footer
  // existed. A template change that is meant to alter an email regenerates it
  // (hash `html` and `text` of each sample, first 16 hex of sha256).
  it.each(cases)('$name still renders as it did before footers existed', async ({ id, index }) => {
    setFooter('')
    const preview = await render(id, index)
    const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16)
    const expected = (baseHashes as Record<string, string[]>)[`${id}#${index}`]
    expect(expected, 'a base hash for this sample').toBeDefined()
    expect([hash(preview.html), hash(preview.text)]).toEqual(expected)
  })

  it('shows it in the emails that have no unsubscribe or preferences link', async () => {
    const bare = [
      createElement(PostMentionEmail, {
        mentionerName: 'Riley',
        postTitle: 'Dark mode',
        excerpt: '',
        postUrl: 'https://acme.test/p/1',
        workspaceName: 'Acme',
      }),
      createElement(ModerationDecisionEmail, {
        item: 'post',
        decision: 'rejected',
        postTitle: 'Dark mode',
        workspaceName: 'Acme',
      }),
      createElement(NoteMentionEmail, {
        authorName: 'Riley',
        preview: '',
        conversationUrl: 'https://acme.test/admin/inbox/1',
        workspaceName: 'Acme',
      }),
    ]
    for (const element of bare) {
      const html = await renderHtml(
        createElement(EmailBrandingProvider, {
          value: { wordmarkUrl: null, footerText: FOOTER },
          children: element,
        })
      )
      expect(html.split(FOOTER)).toHaveLength(2)
      expect(html).not.toContain('unsubscribe')
    }
  })

  it('draws it above the unsubscribe and preference lines and Powered by', async () => {
    setFooter(FOOTER)
    const preview = await previewEmail(() =>
      email.sendNewCommentEmail({
        to: 'customer@example.test',
        postTitle: 'Dark mode',
        postUrl: 'https://acme.test/p/1',
        commenterName: 'Riley',
        commentPreview: 'We started on this today.',
        isTeamMember: true,
        workspaceName: 'Acme',
        unsubscribeUrl: 'https://acme.test/u',
        preferencesUrl: 'https://acme.test/prefs',
      })
    )
    const at = (needle: string) => preview.html.indexOf(needle)
    expect(at(FOOTER)).toBeGreaterThan(at('We started on this today.'))
    expect(at(FOOTER)).toBeLessThan(at('https://acme.test/u'))
    expect(at(FOOTER)).toBeLessThan(at('https://acme.test/prefs'))
    expect(at(FOOTER)).toBeLessThan(at('Powered by'))
    // The links stay.
    expect(preview.html).toContain('https://acme.test/u')
    expect(preview.html).toContain('https://acme.test/prefs')
  })

  it('escapes markup and ampersands, and never links', async () => {
    setFooter('<script>alert(1)</script> a & b https://evil.test')
    const preview = await render('feedback.new_comment', 0)
    expect(preview.html).not.toContain('<script>alert(1)')
    expect(preview.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; a &amp; b')
    expect(preview.html).not.toContain('href="https://evil.test')
    expect(preview.text).toContain('a & b')
  })

  it('keeps line breaks in the html and the plain text', async () => {
    setFooter('Line one\nLine two\r\nLine three')
    const preview = await render('feedback.new_comment', 0)
    expect(preview.html).toMatch(/Line one<br\/?>Line two<br\/?>Line three/)
    expect(preview.html).toContain('white-space:pre-line')
    expect(preview.text).toMatch(/Line one\s*\n\s*Line two\s*\n\s*Line three/)
  })

  it('reaches the plain conversation templates without a Powered by line', async () => {
    setFooter(FOOTER)
    const plain = cases.filter((c) =>
      ['ConversationReplyEmail', 'ConversationClosedEmail'].includes(
        templateOf(c.id, c.index).emailType
      )
    )
    expect(plain.length).toBeGreaterThan(0)
    for (const c of plain) {
      const preview = await render(c.id, c.index)
      expect(preview.html).toContain(FOOTER)
      expect(preview.html).not.toContain('Powered by')
    }
  })
})
