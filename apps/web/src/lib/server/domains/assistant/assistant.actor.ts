/**
 * Reader-biased authority for Quackback AI. Autonomous turns can inspect and reply to
 * conversations, publish team-only pending-action notices, record conversation
 * attributes (metadata facts learned while talking to the customer), raise
 * tickets (capturing a reported problem for a teammate to investigate is the
 * support agent's core job), close a conversation the customer has said is
 * finished (end_conversation), and capture a customer's feature request as a
 * feedback post attributed to them (capture_feedback). Approved actions
 * execute under the approving teammate's actor.
 *
 * The explicit ceiling cannot silently widen as the admin role grows.
 */
import type { Actor } from '@/lib/server/policy/types'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import type { PrincipalId } from '@quackback/ids'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

/**
 * The bounded authority Quackback AI acts with autonomously.
 */
export const ASSISTANT_PERMISSIONS: ReadonlySet<PermissionKey> = new Set([
  PERMISSIONS.CONVERSATION_VIEW,
  PERMISSIONS.CONVERSATION_VIEW_ALL,
  PERMISSIONS.CONVERSATION_REPLY,
  // Pending-action proposal and expiry notices are fixed, team-only messages;
  // no model-facing tool exposes arbitrary ticket-note writes.
  PERMISSIONS.TICKET_NOTE,
  // set_attribute records facts Quackback AI learns mid-conversation (issue type,
  // plan tier) against the admin-defined catalogue. It is reporting metadata
  // with AI-precedence rules (a human-set value always wins) and runs entirely
  // server-side — the customer never sees the tool call — so it sits inside
  // Quackback AI's autonomous remit, unlike the still-gated workflow writes.
  PERMISSIONS.CONVERSATION_SET_ATTRIBUTES,
  // create_ticket turns a reported bug or account problem into work for a
  // teammate — the escalation artifact this surface exists to produce. It
  // creates internal work, never acts outward: a spurious ticket is cheap to
  // close, and the write-tool idempotency key already prevents duplicates for
  // the same customer message.
  PERMISSIONS.TICKET_CREATE,
  // end_conversation closes the conversation once the customer has confirmed
  // they are done; it is the only assistant tool that declares this
  // permission. Without it the autonomous permission check denied every call.
  // A teammate can reopen a closed conversation.
  PERMISSIONS.CONVERSATION_SET_STATUS,
  // capture_feedback turns a feature request the customer made into a feedback
  // post attributed to them; it is the only assistant tool that declares these
  // two permissions. Without them the autonomous permission check denied every
  // call. A teammate can edit, merge or delete a captured post.
  PERMISSIONS.POST_CREATE,
  PERMISSIONS.POST_VOTE_ON_BEHALF,
])

export function quinnActor(principalId: PrincipalId): Actor {
  return boundedServiceActor(ASSISTANT_PERMISSIONS, principalId)
}
