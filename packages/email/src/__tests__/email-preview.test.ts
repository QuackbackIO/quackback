import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const sendMailMock = vi.fn().mockResolvedValue({ messageId: 'test-msg-id' })
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: sendMailMock }) },
}))

import * as email from '../index'
import type { EmailLogSinkEntry, EmailPurposeId } from '../index'
import { TEMPLATE_TEST_EMAIL_TYPE, previewEmail, sendTestEmail } from '../preview'
import { sealedTo } from './brands'

/**
 * A preview renders an email through the same sender a real send uses, and
 * stops before anything leaves or is logged. A test send is the real send with
 * the recipient replaced, logged as a test so it never counts as that email.
 */

const ENV_KEYS = [
  'EMAIL_SES_ACCESS_KEY_ID',
  'EMAIL_SES_SECRET_ACCESS_KEY',
  'EMAIL_SMTP_HOST',
  'EMAIL_RESEND_API_KEY',
  'RESEND_API_KEY',
  'EMAIL_FROM',
] as const

let entries: EmailLogSinkEntry[]
let asked: EmailPurposeId[]
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  entries = []
  asked = []
  sendMailMock.mockClear()
  email.setEmailLogSink((entry) => {
    entries.push(entry)
  })
  // Every switch off: neither a preview nor a test may be stopped by one.
  email.setEmailPurposeGate(async (purpose) => {
    asked.push(purpose)
    return false
  })
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
  process.env.EMAIL_SMTP_HOST = 'smtp.example.com'
  process.env.EMAIL_FROM = 'noreply@example.com'
})

afterEach(() => {
  email.setEmailLogSink(null)
  email.setEmailPurposeGate(null)
  email.setEmailBrandingResolver(async () => ({ wordmarkUrl: null }))
  email.setEmailPoweredByResolver(async () => true)
  for (const key of ENV_KEYS) {
    if (saved[key] !== undefined) process.env[key] = saved[key]
    else delete process.env[key]
  }
})

const sendComment = () =>
  email.sendNewCommentEmail({
    to: 'customer@example.test',
    postTitle: 'Dark mode',
    postUrl: 'https://acme.test/p/1',
    commenterName: 'Riley',
    commentPreview: 'We started on this today.',
    isTeamMember: true,
    workspaceName: 'Acme',
    unsubscribeUrl: 'https://acme.test/u',
  })

describe('previewEmail', () => {
  it('returns what the sender built and sends and logs nothing', async () => {
    const preview = await previewEmail(sendComment)
    expect(preview.subject).toContain('Dark mode')
    expect(preview.html).toContain('We started on this today.')
    expect(preview.text).toContain('We started on this today.')
    expect(preview.emailType).toBe('NewCommentEmail')
    expect(preview.purpose).toBe('feedback.new_comment')
    expect(preview.from).toBe('Acme <noreply@example.com>')
    expect(sendMailMock).not.toHaveBeenCalled()
    expect(entries).toEqual([])
    // The switch is not what a preview asks.
    expect(asked).toEqual([])
  })

  it('renders through the branding and powered-by resolvers real sends read', async () => {
    email.setEmailBrandingResolver(async () => ({
      wordmarkUrl: 'https://cdn.acme.test/wordmark.png',
    }))
    email.setEmailPoweredByResolver(async () => false)
    const preview = await previewEmail(sendComment)
    expect(preview.html).toContain('https://cdn.acme.test/wordmark.png')
    expect(preview.html).not.toMatch(/powered by/i)
  })

  it('previews with no provider and no From configured', async () => {
    delete process.env.EMAIL_SMTP_HOST
    delete process.env.EMAIL_FROM
    const preview = await previewEmail(sendComment)
    expect(preview.subject).toContain('Dark mode')
    expect(preview.from).toBeNull()
    expect(entries).toEqual([])
  })

  it('refuses when the function it runs sends nothing', async () => {
    await expect(previewEmail(async () => undefined)).rejects.toThrow()
  })

  it('leaves a real send running at the same time untouched', async () => {
    email.setEmailPurposeGate(null)
    // The preview's sender waits mid-flight while a real send runs beside it.
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const slowSender = async () => {
      await held
      return sendComment()
    }
    const previewing = previewEmail(slowSender)
    const real = email.sendNewCommentEmail({
      to: 'reader@example.test',
      postTitle: 'Real post',
      postUrl: 'https://acme.test/p/2',
      commenterName: 'Kim',
      commentPreview: 'A real comment.',
      isTeamMember: false,
      workspaceName: 'Acme',
      unsubscribeUrl: 'https://acme.test/u',
    })
    const [preview, result] = await Promise.all([
      previewing,
      real.then((r) => {
        release()
        return r
      }),
    ])
    expect(result.sent).toBe(true)
    expect(sendMailMock).toHaveBeenCalledTimes(1)
    expect(sendMailMock.mock.calls[0]![0].to).toBe('reader@example.test')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      emailType: 'NewCommentEmail',
      to: 'reader@example.test',
      purpose: 'feedback.new_comment',
      status: 'sent',
    })
    expect(preview.subject).toContain('Dark mode')
  })
})

