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
 * so the inbox can say so. The body is cut only once that file is stored: with
 * no file to put it in (no file storage, or the store failed) the message
 * keeps the whole body. Text is dropped in one case only, a body the message
 * table cannot index with no file to go to (no file storage, or a file the
 * policy refuses), and the mark says so. A failed upload of such a body is
 * retried instead.
 *
 * An email's HTML has a bound of its own, earlier: the conversion reads the
 * start of a body longer than `MAX_INBOUND_HTML_CHARS`. That cut is marked
 * here as well, so that one mark tells the inbox what a message is missing. A
 * file is called the whole email only when it holds the whole text, which it
 * does not when the text itself was read from HTML that was cut.
 *
 * The bound exists for the database, not for taste: `conversation_messages`
 * builds a full-text vector from `content` in the insert, Postgres refuses a
 * vector over 1 MB, and a refused insert would fail the delivery every time it
 * is retried. At this bound the vector stays well under that (about 57% at
 * worst) whatever the text is made of (pinned in email-long-reply.db.test.ts).
 */
import type { FileId, PrincipalId } from '@quackback/ids'
import { db, sql } from '@/lib/server/db'
import type { ConversationAttachment, ConversationMessageMetadata } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import type { TiptapContent } from '@/lib/shared/db-types'
import {
  MAX_CONVERSATION_ATTACHMENTS,
  MAX_EMAIL_MESSAGE_LENGTH,
} from '@/lib/shared/conversation/types'
import {
  storeFile,
  claimPendingEmailFiles,
  attachmentFromFile,
  FileRejectedError,
} from '@/lib/server/domains/files/files.service'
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
  /** Set only for a body that was cut; spread into the message's metadata. */
  metadata: Pick<ConversationMessageMetadata, 'emailBodyCut'>
  /** The length the write is to accept for this body: the email bound, or the
   *  body's own length when it is stored whole past it. */
  maxLength: number
}

/**
 * How the HTML bound cut an email before its body is fitted here, when it did.
 * `'document'`: the formatted body is the start of the email and the text is
 * whole, because the email had a text part. `'text'`: the text was read from
 * the HTML, so it is the start of the email too.
 */
export type EmailHtmlCut = 'document' | 'text'

/** The first `limit` UTF-16 units of `text`, never ending on half a surrogate
 *  pair: a lone high surrogate is not valid text and Postgres refuses it. */
export function cutOnCodePoint(text: string, limit: number): string {
  if (text.length <= limit) return text
  const last = text.charCodeAt(limit - 1)
  const splitsPair = last >= 0xd800 && last <= 0xdbff
  return text.slice(0, splitsPair ? limit - 1 : limit)
}

/**
 * Keep the whole text as an attached file. `file` is null when it could not be
 * stored: no file storage, a refusal from the file policy, or a failure of the
 * store itself. `outage` holds that failure, which a later delivery may get
 * past; a refusal or missing storage would be the same on every delivery.
 */
async function storeWholeText(
  whole: string,
  senderPrincipalId: PrincipalId | null,
  pendingEmailFiles?: FileId[]
): Promise<{ file: ConversationAttachment | null; outage?: unknown }> {
  if (!isS3Usable()) return { file: null }
  try {
    const row = await storeFile({
      bytes: Buffer.from(whole, 'utf8'),
      name: FULL_EMAIL_TEXT_FILE_NAME,
      declaredType: 'text/plain',
      source: 'email',
      uploadedById: senderPrincipalId,
      // Text this code wrote out, not a file the sender attached: stored as
      // text even when the email happens to begin the way a program does.
      serverWrittenText: true,
      pendingEmailFiles,
    })
    return { file: attachmentFromFile(row) }
  } catch (err) {
    log.warn({ err, bodyChars: whole.length }, 'whole inbound email text could not be stored')
    const refused = err instanceof FileRejectedError || err instanceof ValidationError
    return { file: null, outage: refused ? undefined : err }
  }
}

/** Postgres's own error for a full-text vector past its size limit. */
const PROGRAM_LIMIT_EXCEEDED = '54000'

/**
 * Can the message table index this text? Asked of the database, because the
 * answer depends on what the text is made of and not on how long it is: a
 * megabyte of prose fits, a megabyte of words that never repeat does not. In
 * its own transaction, so the refusal aborts nothing the caller has open. Any
 * other failure is thrown, and so retried like every other outage.
 */
async function fitsMessageIndex(text: string): Promise<boolean> {
  try {
    await db.transaction((tx) => tx.execute(sql`select length(to_tsvector('english', ${text}))`))
    return true
  } catch (err) {
    const code =
      (err as { code?: unknown })?.code ?? (err as { cause?: { code?: unknown } })?.cause?.code
    if (code === PROGRAM_LIMIT_EXCEEDED) return false
    throw err
  }
}

