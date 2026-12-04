import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock the email package before importing the handler
vi.mock('@quackback/email', () => ({
  sendStatusChangeEmail: vi.fn(),
  sendNewCommentEmail: vi.fn(),
  sendChangelogPublishedEmail: vi.fn(),
  sendPostMentionEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendTicketEventEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendNoteMentionEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendStatusIncidentPublishedEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendStatusMaintenanceScheduledEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendStatusIncidentUpdateEmail: vi.fn().mockResolvedValue({ sent: true }),
  sendModerationDecisionEmail: vi.fn().mockResolvedValue({ sent: true }),
}))

/**
 * The sending-identity guard, re-asked at SEND time.
 *
 * The target builder resolved a From when the event was enqueued; this hook
 * runs after the queue, which can be minutes later and is certainly after a
 * scheduled re-check could have un-verified the domain. Mocked here so this
 * suite can pin THAT the guard runs and that its answer is what goes out — the
 * rule it applies has its own tests.
 */
const permittedSendingIdentity = vi.fn<(from: string | null) => Promise<string | null>>(
  async (from) => from
)
vi.mock('@/lib/server/domains/channel-accounts/outbound-identity', () => ({
  permittedSendingIdentity: (from: string | null) => permittedSendingIdentity(from),
}))

const { emailBudgetAvailable } = vi.hoisted(() => ({
  emailBudgetAvailable: vi.fn(async () => true),
}))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({
  emailBudgetAvailable: () => emailBudgetAvailable(),
}))

const { recordSkippedBroadcast } = vi.hoisted(() => ({
  recordSkippedBroadcast: vi.fn(async (_eventId: string): Promise<boolean | null> => null),
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.broadcasts', () => ({
  recordSkippedBroadcast: (eventId: string) => recordSkippedBroadcast(eventId),
}))

/** The workspace email switches: on unless a test turns one off or breaks the read. */
const switches = vi.hoisted(() => ({
  off: new Set<string>(),
  unreadable: false,
  asked: [] as string[],
  skipped: [] as unknown[],
}))
vi.mock('@/lib/server/domains/settings/settings.email-switches', () => ({
  isEmailPurposeOn: async (purpose: string) => {
    switches.asked.push(purpose)
    if (switches.unreadable)
      throw Object.assign(new Error('switch unreadable'), {
        code: 'EMAIL_SWITCH_UNREADABLE',
        status: 503,
      })
    return !switches.off.has(purpose)
  },
}))
vi.mock('@/lib/server/email/email-log.sink', () => ({
  recordSwitchedOffEmail: async (entry: unknown) => {
    switches.skipped.push(entry)
  },
}))

/**
 * The `email` child logger, observed: the real logger with only this handler's
 * warn and error spied, so the level a failed send is reported at is readable.
 */
const emailLog = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }))
vi.mock('@/lib/server/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/logger')>()
  const realChild = actual.logger.child.bind(actual.logger)
  const logger = Object.create(actual.logger)
  logger.child = (bindings: Record<string, unknown>) => {
    const child = realChild(bindings)
    if (bindings.component !== 'email') return child
    return Object.assign(Object.create(child), { warn: emailLog.warn, error: emailLog.error })
  }
  return { ...actual, logger }
})

// Threading helpers are pure but read env-derived domains; force a known domain
// so the created-root Message-ID assertion is deterministic.
vi.stubEnv('EMAIL_FROM', 'Support <support@acme.test>')

import { emailHook } from '../handlers/email'
// The real error class, from the transport module rather than the mocked
// package entry: a hand-written stand-in for it stops tracking the shape the
// moment the shape changes, which is how the classification regression this
// guards against went unnoticed.
import { SesEmailError } from '@quackback/email/ses'
import { currentEmailIdempotencyKey } from '@quackback/email/idempotency'
import {
  sendStatusChangeEmail,
  sendNewCommentEmail,
  sendChangelogPublishedEmail,
  sendPostMentionEmail,
  sendTicketEventEmail,
  sendNoteMentionEmail,
  sendStatusIncidentPublishedEmail,
  sendStatusMaintenanceScheduledEmail,
  sendStatusIncidentUpdateEmail,
  sendModerationDecisionEmail,
} from '@quackback/email'
import type {
  EmailTarget,
  EmailConfig,
  TicketEmailConfig,
  NoteMentionEmailConfig,
} from '../hook-types'
import type { EventData } from '../types'

const mockStatusChangeEmail = vi.mocked(sendStatusChangeEmail)
const mockNewCommentEmail = vi.mocked(sendNewCommentEmail)
const mockChangelogPublishedEmail = vi.mocked(sendChangelogPublishedEmail)
const mockPostMentionEmail = vi.mocked(sendPostMentionEmail)
const mockTicketEventEmail = vi.mocked(sendTicketEventEmail)
const mockNoteMentionEmail = vi.mocked(sendNoteMentionEmail)

// The email handler only reads event.type, so data is irrelevant for these tests
const statusChangedEvent = {
  id: 'evt-test',
  type: 'post.status_changed',
  timestamp: new Date().toISOString(),
  actor: { type: 'user', displayName: 'Test User' },
} as EventData

const commentCreatedEvent = {
  id: 'evt-test',
  type: 'comment.created',
  timestamp: new Date().toISOString(),
  actor: { type: 'user', displayName: 'Test User' },
} as EventData

const postCreatedEvent = {
  id: 'evt-test',
  type: 'post.created',
  timestamp: new Date().toISOString(),
  actor: { type: 'user', displayName: 'Test User' },
} as EventData

const baseTarget: EmailTarget = {
  // The delivery handler receives an address that was already resolved at
  // construction; the brand does not survive the outbox's JSON round trip, so
  // a fixture asserts it the same way the handler does.
  email: 'user@example.com' as EmailTarget['email'],
  unsubscribeUrl: 'https://example.com/unsubscribe',
}

