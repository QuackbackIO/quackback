/**
 * "Improve answer" on an AI agent reply in the inbox: which replies offer it,
 * and what the Q&A dialog opens with. Kept out of the thread and the bubble
 * so it is tested on its own and adds no module the inbox does not load.
 */
import { CITATION_MARKER_RE } from '@/lib/shared/assistant/citation-markers'
import type { AgentConversationMessageDTO } from '@/lib/shared/conversation/types'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

type ThreadMessage = Pick<
  AgentConversationMessageDTO,
  'id' | 'senderType' | 'isAssistant' | 'isInternal' | 'content' | 'citations' | 'block'
>

/** What the Q&A dialog opens with for one AI reply. */
export interface ImproveAnswerSeed {
  /** The customer's message the reply answered; empty when it is not loaded. */
  question: string
  /** The reply's words, without its [n] source markers. */
  answer: string
  /** The first Q&A the reply cited, offered for update; null when it cited none. */
  snippetId: string | null
}

/**
 * Only the AI agent's own replies to the customer (not a teammate's reply,
 * not an internal note the AI wrote, not an interactive block), and only for
 * a viewer who can save a Q&A on some side. The server repeats the check for
 * the side it is saved on.
 */
export function canImproveAnswer(
  message: ThreadMessage,
  permissions: ReadonlySet<PermissionKey>
): boolean {
  const canSave =
    permissions.has(PERMISSIONS.AI_CUSTOMER_MANAGE) ||
    permissions.has(PERMISSIONS.AI_TEAMMATE_MANAGE)
  return (
    canSave &&
    message.isAssistant &&
    message.senderType === 'agent' &&
    !message.isInternal &&
    !message.block &&
    message.content.trim().length > 0
  )
}

/** The reply's text with its source markers removed. */
export function answerText(content: string): string {
  return content
    .replace(CITATION_MARKER_RE, '')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/**
 * The seed for the reply `replyId` in `messages` (oldest first). The question
 * is the run of customer messages nearest before the reply, so "Hi" then the
 * real question both count; notes, system events and other replies between
 * are skipped.
 */
export function improveAnswerSeed(
  messages: readonly ThreadMessage[],
  replyId: string
): ImproveAnswerSeed | null {
  const index = messages.findIndex((m) => m.id === replyId)
  if (index < 0) return null
  const reply = messages[index]
  const asked: string[] = []
  for (let i = index - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.senderType === 'visitor' && !m.isInternal) {
      if (m.content.trim()) asked.unshift(m.content.trim())
      continue
    }
    if (asked.length > 0) break
  }
  return {
    question: asked.join(' ').replace(/\s+/g, ' '),
    answer: answerText(reply.content),
    snippetId: reply.citations.find((c) => c.type === 'snippet')?.id ?? null,
  }
}
