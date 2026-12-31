import type { ConversationId, ConversationMessageId, PrincipalId } from '@quackback/ids'
import type { Channel } from '@/lib/shared/channels'
import type { JSONContent } from '@tiptap/core'
import type { ConversationAttachment } from '@/lib/server/db'

export type LifecycleKind = 'closed' | 'auto_closed' | 'reopened'

export interface AgentMessageDeliveryCtx {
  conversationId: ConversationId
  /** The agent message this send is delivering. Thread-addressed channels
   *  use it to move pending → sent/failed on that row. */
  messageId?: ConversationMessageId
  visitorPrincipalId: PrincipalId
  content: string
  contentJson?: JSONContent | null
  agentName: string
  /** The name is the support team's, not a person's (a message an API key
   *  wrote under its own name), so the email speaks as the team. */
  senderIsTeam?: boolean
  recipient: string
  ctaUrl: string
  workspaceName: string
  logoUrl: string | null
  direction: 'agent_reply' | 'agent_started'
  /** The email only covers for a customer who left a chat (Messenger, the
   *  portal), so the workspace's "Reply while offline" switch can stop it.
   *  Absent, the email is the customer's own copy of the message (the start of
   *  a conversation a teammate opened, a reply on their ticket, a reply to
   *  someone added to the thread) and always goes. */
  offlineCopy?: boolean
  /** Only the primary recipient's email can answer the prompt. */
  workflow?: { promptId?: ConversationMessageId }
  attachments?: ConversationAttachment[]
}

export interface CsatDeliveryCtx {
  conversationId: ConversationId
  visitorPrincipalId: PrincipalId
  recipient: string
  promptText: string
  ratingUrls: [string, string, string, string, string]
  workspaceName: string
  logoUrl: string | null
  /** Stored `conversations.subject`, so the request's subject matches the thread. */
  conversationSubject?: string | null
}

export interface LifecycleDeliveryCtx {
  conversationId: ConversationId
  closerPrincipalId?: PrincipalId | null
}

export interface ChannelAdapter {
  id: Channel
  deliverAgentMessage(ctx: AgentMessageDeliveryCtx): Promise<void>
  deliverLifecycleEvent(kind: LifecycleKind, ctx: LifecycleDeliveryCtx): Promise<void>
  deliverCsatRequest(ctx: CsatDeliveryCtx): Promise<void>
}