const baseConfig = {
  workspaceName: 'TestWorkspace',
  postUrl: 'https://example.com/post/1',
  postTitle: 'Test Post',
  logoUrl: 'https://example.com/logo.png',
} satisfies EmailConfig

describe('emailHook', () => {
  beforeEach(() => {
    emailBudgetAvailable.mockReset()
    emailBudgetAvailable.mockResolvedValue(true)
  })

  describe('idempotency', () => {
    // The key a provider dedupes on, read from inside the send exactly as the
    // transport reads it.
    async function keyFor(jobId: string | undefined): Promise<string | undefined> {
      let seen: string | undefined
      mockStatusChangeEmail.mockImplementationOnce(async () => {
        seen = currentEmailIdempotencyKey()
        return { sent: true }
      })
      await emailHook.run(
        statusChangedEvent,
        baseTarget,
        { ...baseConfig, previousStatus: 'open', newStatus: 'in_progress' },
        jobId === undefined ? undefined : { jobId }
      )
      return seen
    }

    it('sends the same key on every attempt of one hook job, and a new one per job', async () => {
      const first = await keyFor('evt-1:email:user@example.com')
      const retry = await keyFor('evt-1:email:user@example.com')
      const other = await keyFor('evt-2:email:user@example.com')
      expect(first).toMatch(/^qb-[0-9a-f]{64}$/)
      expect(retry).toBe(first)
      expect(other).toMatch(/^qb-[0-9a-f]{64}$/)
      expect(other).not.toBe(first)
    })

    it('sends no key for a run with no job id', async () => {
      expect(await keyFor(undefined)).toBeUndefined()
    })
  })

  describe('when email is configured (sent: true)', () => {
    it('sends status change email and returns success', async () => {
      mockStatusChangeEmail.mockResolvedValue({ sent: true })

      const result = await emailHook.run(statusChangedEvent, baseTarget, {
        ...baseConfig,
        previousStatus: 'open',
        newStatus: 'in_progress',
      })

      expect(result).toEqual({ success: true })
      expect(mockStatusChangeEmail).toHaveBeenCalledWith({
        i18n: expect.objectContaining({ lang: 'en' }),
        to: 'user@example.com',
        postTitle: 'Test Post',
        postUrl: 'https://example.com/post/1',
        previousStatus: 'open',
        newStatus: 'in_progress',
        // No isPostAuthor on the config (a job queued before it existed): a follower.
        isPostAuthor: false,
        workspaceName: 'TestWorkspace',
        unsubscribeUrl: 'https://example.com/unsubscribe',
        logoUrl: 'https://example.com/logo.png',
        // No name for the platform address: the email package names it for
        // `workspaceName` (platform-display-name.test.ts).
        fromDisplayName: undefined,
      })
    })

    it('sends new comment email and returns success', async () => {
      mockNewCommentEmail.mockResolvedValue({ sent: true })

      const result = await emailHook.run(commentCreatedEvent, baseTarget, {
        ...baseConfig,
        commenterName: 'Commenter',
        commentPreview: 'Hello',
        isTeamMember: true,
      })

      expect(result).toEqual({ success: true })
      expect(mockNewCommentEmail).toHaveBeenCalledWith({
        i18n: expect.objectContaining({ lang: 'en' }),
        to: 'user@example.com',
        postTitle: 'Test Post',
        postUrl: 'https://example.com/post/1',
        commenterName: 'Commenter',
        commentPreview: 'Hello',
        isTeamMember: true,
        isPostAuthor: false,
        workspaceName: 'TestWorkspace',
        unsubscribeUrl: 'https://example.com/unsubscribe',
        logoUrl: 'https://example.com/logo.png',
        // No name for the platform address: the email package names it for
        // `workspaceName` (platform-display-name.test.ts).
        fromDisplayName: undefined,
      })
    })
    it('sends changelog published email with the full rendered body and returns success', async () => {
      mockChangelogPublishedEmail.mockResolvedValue({ sent: true })
      const changelogPublishedEvent = {
        id: 'evt-test',
        type: 'changelog.published',
        timestamp: new Date().toISOString(),
        actor: { type: 'user', displayName: 'Test User' },
      } as EventData

      const result = await emailHook.run(changelogPublishedEvent, baseTarget, {
        workspaceName: 'TestWorkspace',
        logoUrl: 'https://example.com/logo.png',
        changelogTitle: 'May Release',
        changelogUrl: 'https://example.com/changelog/changelog_01',
        contentPreview: 'short preview',
        contentHtml: '<p>Intro</p><p><img src="https://example.com/x.png" alt="Shot" /></p>',
      })

      expect(result).toEqual({ success: true })
      expect(mockChangelogPublishedEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'user@example.com',
          changelogTitle: 'May Release',
          changelogUrl: 'https://example.com/changelog/changelog_01',
          contentPreview: 'short preview',
          contentHtml: '<p>Intro</p><p><img src="https://example.com/x.png" alt="Shot" /></p>',
        })
      )
    })

    it('skips changelog mail when the monthly broadcast budget is exhausted', async () => {
      mockChangelogPublishedEmail.mockClear()
      emailBudgetAvailable.mockResolvedValueOnce(false)
      const changelogPublishedEvent = {
        id: 'evt-test',
        type: 'changelog.published',
        timestamp: new Date().toISOString(),
        actor: { type: 'user', displayName: 'Test User' },
      } as EventData

      const result = await emailHook.run(changelogPublishedEvent, baseTarget, {
        workspaceName: 'TestWorkspace',
        changelogTitle: 'May Release',
        changelogUrl: 'https://example.com/changelog/changelog_01',
      })

      expect(result).toEqual({ success: true })
      expect(mockChangelogPublishedEmail).not.toHaveBeenCalled()
    })

    it('a broadcast the workspace turned off is skipped before the budget, so it is not counted', async () => {
      mockChangelogPublishedEmail.mockClear()
      recordSkippedBroadcast.mockReset()
      emailBudgetAvailable.mockReset()
      emailBudgetAvailable.mockResolvedValue(false)
      switches.off = new Set(['changelog.new_entry'])
      switches.skipped = []
      try {
        const event = {
          id: 'evt-switched-off',
          type: 'changelog.published',
          timestamp: new Date().toISOString(),
          actor: { type: 'user', displayName: 'Test User' },
        } as EventData
        const result = await emailHook.run(event, baseTarget, {
          workspaceName: 'TestWorkspace',
          changelogTitle: 'May',
          changelogUrl: 'u',
        })
        expect(result).toEqual({ success: true })
        expect(emailBudgetAvailable).not.toHaveBeenCalled()
        expect(recordSkippedBroadcast).not.toHaveBeenCalled()
        expect(mockChangelogPublishedEmail).not.toHaveBeenCalled()
        expect(switches.skipped).toEqual([
          {
            emailType: 'ChangelogPublishedEmail',
            to: baseTarget.email,
            purpose: 'changelog.new_entry',
          },
        ])
      } finally {
        switches.off = new Set()
      }
    })

    it('a status notice waits (retries) when its switch cannot be read', async () => {
      switches.unreadable = true
      try {
        const event = {
          id: 'evt-unreadable',
          type: 'status.incident_created',
          timestamp: new Date().toISOString(),
          actor: { type: 'user', displayName: 'Test User' },
        } as EventData
        const result = await emailHook.run(event, baseTarget, { workspaceName: 'W' })
        expect(result).toMatchObject({ success: false, shouldRetry: true })
        expect(vi.mocked(sendStatusIncidentPublishedEmail)).not.toHaveBeenCalled()
      } finally {
        switches.unreadable = false
      }
    })

    it('records a skipped broadcast and warns once per broadcast, not per recipient', async () => {
      emailLog.warn.mockClear()
      recordSkippedBroadcast.mockReset()
      recordSkippedBroadcast.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
      emailBudgetAvailable.mockResolvedValue(false)
      const event = {
        id: 'evt-broadcast-1',
        type: 'changelog.published',
        timestamp: new Date().toISOString(),
        actor: { type: 'user', displayName: 'Test User' },
      } as EventData
      const config = { workspaceName: 'TestWorkspace', changelogTitle: 'May', changelogUrl: 'u' }

      await emailHook.run(event, baseTarget, config)
      await emailHook.run(event, baseTarget, config)

      expect(recordSkippedBroadcast).toHaveBeenCalledTimes(2)
      expect(recordSkippedBroadcast).toHaveBeenCalledWith('evt-broadcast-1')
      const warned = emailLog.warn.mock.calls.filter(
        ([fields]) => (fields as { broadcast_skipped?: boolean }).broadcast_skipped === true
      )
      expect(warned).toHaveLength(1)
      expect(warned[0][0]).toMatchObject({
        event_type: 'changelog.published',
        event_id: 'evt-broadcast-1',
      })
    })

    it('warns on every delivery when the skipped broadcast cannot be recorded', async () => {
      emailLog.warn.mockClear()
      recordSkippedBroadcast.mockReset()
      recordSkippedBroadcast.mockResolvedValue(null)
      emailBudgetAvailable.mockResolvedValue(false)
      const event = {
        id: 'evt-broadcast-2',
        type: 'changelog.published',
        timestamp: new Date().toISOString(),
        actor: { type: 'user', displayName: 'Test User' },
      } as EventData
      const config = { workspaceName: 'TestWorkspace', changelogTitle: 'May', changelogUrl: 'u' }

      await emailHook.run(event, baseTarget, config)
      await emailHook.run(event, baseTarget, config)

      const warned = emailLog.warn.mock.calls.filter(
        ([fields]) => (fields as { broadcast_skipped?: boolean }).broadcast_skipped === true
      )
      expect(warned).toHaveLength(2)
      expect(mockChangelogPublishedEmail).not.toHaveBeenCalled()
    })

    it('still sends feedback status mail when the broadcast budget is exhausted', async () => {
      emailBudgetAvailable.mockResolvedValueOnce(false)
      mockStatusChangeEmail.mockResolvedValue({ sent: true })

      const result = await emailHook.run(statusChangedEvent, baseTarget, {
        ...baseConfig,
        previousStatus: 'open',
        newStatus: 'in_progress',
      })

      expect(result).toEqual({ success: true })
      expect(mockStatusChangeEmail).toHaveBeenCalled()
    })
  })

  describe('when email is not configured (sent: false)', () => {
    it('returns success without error for status change', async () => {
      mockStatusChangeEmail.mockResolvedValue({ sent: false })

      const result = await emailHook.run(statusChangedEvent, baseTarget, {
        ...baseConfig,
        previousStatus: 'open',
        newStatus: 'closed',
      })

      expect(result).toEqual({ success: true })
      expect(result.shouldRetry).toBeUndefined()
    })

    it('returns success without error for new comment', async () => {
      mockNewCommentEmail.mockResolvedValue({ sent: false })

      const result = await emailHook.run(commentCreatedEvent, baseTarget, {
        ...baseConfig,
        commenterName: 'Commenter',
        commentPreview: 'Hi',
      })

      expect(result).toEqual({ success: true })
      expect(result.shouldRetry).toBeUndefined()
    })
  })

  describe('error handling', () => {
    /**
     * The error the transport really throws, not an approximation of it. A
     * connection that is refused reaches the send path already wrapped: the
     * socket code survives on `code`, there is no HTTP status, and the wrapper
     * declares itself retryable. This hook reads `code`, so a transport that
     * dropped it in favour of the SDK's generic error name would make a network
     * blip look like a permanent failure and kill the job.
     */
    it('returns failure with shouldRetry for network errors', async () => {
      const error = new SesEmailError(
        'SES email send failed: connect ECONNREFUSED 127.0.0.1:443',
        null,
        'ECONNREFUSED',
        true
      )
      mockStatusChangeEmail.mockRejectedValue(error)

      const result = await emailHook.run(statusChangedEvent, baseTarget, {
        ...baseConfig,
        previousStatus: 'open',
        newStatus: 'closed',
      })

      expect(result.success).toBe(false)
      expect(result.error).toBe('SES email send failed: connect ECONNREFUSED 127.0.0.1:443')
      expect(result.shouldRetry).toBe(true)
    })

    /**
     * The same failure as it arrives if the transport keeps only the SDK's
     * error name. Nothing downstream can tell this from a rejected message, so
     * the job dies on the first blip — which is what this hook must never do
     * with a recoverable one.
     */
    it('would not retry the same failure stripped of its socket code', async () => {
      mockStatusChangeEmail.mockRejectedValue(
        new SesEmailError('SES email send failed: connect ECONNREFUSED', null, 'Error', false)
      )

      const result = await emailHook.run(statusChangedEvent, baseTarget, {
        ...baseConfig,
        previousStatus: 'open',
        newStatus: 'closed',
      })

      expect(result.shouldRetry).toBe(false)
    })

    it('returns failure without retry for non-retryable errors', async () => {
      mockNewCommentEmail.mockRejectedValue(new Error('Invalid template'))

      const result = await emailHook.run(commentCreatedEvent, baseTarget, {
        ...baseConfig,
        commenterName: 'X',
        commentPreview: 'Y',
      })

      expect(result.success).toBe(false)
      expect(result.error).toBe('Invalid template')
      expect(result.shouldRetry).toBe(false)
    })
  })

  /**
   * A throttled send on a bulk announcement is expected and retried by the
   * queue. It is a warning until the attempt that ends the job, so an error
   * line keeps meaning mail that did not go.
   */
  describe('log level of a failed send', () => {
    const statusConfig = { ...baseConfig, previousStatus: 'open', newStatus: 'closed' }
    const throttled = () =>
      new SesEmailError(
        'SES email send failed: Maximum sending rate exceeded.',
        429,
        'TooManyRequestsException',
        true
      )

    beforeEach(() => {
      emailLog.warn.mockClear()
      emailLog.error.mockClear()
    })

    it('warns about a throttled send the queue will try again', async () => {
      mockStatusChangeEmail.mockRejectedValue(throttled())
      const result = await emailHook.run(statusChangedEvent, baseTarget, statusConfig, {
        jobId: 'job-1',
        finalAttempt: false,
      })
      expect(result.shouldRetry).toBe(true)
      expect(emailLog.warn).toHaveBeenCalledWith(
        expect.objectContaining({ event_type: 'post.status_changed' }),
        'email send failed'
      )
      expect(emailLog.error).not.toHaveBeenCalled()
    })

    it('reports the same failure at error on the last attempt', async () => {
      mockStatusChangeEmail.mockRejectedValue(throttled())
      await emailHook.run(statusChangedEvent, baseTarget, statusConfig, {
        jobId: 'job-1',
        finalAttempt: true,
      })
      expect(emailLog.error).toHaveBeenCalledWith(expect.anything(), 'email send failed')
      expect(emailLog.warn).not.toHaveBeenCalled()
    })

    it('reports a failure no retry can fix at error, attempts left or not', async () => {
      mockStatusChangeEmail.mockRejectedValue(
        new SesEmailError('SES email send failed: not verified', 400, 'MessageRejected', false)
      )
      await emailHook.run(statusChangedEvent, baseTarget, statusConfig, {
        jobId: 'job-1',
        finalAttempt: false,
      })
      expect(emailLog.error).toHaveBeenCalledWith(expect.anything(), 'email send failed')
      expect(emailLog.warn).not.toHaveBeenCalled()
    })

    it('reports at error when the caller cannot say whether another attempt follows', async () => {
      mockStatusChangeEmail.mockRejectedValue(throttled())
      await emailHook.run(statusChangedEvent, baseTarget, statusConfig)
      expect(emailLog.error).toHaveBeenCalledWith(expect.anything(), 'email send failed')
    })
  })

  it('returns failure for unsupported event types', async () => {
    const result = await emailHook.run(postCreatedEvent, baseTarget, baseConfig)

    expect(result.success).toBe(false)
    expect(result.error).toContain('Unsupported event type')
  })
})

