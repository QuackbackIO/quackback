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
import { sendVisitorMessage } from './conversation.service'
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
  const fitted = await fitEmailBody(input.content, input.attachments, author.principalId)
  return sendVisitorMessage(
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
}