/**
 * Fit an inbound email's chosen body and rehosted attachments to one message.
 * A body within the bound comes back untouched.
 *
 * Over the bound, the body is cut only once the whole text is safely in an
 * attached file. When there is no file to put it in (no storage, a failed
 * upload), the message keeps the whole body, as a first email always did,
 * unless the message table could not index it. Then a failed upload is thrown,
 * so the delivery is retried, and only with no storage or a refused file is
 * the rest dropped, because an insert that fails would fail on every
 * redelivery. Logs sizes, never content.
 *
 * `htmlCut` says the email's HTML was already cut to what is converted. The
 * message is then marked for that whenever no stronger mark applies: the file
 * of a body whose text came from the cut HTML is kept, and is not called the
 * whole email.
 */
export async function fitEmailBody(
  rawContent: string,
  attachments: ConversationAttachment[] | undefined,
  senderPrincipalId: PrincipalId | null,
  htmlCut?: EmailHtmlCut,
  pendingEmailFiles?: FileId[]
): Promise<FittedEmailBody> {
  const kept = attachments ?? []
  const whole = rawContent?.trim() ?? ''
  const htmlCutMark: FittedEmailBody['metadata'] = htmlCut ? { emailBodyCut: 'html' } : {}
  if (whole.length <= MAX_EMAIL_MESSAGE_LENGTH) {
    return {
      content: rawContent,
      attachments: kept,
      metadata: htmlCutMark,
      maxLength: MAX_EMAIL_MESSAGE_LENGTH,
    }
  }

  const sizes = { bodyChars: whole.length, keptChars: MAX_EMAIL_MESSAGE_LENGTH }
  const { file, outage } = await storeWholeText(whole, senderPrincipalId, pendingEmailFiles)
  if (file) {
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
      content: cutOnCodePoint(whole, MAX_EMAIL_MESSAGE_LENGTH),
      attachments: [...room, file],
      // The file holds all of `whole`, which is the whole email unless it was
      // read from HTML that had been cut.
      metadata: { emailBodyCut: htmlCut === 'text' ? 'html' : 'attached' },
      maxLength: MAX_EMAIL_MESSAGE_LENGTH,
    }
  }
  if (await fitsMessageIndex(whole)) {
    log.warn(
      { bodyChars: whole.length },
      'inbound email body over the message limit with no file to keep it in; stored whole'
    )
    return { content: whole, attachments: kept, metadata: htmlCutMark, maxLength: whole.length }
  }
  // The store failed for a reason a later delivery may not meet: retry rather
  // than drop text a working store would have kept.
  if (outage !== undefined) throw outage
  log.warn(sizes, 'inbound email body too large to index and no file to keep it in; rest dropped')
  return {
    content: cutOnCodePoint(whole, MAX_EMAIL_MESSAGE_LENGTH),
    attachments: kept,
    metadata: { emailBodyCut: 'dropped' },
    maxLength: MAX_EMAIL_MESSAGE_LENGTH,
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

export interface EmailReplyBody {
  fitted?: FittedEmailBody
  pendingEmailFiles: FileId[]
}

export async function fitReplyBody(
  delivery: EmailReplyBody,
  input: { content: string; attachments?: ConversationAttachment[] },
  sender: PrincipalId,
  htmlCut?: EmailHtmlCut
) {
  if (delivery.fitted) {
    await claimPendingEmailFiles(delivery.pendingEmailFiles, sender)
    return delivery.fitted
  }
  delivery.fitted = await fitEmailBody(
    input.content,
    input.attachments,
    sender,
    htmlCut,
    delivery.pendingEmailFiles
  )
  return delivery.fitted
}

/**
 * Append an email reply to its conversation as the visitor's message: the
 * ordinary visitor send, with the body fitted to the email bound and that
 * bound, not the composer's, as the limit the send checks. `htmlCut` is passed
 * on to the fit.
 */
export async function sendEmailVisitorMessage(
  input: SendVisitorMessageInput,
  author: ConversationAuthorInput,
  actor: Actor,
  contentJson?: TiptapContent | null,
  htmlCut?: EmailHtmlCut,
  delivery: EmailReplyBody = { pendingEmailFiles: [] },
  emailReply?: { parent?: string }
): Promise<SendVisitorMessageResult> {
  // Imported here so the fit above stays cheap to import: the ticket and
  // first-email writes use it without loading the conversation service.
  const { sendVisitorMessage } = await import('./conversation.service')
  const fitted = await fitReplyBody(delivery, input, author.principalId, htmlCut)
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
      {
        maxContentLength: fitted.maxLength,
        emailReply: fitted.metadata?.emailBodyCut ? undefined : emailReply,
      }
    )
  )
}