describe('emailHook — post.mentioned', () => {
  const mentionData = {
    postId: 'post_123',
    postTitle: 'Why we should add dark mode',
    postUrl: 'https://example.com/p/123',
    mentionedPrincipalId: 'principal_target',
    mentioningPrincipalId: 'principal_actor',
    excerpt: 'Hey @alice, what do you think?',
  }

  it('calls sendPostMentionEmail with the actor displayName when present', async () => {
    mockPostMentionEmail.mockClear()
    mockPostMentionEmail.mockResolvedValue({ sent: true })

    const event = {
      id: 'evt-mention-1',
      type: 'post.mentioned',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', displayName: 'Alex' },
      data: mentionData,
    } as unknown as EventData

    const result = await emailHook.run(event, baseTarget, baseConfig)

    expect(result).toEqual({ success: true })
    expect(mockPostMentionEmail).toHaveBeenCalledWith({
      i18n: expect.objectContaining({ lang: 'en' }),
      to: 'user@example.com',
      mentionerName: 'Alex',
      postTitle: 'Why we should add dark mode',
      excerpt: 'Hey @alice, what do you think?',
      postUrl: 'https://example.com/p/123',
      workspaceName: 'TestWorkspace',
      unsubscribeUrl: 'https://example.com/unsubscribe',
      logoUrl: 'https://example.com/logo.png',
      // No name for the platform address: the email package names it for
      // `workspaceName` (platform-display-name.test.ts).
      fromDisplayName: undefined,
    })
  })

  it('a comment mention links to the comment the target resolved', async () => {
    mockPostMentionEmail.mockClear()
    mockPostMentionEmail.mockResolvedValue({ sent: true })

    const event = {
      id: 'evt-comment-mention',
      type: 'comment.mentioned',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: 'principal_actor' },
      data: { ...mentionData, commentId: 'comment_9', isPrivate: false },
    } as unknown as EventData

    const result = await emailHook.run(event, baseTarget, {
      ...baseConfig,
      postUrl: 'https://example.com/p/123#comment-comment_9',
      mentionerName: 'Bea',
    })

    expect(result).toEqual({ success: true })
    expect(mockPostMentionEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        mentionerName: 'Bea',
        postTitle: 'Why we should add dark mode',
        excerpt: 'Hey @alice, what do you think?',
        postUrl: 'https://example.com/p/123#comment-comment_9',
      })
    )
  })

  it('names the mentioner the target resolved, as the relayed event carries no name', async () => {
    mockPostMentionEmail.mockClear()
    mockPostMentionEmail.mockResolvedValue({ sent: true })

    const event = {
      id: 'evt-mention-relayed',
      type: 'post.mentioned',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: 'principal_actor' },
      data: mentionData,
    } as unknown as EventData

    await emailHook.run(event, baseTarget, { ...baseConfig, mentionerName: 'Bea' })

    expect(mockPostMentionEmail).toHaveBeenCalledWith(
      expect.objectContaining({ mentionerName: 'Bea' })
    )
  })

  it('falls back to empty mentionerName when actor has no displayName', async () => {
    mockPostMentionEmail.mockClear()
    mockPostMentionEmail.mockResolvedValue({ sent: true })

    const event = {
      id: 'evt-mention-2',
      type: 'post.mentioned',
      timestamp: new Date().toISOString(),
      actor: { type: 'anonymous' },
      data: mentionData,
    } as unknown as EventData

    const result = await emailHook.run(event, baseTarget, baseConfig)

    expect(result).toEqual({ success: true })
    expect(mockPostMentionEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        mentionerName: '',
        excerpt: 'Hey @alice, what do you think?',
      })
    )
  })
})

