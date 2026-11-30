import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as email from '../index'
import type { EmailLogSinkEntry, EmailPurposeId } from '../index'
import { sealedTo } from './brands'

/**
 * The workspace switch is checked again at delivery, so a send queued before a
 * workspace turned its email off does not go out. The gate the workspace
 * process installs answers per purpose; a skipped send is logged with why.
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
let asked: (EmailPurposeId | null)[]
const saved: Record<string, string | undefined> = {}

beforeEach(() => {
  entries = []
  asked = []
  email.setEmailLogSink((entry) => {
    entries.push(entry)
  })
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
})

afterEach(() => {
  email.setEmailLogSink(null)
  email.setEmailPurposeGate(null)
  for (const key of ENV_KEYS) {
    if (saved[key] !== undefined) process.env[key] = saved[key]
    else delete process.env[key]
  }
})

const to = sealedTo('person@example.test')

const sendChangelog = () =>
  email.sendChangelogPublishedEmail({
    to,
    changelogTitle: 'May release',
    changelogUrl: 'https://acme.test/changelog',
    contentPreview: 'New things',
    workspaceName: 'Acme',
    unsubscribeUrl: 'https://acme.test/u',
  })

const ticketBase = {
  to,
  ticketLabel: '#1',
  title: 'Broken',
  workspaceName: 'Acme',
  ctaUrl: 'https://acme.test/t/1',
}

/** A gate with only the listed purposes off, recording what it was asked. */
function gateOff(...off: EmailPurposeId[]) {
  email.setEmailPurposeGate(async (purpose) => {
    asked.push(purpose)
    return !off.includes(purpose)
  })
}

describe('the workspace email switch at delivery', () => {
  it('skips a purpose the workspace turned off and logs it as skipped with the reason', async () => {
    gateOff('changelog.new_entry')
    const result = await sendChangelog()
    expect(result).toEqual({ sent: false, reason: 'workspace_off' })
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      status: 'skipped',
      error: 'workspace_off',
      purpose: 'changelog.new_entry',
      emailType: 'ChangelogPublishedEmail',
      billable: false,
    })
  })

  it('carries on to the provider when the purpose is on', async () => {
    gateOff('feedback.new_comment')
    const result = await sendChangelog()
    // The console rung: no provider here, so it is logged as a preview.
    expect(result).toEqual({ sent: false, reason: 'no_provider' })
    expect(asked).toEqual(['changelog.new_entry'])
  })

  it('tells two purposes of one template apart', async () => {
    gateOff('tickets.resolved')
    const customer = await email.sendTicketEventEmail({
      ...ticketBase,
      kind: 'status_resolved',
      purpose: 'tickets.resolved',
    })
    const watcher = await email.sendTicketEventEmail({
      ...ticketBase,
      kind: 'status_resolved',
      purpose: 'tickets.resolved_watching',
    })
    expect(customer.reason).toBe('workspace_off')
    expect(watcher.reason).toBe('no_provider')
  })

  it('never asks about a locked purpose', async () => {
    email.setEmailPurposeGate(async (purpose) => {
      asked.push(purpose)
      return false
    })
    const magic = await email.sendMagicLinkEmail({
      to,
      signInUrl: 'https://acme.test/s',
      code: '123456',
      workspaceName: 'Acme',
    })
    const reply = await email.sendTicketEventEmail({
      ...ticketBase,
      kind: 'reply',
      purpose: 'support.team_reply',
    })
    expect(magic.reason).toBe('no_provider')
    expect(reply.reason).toBe('no_provider')
    expect(asked).toEqual([])
  })

  describe('when the gate fails', () => {
    beforeEach(() => {
      email.setEmailPurposeGate(async () => {
        throw new Error('settings unavailable')
      })
    })

    it('sends an email that is on by default', async () => {
      const result = await email.sendTicketEventEmail({
        ...ticketBase,
        kind: 'reply',
        purpose: 'tickets.reply',
      })
      expect(result.reason).toBe('no_provider')
      expect(entries[0].status).toBe('skipped')
      expect(entries[0].error).toBeUndefined()
    })

    it('does not send an email that is off by default (the automatic reply)', async () => {
      const result = await email.sendConversationAutoAckEmail({
        to,
        workspaceName: 'Acme',
        conversationSubject: 'Help',
      })
      expect(result).toEqual({ sent: false, reason: 'workspace_off' })
      expect(entries[0]).toMatchObject({ status: 'skipped', error: 'workspace_off' })
    })

    it('throws a retryable error for a subscriber broadcast, so the job tries again', async () => {
      await expect(sendChangelog()).rejects.toMatchObject({
        code: 'EMAIL_SWITCH_UNREADABLE',
        status: 503,
      })
      expect(entries).toEqual([])
    })
  })

  it('sends a ticket email whose purpose this version does not know', async () => {
    gateOff('tickets.resolved')
    const result = await email.sendTicketEventEmail({
      ...ticketBase,
      kind: 'status_resolved',
      purpose: 'tickets.renamed' as never,
    })
    expect(result.reason).toBe('no_provider')
    expect(asked).toEqual([])
  })

  it('sends everything when no gate is installed', async () => {
    const result = await sendChangelog()
    expect(result.reason).toBe('no_provider')
  })
})
