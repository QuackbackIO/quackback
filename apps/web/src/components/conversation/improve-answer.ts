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
  /** What the customer asked before the reply; empty when it is not loaded. */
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

/** The reply's text, with its source markers and bold markers removed (a Q&A is plain text). */
export function answerText(content: string): string {
  return content
    .replace(CITATION_MARKER_RE, '')
    .replace(/\*\*(\S(?:[^*]*\S)?)\*\*/g, '$1')
    .replace(/__(\S(?:[^_]*\S)?)__/g, '$1')
    .replace(/[ \t]+([.,;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/** A short opener ("Hi", "Quick question"): two words or fewer, not itself a question. */
function isOpener(text: string): boolean {
  return text.length <= 20 && text.split(/\s+/).length <= 2 && !/[?？]$/.test(text)
}

/**
 * The seed for the reply `replyId` in `messages` (oldest first). The question
 * is what the customer sent since the reply before (a question split across
 * messages is joined), less a short opener at its start; notes, system events
 * and empty messages are skipped.
 */
export function improveAnswerSeed(
  messages: readonly ThreadMessage[],
  replyId: string
): ImproveAnswerSeed | null {
  const index = messages.findIndex((m) => m.id === replyId)
  if (index < 0) return null
  const reply = messages[index]
  const asked: string[] = []
  for (const m of messages.slice(0, index).reverse()) {
    if (m.isInternal || m.senderType === 'system') continue
    if (m.senderType !== 'visitor') {
      if (asked.length > 0) break // the reply before: what came earlier was answered
      continue
    }
    const text = m.content.trim().replace(/\s+/g, ' ')
    if (text) asked.unshift(text)
  }
  while (asked.length > 1 && isOpener(asked[0])) asked.shift()
  return {
    question: asked.join(' '),
    answer: answerText(reply.content),
    snippetId: reply.citations.find((c) => c.type === 'snippet')?.id ?? null,
  }
}