describe('emailHook — ticket + SLA lifecycle', () => {
  const evt = (type: string): EventData =>
    ({
      id: 'evt-t',
      type,
      timestamp: new Date().toISOString(),
      actor: { type: 'user' },
    }) as EventData

  const ticketConfig = (
    over: Partial<TicketEmailConfig>
  ): TicketEmailConfig & Record<string, unknown> => ({
    kind: 'created',
    workspaceName: 'Acme',
    ticketLabel: '#1',
    title: 'Cannot log in',
    ticketId: 'ticket_1',
    ctaUrl: 'https://p/support/ticket/ticket_1',
    ...over,
  })

  beforeEach(() => {
    mockTicketEventEmail.mockClear()
    mockTicketEventEmail.mockResolvedValue({ sent: true })
    permittedSendingIdentity.mockReset().mockImplementation(async (from) => from)
  })

  it.each([
    ['ticket.created', 'created'],
    ['ticket.replied', 'reply'],
    ['ticket.status_changed', 'status_resolved'],
    ['ticket.assigned', 'assigned'],
    ['ticket.due_soon', 'due_soon'],
    ['ticket.overdue', 'overdue'],
    ['sla.approaching_breach', 'sla_warning'],
    ['sla.breached', 'sla_breach'],
  ] as const)('routes %s → sendTicketEventEmail(kind=%s)', async (type, kind) => {
    const config = kind.startsWith('sla')
      ? ticketConfig({
          kind,
          ticketId: undefined,
          ctaUrl: 'https://p/admin/inbox?i=conversation_1',
        })
      : ticketConfig({ kind })
    const result = await emailHook.run(evt(type), baseTarget, config)
    expect(result).toEqual({ success: true })
    expect(mockTicketEventEmail).toHaveBeenCalledTimes(1)
    expect(mockTicketEventEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'user@example.com', kind, ctaUrl: config.ctaUrl })
    )
  })

  it('created email carries the deterministic ticket root id as its own Message-ID', async () => {
    await emailHook.run(evt('ticket.created'), baseTarget, ticketConfig({ kind: 'created' }))
    expect(mockTicketEventEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        messageId: 'ticket-1@acme.test',
        inReplyTo: undefined,
        references: undefined,
      })
    )
  })

  it('a later ticket email mints a fresh Message-ID and References the root', async () => {
    await emailHook.run(evt('ticket.replied'), baseTarget, ticketConfig({ kind: 'reply' }))
    const args = mockTicketEventEmail.mock.calls[0][0]
    expect(args.messageId).toMatch(/^ticket-1\..+@acme\.test$/)
    expect(args.inReplyTo).toBe('ticket-1@acme.test')
    expect(args.references).toEqual(['ticket-1@acme.test'])
  })

  it.each([
    ['ticket.due_soon', 'due_soon'],
    ['ticket.overdue', 'overdue'],
  ] as const)('a %s alert threads on the ticket root', async (type, kind) => {
    await emailHook.run(
      evt(type),
      baseTarget,
      ticketConfig({ kind, ctaUrl: 'https://p/admin/inbox?i=ticket_1', dueLabel: 'Jul 17' })
    )
    const args = mockTicketEventEmail.mock.calls[0][0]
    expect(args.messageId).toMatch(/^ticket-1\..+@acme\.test$/)
    expect(args.references).toEqual(['ticket-1@acme.test'])
    expect(args.dueLabel).toBe('Jul 17')
  })

  it('sends a ticket email for the purpose its target names', async () => {
    await emailHook.run(
      evt('ticket.replied'),
      baseTarget,
      // The target's word wins over anything the config's shape suggests.
      ticketConfig({ kind: 'reply', purpose: 'tickets.reply', fromDisplayName: 'Acme' })
    )
    await emailHook.run(
      evt('ticket.replied'),
      baseTarget,
      ticketConfig({ kind: 'reply', purpose: 'support.team_reply' })
    )
    expect(mockTicketEventEmail.mock.calls.map((c) => c[0].purpose)).toEqual([
      'tickets.reply',
      'support.team_reply',
    ])
  })

  it('places a ticket email queued before purposes by its kind and audience', async () => {
    // The customer's config names its sender; a teammate's never does.
    await emailHook.run(
      evt('ticket.replied'),
      baseTarget,
      ticketConfig({ kind: 'reply', fromDisplayName: 'Acme' })
    )
    await emailHook.run(evt('ticket.replied'), baseTarget, ticketConfig({ kind: 'reply' }))
    await emailHook.run(evt('ticket.created'), baseTarget, ticketConfig({ kind: 'created' }))
    await emailHook.run(
      evt('ticket.status_changed'),
      baseTarget,
      ticketConfig({ kind: 'status_resolved' })
    )
    await emailHook.run(
      evt('sla.breached'),
      baseTarget,
      ticketConfig({ kind: 'sla_breach', ticketId: undefined })
    )
    expect(mockTicketEventEmail.mock.calls.map((c) => c[0].purpose)).toEqual([
      'support.team_reply',
      'tickets.reply',
      'tickets.received',
      'tickets.resolved_watching',
      'support.sla_breach',
    ])
  })

  it('an SLA email (no ticket id) threads on nothing', async () => {
    await emailHook.run(
      evt('sla.breached'),
      baseTarget,
      ticketConfig({ kind: 'sla_breach', ticketId: undefined })
    )
    const args = mockTicketEventEmail.mock.calls[0][0]
    expect(args.messageId).toBeUndefined()
    expect(args.inReplyTo).toBeUndefined()
    expect(args.references).toBeUndefined()
  })

  it('re-asks the guard at send time, and sends as the answer it gives', async () => {
    // Not the address the payload carried. Between enqueue and send, a domain
    // can stop being verified — the scheduled re-check demotes one whose
    // records have gone — and the send is the moment the claim is made.
    permittedSendingIdentity.mockResolvedValue('support@tenant-a.example')
    await emailHook.run(
      evt('ticket.created'),
      baseTarget,
      ticketConfig({ kind: 'created', from: 'stale@tenant-a.example' })
    )
    expect(permittedSendingIdentity).toHaveBeenCalledWith('stale@tenant-a.example')
    expect(mockTicketEventEmail).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'support@tenant-a.example' })
    )
  })

  it('falls back to the platform sender when the guard refuses', async () => {
    // A refusal is a fallback, not a dropped mail: the message still goes, from
    // an address that is honestly ours.
    permittedSendingIdentity.mockResolvedValue(null)
    await emailHook.run(
      evt('ticket.created'),
      baseTarget,
      ticketConfig({ kind: 'created', from: 'support@tenant-a.example' })
    )
    expect(mockTicketEventEmail).toHaveBeenCalledWith(expect.objectContaining({ from: undefined }))
  })

  it("keeps the workspace's display name through the send-time re-check", async () => {
    // Named on both sides of the guard: here on the address it permits, and by
    // the email package on the platform sender it falls back to.
    for (const answer of ['support@tenant-a.example', null]) {
      mockTicketEventEmail.mockClear()
      permittedSendingIdentity.mockResolvedValue(answer)
      await emailHook.run(
        evt('ticket.created'),
        baseTarget,
        ticketConfig({
          kind: 'created',
          from: 'support@tenant-a.example',
          fromDisplayName: 'Acme',
        })
      )
      expect(mockTicketEventEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          from: answer ?? undefined,
          // The platform sender is named for `workspaceName` by the email package.
          fromDisplayName: answer ? 'Acme' : undefined,
          workspaceName: 'Acme',
        })
      )
    }
  })

  it('sends agent-facing ticket mail from the platform address, carrying the workspace name', async () => {
    // No From and no name of its own: the platform address, which the email
    // package names for the workspace it is handed.
    await emailHook.run(evt('ticket.assigned'), baseTarget, ticketConfig({ kind: 'assigned' }))
    expect(permittedSendingIdentity).not.toHaveBeenCalled()
    expect(mockTicketEventEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: undefined,
        fromDisplayName: undefined,
        workspaceName: 'Acme',
      })
    )
  })

  it('still rejects a genuinely unsupported type', async () => {
    const result = await emailHook.run(
      { id: 'x', type: 'post.created', timestamp: '', actor: { type: 'user' } } as EventData,
      baseTarget,
      baseConfig
    )
    expect(result.success).toBe(false)
    expect(result.error).toContain('Unsupported event type')
  })
})

