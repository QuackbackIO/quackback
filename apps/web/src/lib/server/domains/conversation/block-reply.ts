/**
 * Structured customer replies to a conversational block (Phase C, slice C-1).
 * `resolveBlockReply` is the pure decision: given the block message the reply
 * claims to answer (or null) and whether it's already been answered, derive
 * the canonical echo + the metadata.blockReply to store, or null to degrade
 * to an ordinary free-text message. The server NEVER trusts the client's
 * display text — the echo (a button's label, a csat face, ...) is always
 * re-derived from the block's OWN stored config, never from what the client
 * sent alongside the structured answer.
 *
 * Invalid references and stale replies fall back to plain text.
 * The caller checks for a previous answer separately for rating taps
 * so the check and any new answer share the same conversation lock.
 */
import type {
  ConversationMessage,
  ConversationMessageMetadata,
  WorkflowBlockPayload,
} from '@/lib/server/db'
import { writtenDay } from '@/lib/shared/conversation/date-rules'
import { writtenMoment } from '@/lib/shared/moment'
import { CSAT_FACES } from '@/lib/server/db'

/** The client-supplied structured answer, validated by sendMessageSchema's
 *  blockReply union. Mirrors WorkflowBlockPayload's kind vocabulary exactly
 *  (minus 'message'/'replyTime', which are SEND kinds no reply ever targets). */
export type BlockReplyInput =
  | { kind: 'buttons'; inReplyToMessageId: string; buttonKey: string }
  | { kind: 'collect'; inReplyToMessageId: string; value: string | number | boolean }
  | { kind: 'collectReply'; inReplyToMessageId: string; value: string }
  | { kind: 'csat'; inReplyToMessageId: string; rating: number; comment?: string }

export interface VisitorReplyContent {
  content: string
  attachments?: readonly unknown[]
  contentJson?: unknown
}

/** A retried face carries no other content. Keep the ordinary fallback
 * for a stale reply that includes a new message, a comment or a file. */
export function isSurveyTap(input: BlockReplyInput, message: VisitorReplyContent): boolean {
  if (
    input.kind !== 'csat' ||
    input.comment?.trim() ||
    message.attachments?.length ||
    message.contentJson != null
  )
    return false
  const face = CSAT_FACES[input.rating - 1]
  const text = message.content.trim()
  return !!face && (!text || text === face)
}

export interface ResolvedBlockReply {
  /** The canonical echo — what renders as this visitor message's `content`. */
  content: string
  /** Merged onto the stored message's `metadata` alongside anything else
   *  already there (there never is anything else on a fresh visitor send,
   *  but this keeps the shape uniform with every other metadata write). */
  metadata: ConversationMessageMetadata
}

/** The subset of a message row resolveBlockReply needs — satisfied by a
 *  narrow column select, not a full ConversationMessage. */
export type BlockMessageRef = Pick<ConversationMessage, 'id' | 'senderType' | 'metadata'>

/**
 * The answer in the type its attribute stores. The widget submits every field
 * as text, so a number arrives as '10'; saved like that, the attribute would
 * refuse it and the workflow would stop.
 */
function collectAnswer(
  block: Extract<WorkflowBlockPayload, { kind: 'collect' }>,
  raw: string | number | boolean
): { content: string; value: string | number } | null {
  if (block.fieldType === 'select') {
    const option = block.options?.find((o) => o.id === raw)
    return option ? { content: option.label, value: option.id } : null
  }
  if (typeof raw === 'boolean') return null
  const content = String(raw).trim()
  if (!content) return null
  if (block.fieldType === 'number') {
    const value = Number(content)
    return Number.isFinite(value) ? { content, value } : null
  }
  if (block.fieldType === 'date') {
    const day = writtenDay(content)
    return day ? { content: day, value: day } : null
  }
  if (block.fieldType === 'date_time') {
    const moment = writtenMoment(content)
    // Email and notifications show this text to people in any time zone.
    return moment
      ? { content: `${moment.slice(0, 10)} ${moment.slice(11, 16)} UTC`, value: moment }
      : null
  }
  return { content, value: content }
}

export function resolveBlockReply(
  blockMessage: BlockMessageRef | null,
  alreadyAnswered: boolean,
  input: BlockReplyInput
): ResolvedBlockReply | null {
  if (!blockMessage || blockMessage.senderType !== 'agent') return null
  if (alreadyAnswered) return null
  const block = blockMessage.metadata?.block
  if (!block || block.kind !== input.kind) return null

  const blockMessageId = blockMessage.id as unknown as string

  switch (input.kind) {
    case 'buttons': {
      const b = block as Extract<WorkflowBlockPayload, { kind: 'buttons' }>
      const option = b.options.find((o) => o.key === input.buttonKey)
      if (!option) return null
      return {
        content: option.label,
        metadata: {
          blockReply: {
            kind: 'buttons',
            inReplyToMessageId: blockMessageId,
            buttonKey: option.key,
          },
        },
      }
    }
    case 'collect': {
      const b = block as Extract<WorkflowBlockPayload, { kind: 'collect' }>
      const answer = collectAnswer(b, input.value)
      if (!answer) return null
      return {
        content: answer.content,
        metadata: {
          blockReply: { kind: 'collect', inReplyToMessageId: blockMessageId, value: answer.value },
        },
      }
    }
    case 'collectReply': {
      if (typeof input.value !== 'string' || !input.value.trim()) return null
      const value = input.value.trim()
      return {
        content: value,
        metadata: {
          blockReply: { kind: 'collectReply', inReplyToMessageId: blockMessageId, value },
        },
      }
    }
    case 'csat': {
      if (!Number.isInteger(input.rating) || input.rating < 1 || input.rating > 5) return null
      const comment = input.comment?.trim() || undefined
      const content = [CSAT_FACES[input.rating - 1], comment].filter(Boolean).join('\n')
      return {
        content,
        metadata: {
          blockReply: {
            kind: 'csat',
            inReplyToMessageId: blockMessageId,
            rating: input.rating,
            ...(comment ? { comment } : {}),
          },
        },
      }
    }
  }
}
