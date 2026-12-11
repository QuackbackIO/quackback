/**
 * Fitting an inbound email's body to what one message holds.
 *
 * A message written in a composer is capped at the chat limit. A message that
 * arrived by email is not chat: people write long emails, and an email the
 * sender's server already accepted cannot be handed back for shortening. So
 * the email paths store up to `MAX_EMAIL_MESSAGE_LENGTH` characters, which
 * covers every email a person writes.
 *
 * A body longer than that is machine-sized (a pasted log, a thread whose
 * quoted history could not be told apart from the reply). It is not refused,
 * because a refusal here is a lost email. The message keeps the start of it,
 * the whole text is stored as an attached text file, and the message is marked
 * so the inbox can say so. Only when the file cannot be stored (no file
 * storage, or the store failed) is the rest of the text dropped, and the mark
 * says that instead.
 *
 * The bound exists for the database, not for taste: `conversation_messages`
 * builds a full-text vector from `content` in the insert, Postgres refuses a
 * vector over 1 MB, and a refused insert would fail the delivery every time it
 * is retried. At this bound the vector stays under half of that whatever the
 * text is made of (pinned in email-long-reply.db.test.ts).
 */
import type { PrincipalId } from '@quackback/ids'
import type { ConversationAttachment, ConversationMessageMetadata } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import type { TiptapContent } from '@/lib/shared/db-types'
import {
  MAX_CONVERSATION_ATTACHMENTS,
  MAX_EMAIL_MESSAGE_LENGTH,
} from '@/lib/shared/conversation/types'
import { storeFile, attachmentFromFile } from '@/lib/server/domains/files/files.service'
import { isS3Usable } from '@/lib/server/storage/s3'
import { logger } from '@/lib/server/logger'
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import type {
  ConversationAuthorInput,
  SendVisitorMessageInput,
  SendVisitorMessageResult,
} from './conversation.types'

const log = logger.child({ component: 'conversation-email-inbound' })

/** The attached file a cut email's whole text is kept in. */
export const FULL_EMAIL_TEXT_FILE_NAME = 'full-email.txt'

export interface FittedEmailBody {
  content: string
  attachments: ConversationAttachment[]
  /** Set only for a body that was over the bound; spread into the message's
   *  metadata. */
  metadata: Pick<ConversationMessageMetadata, 'emailBodyCut'>
}

/** The first `limit` UTF-16 units of `text`, never ending on half a surrogate
 *  pair: a lone high surrogate is not valid text and Postgres refuses it. */
function cutOnCodePoint(text: string, limit: number): string {
  if (text.length <= limit) return text
  const last = text.charCodeAt(limit - 1)
  const splitsPair = last >= 0xd800 && last <= 0xdbff
  return text.slice(0, splitsPair ? limit - 1 : limit)
}

/**
 * Fit an inbound email's chosen body and rehosted attachments to one message.
 * A body within the bound comes back untouched. Never throws: every way of
 * failing to keep the overflow ends in a stored message that says it was cut.
 * Logs sizes, never content.
 */
export async function fitEmailBody(
  rawContent: string,
  attachments: ConversationAttachment[] | undefined,
  senderPrincipalId: PrincipalId | null
): Promise<FittedEmailBody> {
  const kept = attachments ?? []
  const whole = rawContent?.trim() ?? ''
  if (whole.length <= MAX_EMAIL_MESSAGE_LENGTH) {
    return { content: rawContent, attachments: kept, metadata: {} }
  }

  const content = cutOnCodePoint(whole, MAX_EMAIL_MESSAGE_LENGTH)
  const sizes = { bodyChars: whole.length, keptChars: content.length }
  if (!isS3Usable()) {
    log.warn(sizes, 'inbound email body over the message limit; rest dropped: no file storage')
    return { content, attachments: kept, metadata: { emailBodyCut: 'dropped' } }
  }
  try {
    const row = await storeFile({
      bytes: Buffer.from(whole, 'utf8'),
      name: FULL_EMAIL_TEXT_FILE_NAME,
      declaredType: 'text/plain',
      source: 'email',
      uploadedById: senderPrincipalId,
      // The text is the sender's, whatever file this code put it in.
      unverifiedSender: true,
    })
    // The whole text outranks the last of a full tray of files: a message
    // holds a fixed number of attachments and the words are the message.
    const room = kept.slice(0, MAX_CONVERSATION_ATTACHMENTS - 1)
    if (room.length < kept.length) {
      log.warn(
        { dropped: kept.length - room.length },
        'inbound email attachment dropped to make room for the whole text'
      )
    }
    log.info(sizes, 'inbound email body over the message limit; whole text attached')
    return {
      content,
      attachments: [...room, attachmentFromFile(row)],
      metadata: { emailBodyCut: 'attached' },
    }
  } catch (err) {
    log.warn({ err, ...sizes }, 'inbound email body over the message limit; rest dropped')
    return { content, attachments: kept, metadata: { emailBodyCut: 'dropped' } }
  }
}

/**
 * The message write refused an inbound email for a reason no retry changes.
 *
 * Every front door reads a throw as "deliver it again": the webhooks answer
 * 500 and the mailbox poller leaves the message unseen. That is right for an
 * outage and wrong for a refusal the write repeats on every delivery (a thread
 * this sender may no longer write to, an attachment the write rejects, a body
 * with nothing in it): the message is redelivered until the provider gives up,
 * its attachments are uploaded again each time, and it holds a slot in every
 * mailbox poll for good. The ingest acknowledges this error and nothing else.
 *
 * Raised only by {@link refusedForGood}, around the write itself. A typed error
 * from anywhere earlier in the ingest (routing, sender resolution, settings)
 * is not this, because some of those an operator can fix and the retry that
 * follows is what then delivers the mail.
 */
export class InboundEmailRefusedError extends Error {
  /** The refusal's own code. Never its message, which can quote the sender. */
  readonly code: string
  constructor(code: string, cause: unknown) {
    super(`inbound email refused by the message write: ${code}`, { cause })
    this.name = 'InboundEmailRefusedError'
    this.code = code
  }
}

/**
 * Run a message write, turning the refusals it will repeat on every delivery
 * (its own validation, permission and not-found errors) into
 * {@link InboundEmailRefusedError}. Anything else, a database or storage
 * failure included, is rethrown untouched and so is still retried.
 */
export async function refusedForGood<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (err) {
    if (
      err instanceof ValidationError ||
      err instanceof ForbiddenError ||
      err instanceof NotFoundError
    ) {
      throw new InboundEmailRefusedError(err.code, err)
    }
    throw err
  }
}

/**
 * Append an email reply to its conversation as the visitor's message: the
 * ordinary visitor send, with the body fitted to the email bound and that
 * bound, not the composer's, as the limit the send checks.
 */
export async function sendEmailVisitorMessage(
  input: SendVisitorMessageInput,
  author: ConversationAuthorInput,
  actor: Actor,
  contentJson?: TiptapContent | null
): Promise<SendVisitorMessageResult> {
  // Imported here so the fit above stays cheap to import: the ticket and
  // first-email writes use it without loading the conversation service.
  const { sendVisitorMessage } = await import('./conversation.service')
  const fitted = await fitEmailBody(input.content, input.attachments, author.principalId)
  return refusedForGood(() =>
    sendVisitorMessage(
      {
        ...input,
        content: fitted.content,
        ...(fitted.attachments.length > 0 ? { attachments: fitted.attachments } : {}),
        metadata: { ...input.metadata, ...fitted.metadata },
      },
      author,
      actor,
      contentJson,
      { maxContentLength: MAX_EMAIL_MESSAGE_LENGTH }
    )
  )
}