describe('emailHook — conversation.note_mentioned', () => {
  const noteMentionedEvent = {
    id: 'evt-note-mention',
    type: 'conversation.note_mentioned',
    timestamp: new Date().toISOString(),
    actor: { type: 'user', principalId: 'principal_author', displayName: 'Jane' },
    data: {
      conversationId: 'conversation_1',
      conversationMessageId: 'conversation_msg_1',
      mentionedPrincipalIds: ['principal_one'],
      authorName: 'Jane',
      preview: 'can you take a look at the refund policy here?',
    },
  } as unknown as EventData

  const noteMentionConfig: NoteMentionEmailConfig & Record<string, unknown> = {
    workspaceName: 'Acme Support',
    conversationId: 'conversation_1',
    authorName: 'Jane',
    preview: 'can you take a look at the refund policy here?',
    ctaUrl: 'https://w.example/admin/inbox?i=conversation_1',
    preferencesUrl: 'https://w.example/settings/preferences',
  }

  beforeEach(() => {
    mockNoteMentionEmail.mockClear()
    mockNoteMentionEmail.mockResolvedValue({ sent: true })
  })

  it('sends the note-mention alert with the author, preview and inbox link', async () => {
    const result = await emailHook.run(noteMentionedEvent, baseTarget, noteMentionConfig)

    expect(result).toEqual({ success: true })
    expect(mockNoteMentionEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'user@example.com',
        authorName: 'Jane',
        preview: 'can you take a look at the refund policy here?',
        conversationUrl: 'https://w.example/admin/inbox?i=conversation_1',
        workspaceName: 'Acme Support',
        preferencesUrl: 'https://w.example/settings/preferences',
        logoUrl: undefined,
      })
    )
  })

  it('mints a fresh Message-ID and References the conversation note-thread root', async () => {
    await emailHook.run(noteMentionedEvent, baseTarget, noteMentionConfig)
    const args = mockNoteMentionEmail.mock.calls[0][0]
    expect(args.messageId).toMatch(/^note\.1\..+@acme\.test$/)
    expect(args.inReplyTo).toBe('note.1@acme.test')
    expect(args.references).toEqual(['note.1@acme.test'])
  })

  it('threads every alert on one conversation together while keeping ids unique', async () => {
    await emailHook.run(noteMentionedEvent, baseTarget, noteMentionConfig)
    await emailHook.run(noteMentionedEvent, baseTarget, noteMentionConfig)
    const [first, second] = mockNoteMentionEmail.mock.calls.map((c) => c[0])
    expect(first.messageId).not.toBe(second.messageId)
    expect(first.references).toEqual(second.references)
  })

  it('threads on nothing when the config carries no conversation id', async () => {
    await emailHook.run(noteMentionedEvent, baseTarget, {
      ...noteMentionConfig,
      conversationId: '',
    })
    const args = mockNoteMentionEmail.mock.calls[0][0]
    expect(args.messageId).toBeUndefined()
    expect(args.inReplyTo).toBeUndefined()
    expect(args.references).toBeUndefined()
  })

  it('reports success without sending when email is not configured', async () => {
    mockNoteMentionEmail.mockResolvedValue({ sent: false })
    expect(await emailHook.run(noteMentionedEvent, baseTarget, noteMentionConfig)).toEqual({
      success: true,
    })
  })
})

