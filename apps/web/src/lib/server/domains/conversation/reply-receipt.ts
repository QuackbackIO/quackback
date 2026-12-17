/**
 * One stored reply per send attempt.
 *
 * The inbox composer mints an attempt id for a reply and keeps it until a send
 * is confirmed. When the reply is saved but the answer never reaches the
 * browser, the teammate sends the restored draft again with the same id, and
 * the receipt claimed with the first message hands that message back: the
 * customer gets one message and one email.
 */
import { createHash } from 'node:crypto'
import type { ConversationMessageId, PrincipalId } from '@quackback/ids'
import type { Transaction } from '@/lib/server/db'
import { kvGet, kvSetNx } from '@/lib/server/kv/pg-kv'

/** Long enough for a teammate to come back to a draft that failed to send. */
const REPLY_RECEIPT_SECONDS = 24 * 60 * 60

/** The reply of this attempt is already stored. Thrown inside the message
 *  transaction, so the second insert rolls back. */
export class ReplyAlreadySentError extends Error {
  constructor() {
    super('This reply was already sent')
    this.name = 'ReplyAlreadySentError'
  }
}

export interface ReplyAttempt {
  /** The composer's id for this send, repeated on a retry. */
  attemptId: string
  /** The conversation or ticket replied on. */
  threadId: string
  /** The text as the teammate typed it, before any translation. */
  content: string
  attachments?: ReadonlyArray<{ fileId?: string; url?: string; name?: string }>
  replyAll?: boolean
}

/**
 * The receipt key for one attempt by one teammate. The typed text and files
 * are part of it, so a draft the teammate changed before sending again is a
 * new reply.
 */
export function replyReceiptKey(principalId: PrincipalId, attempt: ReplyAttempt): string {
  const files = (attempt.attachments ?? []).map((file) => file.fileId ?? file.url ?? file.name)
  // The teammate stays outside the digest: it is an id, not a secret.
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        attempt.threadId,
        attempt.attemptId,
        attempt.content.trim(),
        files,
        !!attempt.replyAll,
      ])
    )
    .digest('hex')
  return `reply:sent:${principalId}:${digest}`
}

/** The message an earlier send of this attempt stored, if any. */
export function sentReplyId(key: string): Promise<ConversationMessageId | null> {
  return kvGet<ConversationMessageId>(key)
}

/**
 * Claim the attempt for `messageId` on the transaction that inserted it. Two
 * sends that overlap both pass the early read; the second waits here for the
 * first to commit, then throws and takes its own insert back.
 */
export async function claimReply(
  key: string,
  messageId: ConversationMessageId,
  tx: Transaction
): Promise<void> {
  const claimed = await kvSetNx(key, messageId, REPLY_RECEIPT_SECONDS, { executor: tx })
  if (!claimed) throw new ReplyAlreadySentError()
}