describe('sendTestEmail', () => {
  it('sends to the given address only, whatever the sender was told', async () => {
    const { result, subject } = await sendTestEmail(sealedTo('admin@acme.test'), sendComment)
    expect(result.sent).toBe(true)
    expect(subject).toContain('Dark mode')
    expect(sendMailMock).toHaveBeenCalledTimes(1)
    expect(sendMailMock.mock.calls[0]![0].to).toBe('admin@acme.test')
    // Same From a real send of this email goes out with.
    expect(JSON.stringify(sendMailMock.mock.calls[0]![0].from)).toContain('noreply@example.com')
  })

  it('logs it as a test, not billable, with no purpose, and is not stopped by the switch', async () => {
    await sendTestEmail(sealedTo('admin@acme.test'), () =>
      email.sendChangelogPublishedEmail({
        to: 'subscriber@example.test',
        changelogTitle: 'May release',
        changelogUrl: 'https://acme.test/changelog',
        contentPreview: 'New things',
        workspaceName: 'Acme',
        unsubscribeUrl: 'https://acme.test/u',
      })
    )
    expect(asked).toEqual([])
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      emailType: TEMPLATE_TEST_EMAIL_TYPE,
      status: 'sent',
      billable: false,
      purpose: null,
      to: 'admin@acme.test',
    })
    expect(TEMPLATE_TEST_EMAIL_TYPE).not.toBe('ChangelogPublishedEmail')
    expect(email.METERED_EMAIL_TYPES as readonly string[]).not.toContain(TEMPLATE_TEST_EMAIL_TYPE)
  })

  it('reports nothing sent when no provider is configured', async () => {
    delete process.env.EMAIL_SMTP_HOST
    const { result } = await sendTestEmail(sealedTo('admin@acme.test'), sendComment)
    expect(result).toMatchObject({ sent: false, reason: 'no_provider' })
    expect(sendMailMock).not.toHaveBeenCalled()
  })
})

it('escapes workflow text and links to signed-in settings without a mute action', async () => {
  const preview = await previewEmail(() =>
    email.sendWorkflowNotificationEmail({
      to: 'agent@example.test',
      workspaceName: 'Support',
      workflowName: '<Help>\r\nBcc: test',
      message: '<img src=x> & {name}',
      inboxUrl: 'https://example.test/admin/inbox?i=test',
      preferencesUrl: 'https://example.test/admin/settings/notifications#workflow_1',
    })
  )
  expect(preview.subject).toBe('Workflow notification')
  expect(preview.html).toContain('&lt;img src=x&gt; &amp; {name}')
  expect(preview.html).toContain('&lt;Help&gt;')
  expect(preview.html).toContain('/admin/settings/notifications#workflow_1')
  expect(preview.text).toContain('Open inbox')
})