describe('emailHook: feedback, changelog and status senders', () => {
  const mocks = {
    'post.status_changed': vi.mocked(sendStatusChangeEmail),
    'comment.created': vi.mocked(sendNewCommentEmail),
    'post.mentioned': vi.mocked(sendPostMentionEmail),
    'changelog.published': vi.mocked(sendChangelogPublishedEmail),
    'status.incident_created': vi.mocked(sendStatusIncidentPublishedEmail),
    'status.maintenance_scheduled': vi.mocked(sendStatusMaintenanceScheduledEmail),
    'status.incident_updated': vi.mocked(sendStatusIncidentUpdateEmail),
    'post.approved': vi.mocked(sendModerationDecisionEmail),
    'comment.rejected': vi.mocked(sendModerationDecisionEmail),
  } as const
  const event = (type: string) =>
    ({
      id: 'evt-sender',
      type,
      timestamp: new Date().toISOString(),
      actor: { type: 'user', displayName: 'Sam' },
      data: { postTitle: 'Dark mode', excerpt: '', postUrl: 'https://p/1' },
    }) as unknown as EventData
  const config = {
    ...baseConfig,
    workspaceName: 'Acme',
    previousStatus: 'open',
    newStatus: 'planned',
    commenterName: 'Sam',
    commentPreview: 'Nice',
    changelogTitle: 'May',
    changelogUrl: 'https://p/changelog',
    incidentTitle: 'API errors',
    incidentUrl: 'https://p/status/1',
    statusLabel: 'Investigating',
    from: 'updates@acme.example',
    fromDisplayName: 'Acme Updates',
  }

  beforeEach(() => {
    emailBudgetAvailable.mockResolvedValue(true)
    for (const mock of Object.values(mocks)) mock.mockReset().mockResolvedValue({ sent: true })
    permittedSendingIdentity.mockReset().mockImplementation(async (from) => from)
  })

  it.each(Object.keys(mocks))(
    '%s sends from the re-checked address under its sender name',
    async (type) => {
      permittedSendingIdentity.mockResolvedValue('updates@acme.example')
      const result = await emailHook.run(event(type), baseTarget, config)
      expect(result).toEqual({ success: true })
      expect(permittedSendingIdentity).toHaveBeenCalledWith('updates@acme.example')
      expect(mocks[type as keyof typeof mocks]).toHaveBeenCalledWith(
        expect.objectContaining({ from: 'updates@acme.example', fromDisplayName: 'Acme Updates' })
      )
    }
  )

  it.each(Object.keys(mocks))(
    '%s falls back to the platform address under the workspace name when refused',
    async (type) => {
      permittedSendingIdentity.mockResolvedValue(null)
      await emailHook.run(event(type), baseTarget, config)
      expect(mocks[type as keyof typeof mocks]).toHaveBeenCalledWith(
        expect.objectContaining({
          from: undefined,
          fromDisplayName: undefined,
          workspaceName: 'Acme',
        })
      )
    }
  )

  it.each(Object.keys(mocks))(
    '%s sends from the platform under the workspace name with no address resolved',
    async (type) => {
      const { from: _from, fromDisplayName: _name, ...withoutSender } = config
      await emailHook.run(event(type), baseTarget, withoutSender)
      expect(mocks[type as keyof typeof mocks]).toHaveBeenCalledWith(
        expect.objectContaining({
          from: undefined,
          fromDisplayName: undefined,
          workspaceName: 'Acme',
        })
      )
    }
  )
})

describe('emailHook: an incident update posted with "Notify subscribers"', () => {
  const mock = vi.mocked(sendStatusIncidentUpdateEmail)
  const event = (data: Record<string, unknown>) =>
    ({
      id: 'evt-update',
      type: 'status.incident_updated',
      timestamp: new Date().toISOString(),
      actor: { type: 'user', displayName: 'Sam' },
      data: { incidentId: 'status_incident_1', updateId: 'status_update_1', ...data },
    }) as unknown as EventData
  const config = {
    workspaceName: 'Acme',
    incidentTitle: 'API errors',
    incidentUrl: 'https://acme.example.com/status/status_incident_1',
    impact: 'major',
    statusLabel: 'Resolved',
    incidentStatus: 'resolved',
    body: 'All fixed.',
    affectedComponents: [{ name: 'API', status: 'Operational', statusKey: 'operational' }],
  }

  beforeEach(() => {
    emailBudgetAvailable.mockResolvedValue(true)
    mock.mockReset().mockResolvedValue({ sent: true })
  })

  it('sends the Resolved copy for an incident update that resolves it', async () => {
    const result = await emailHook.run(
      event({ kind: 'incident', status: 'resolved' }),
      baseTarget,
      config
    )
    expect(result).toEqual({ success: true })
    expect(mock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: baseTarget.email,
        kind: 'resolved',
        incidentTitle: 'API errors',
        impact: 'major',
        statusLabel: 'Resolved',
        body: 'All fixed.',
        affectedComponents: [{ name: 'API', status: 'Operational' }],
        incidentUrl: 'https://acme.example.com/status/status_incident_1',
        unsubscribeUrl: baseTarget.unsubscribeUrl,
      })
    )
  })

  it('sends the update copy for any other update', async () => {
    await emailHook.run(event({ kind: 'incident', status: 'identified' }), baseTarget, {
      ...config,
      statusLabel: 'Identified',
      incidentStatus: 'identified',
    })
    expect(mock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'update', statusLabel: 'Identified' })
    )
  })

  it('sends the update copy, labelled maintenance, for a maintenance window', async () => {
    await emailHook.run(event({ kind: 'maintenance', status: 'completed' }), baseTarget, {
      ...config,
      impact: 'maintenance',
      statusLabel: 'Completed',
      incidentStatus: 'completed',
    })
    expect(mock).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'update', impact: 'maintenance' })
    )
  })

  it('sends nothing, and says so, while status emails are switched off', async () => {
    switches.off = new Set(['status.incident_or_maintenance'])
    switches.skipped = []
    try {
      const result = await emailHook.run(
        event({ kind: 'incident', status: 'resolved' }),
        baseTarget,
        config
      )
      expect(result).toEqual({ success: true })
      expect(mock).not.toHaveBeenCalled()
      expect(switches.skipped).toEqual([
        {
          emailType: 'StatusIncidentUpdateEmail',
          to: baseTarget.email,
          purpose: 'status.incident_or_maintenance',
        },
      ])
    } finally {
      switches.off = new Set()
    }
  })

  it('counts against the broadcast budget, and skips when it is spent', async () => {
    emailBudgetAvailable.mockResolvedValueOnce(false)
    await emailHook.run(event({ kind: 'incident', status: 'resolved' }), baseTarget, config)
    expect(mock).not.toHaveBeenCalled()
  })

  it('sends one update to one person under one provider key across retries', async () => {
    const keys: Array<string | undefined> = []
    mock.mockImplementation(async () => {
      keys.push(currentEmailIdempotencyKey())
      return { sent: true }
    })
    const jobId = 'evt-update:email:user@example.com'
    await emailHook.run(event({ kind: 'incident', status: 'resolved' }), baseTarget, config, {
      jobId,
    })
    await emailHook.run(event({ kind: 'incident', status: 'resolved' }), baseTarget, config, {
      jobId,
    })
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe(keys[0])
  })
})

describe('emailHook: the team decision on a held item', () => {
  const mock = vi.mocked(sendModerationDecisionEmail)
  const event = (type: string) =>
    ({
      id: 'evt-moderation',
      type,
      timestamp: new Date().toISOString(),
      actor: { type: 'user', principalId: 'principal_mod' },
      data: {},
    }) as unknown as EventData

  beforeEach(() => {
    mock.mockReset().mockResolvedValue({ sent: true })
    permittedSendingIdentity.mockReset().mockImplementation(async (from) => from)
  })

  it('sends what was decided on which item, with the unsubscribe link', async () => {
    const result = await emailHook.run(event('post.rejected'), baseTarget, {
      workspaceName: 'Acme',
      item: 'post',
      decision: 'rejected',
      postTitle: 'Dark mode',
      preferencesUrl: 'https://p/settings/preferences',
    })
    expect(result).toEqual({ success: true })
    expect(mock).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'user@example.com',
        item: 'post',
        decision: 'rejected',
        postTitle: 'Dark mode',
        postUrl: undefined,
        unsubscribeUrl: 'https://example.com/unsubscribe',
      })
    )
  })
})
