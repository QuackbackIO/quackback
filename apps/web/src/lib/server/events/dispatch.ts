/**
 * Event dispatching - async event dispatch.
 *
 * processEvent() resolves targets and enqueues hooks (fast, ~10-50ms).
 * Hook execution runs in the background via BullMQ.
 * Errors are caught and logged rather than propagated to the caller.
 */

import type { CollectEvent, SurveyOrigin } from '@/lib/server/events/outbox-dispatch'
import type {
  BoardId,
  ChangelogId,
  PostCommentId,
  PostId,
  PrincipalId,
  UserId,
} from '@quackback/ids'

import type {
  ConversationUnresponsivePayload,
  EventActor,
  EventAttachment,
  EventConversationData,
  EventConversationRef,
  ConversationStatusOrigin,
  EventData,
  EventMessageData,
  EventPostRef,
  EventStatusChangeComment,
  EventTicketData,
  EventTicketMessageAttachment,
  EventTicketRef,
  SlaTimerPayload,
} from './types.js'
import type { Transaction } from '@/lib/server/db'
import type { JsonValue } from '@/lib/shared/json'
import type { ConversationAttributeSource } from '@/lib/shared/conversation/attribute-values'
import { realEmail } from '@/lib/shared/anonymous-email'
import { logger } from '@/lib/server/logger'
import { isUniqueViolation } from '@/lib/server/utils/pg-error'

// Re-export EventActor for API routes that need to construct actor objects
export type { EventActor } from './types.js'

const log = logger.child({ component: 'dispatch' })

/**
 * Build an EventActor from a principal with optional user details.
 * Constructs a 'user' actor when userId is present, otherwise a 'service' actor.
 *
 * `displayName` is preserved on user actors too (not just service) so
 * downstream handlers — notification text, mention email "by X" line —
 * can render the actor's name instead of falling back to "Anonymous user".
 * `name` is accepted as a fallback so callers passing a plain `author`
 * object (which uses `name`, not `displayName`) don't need to remap.
 */
export function buildEventActor(actor: {
  principalId: PrincipalId
  userId?: UserId
  email?: string
  displayName?: string
  name?: string
}): EventActor {
  const displayName = actor.displayName ?? actor.name
  if (actor.userId) {
    return {
      type: 'user',
      principalId: actor.principalId,
      userId: actor.userId,
      // Anonymous users carry a synthetic placeholder email — never put it on
      // the event actor (it reaches webhooks, integrations, the pipeline).
      email: realEmail(actor.email) ?? undefined,
      displayName,
    }
  }
  return { type: 'service', principalId: actor.principalId, displayName }
}

export interface PostCreatedInput {
  id: PostId
  title: string
  content: string
  boardId: BoardId
  boardSlug: string
  authorEmail?: string
  authorName?: string
  voteCount: number
  attachments?: EventAttachment[]
}

export interface PostStatusChangedInput {
  id: PostId
  title: string
  boardId: BoardId
  boardSlug: string
}

export interface CommentCreatedInput {
  id: PostCommentId
  content: string
  authorEmail?: string
  authorName?: string
  isPrivate?: boolean
  attachments?: EventAttachment[]
}

export interface CommentPostInput {
  id: PostId
  title: string
  boardId: BoardId
  boardSlug: string
}

/**
 * Build common event envelope fields.
 */
function eventEnvelope(actor: EventActor) {
  return { id: globalThis.crypto.randomUUID(), timestamp: new Date().toISOString(), actor } as const
}

/**
 * Dispatch and process an event.
 * Awaiting ensures targets are resolved and jobs enqueued.
 * Hook execution runs in the background via BullMQ.
 */
async function dispatchEvent(event: EventData, opts?: { rethrow?: boolean }): Promise<void> {
  log.debug({ event_type: event.type, event_id: event.id }, 'dispatching event')
  try {
    const { processEvent } = await import('./process')
    await processEvent(event)
  } catch (error) {
    log.error({ err: error, event_type: event.type, event_id: event.id }, 'failed to process event')
    // Dispatch is best-effort by default (a failed webhook enqueue must not
    // fail the user action). Callers that own a retry/recovery path opt into
    // propagation so they can react to an enqueue failure.
    if (opts?.rethrow) throw error
  }
}

export async function dispatchPostCreated(
  actor: EventActor,
  post: PostCreatedInput
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.created',
    data: { post },
  })
}

/** What a status change tells its followers, beyond the move itself. */
export interface StatusChangeNotice {
  /** False: no follower is told (no email, no in-app notice). Default true. */
  notifySubscribers?: boolean
  /** The comment posted with the change, carried by its email and bell. */
  comment?: EventStatusChangeComment
  /**
   * Followers are told by their own (held) notice, not by this event, which
   * still reaches webhooks and integrations at once.
   */
  followersToldSeparately?: boolean
}

export async function dispatchPostStatusChanged(
  actor: EventActor,
  post: PostStatusChangedInput,
  previousStatus: string,
  newStatus: string,
  notice: StatusChangeNotice = {}
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.status_changed',
    data: {
      post,
      previousStatus,
      newStatus,
      // Only a departure from the defaults is written, so today's payload is unchanged.
      ...(notice.notifySubscribers === false ? { notifySubscribers: false } : {}),
      ...(notice.comment ? { comment: notice.comment } : {}),
      ...(notice.followersToldSeparately ? { followersToldSeparately: true } : {}),
    },
  })
}

export interface PostVotedInput {
  id: PostId
  title: string
  boardId: BoardId
  boardSlug: string
  /** Null for an anonymous voter — never the synthetic placeholder email. */
  voterEmail: string | null
  voterName: string | null
  /** The post's vote_count immediately after this vote landed. */
  voteCount: number
}

export async function dispatchPostVoted(actor: EventActor, input: PostVotedInput): Promise<void> {
  const { voterEmail, voterName, voteCount, ...post } = input
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.voted',
    data: { post, voterEmail, voterName, voteCount },
  })
}

export async function dispatchCommentCreated(
  actor: EventActor,
  comment: CommentCreatedInput,
  post: CommentPostInput,
  opts: { notifySubscribers?: boolean; postedWithStatusChange?: boolean } = {}
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'comment.created',
    data: {
      comment,
      post,
      ...(opts.notifySubscribers === false ? { notifySubscribers: false } : {}),
      ...(opts.postedWithStatusChange ? { postedWithStatusChange: true } : {}),
    },
  })
}

export interface PostMentionedInput {
  postId: PostId
  postTitle: string
  postUrl: string
  boardId?: BoardId
  mentionedPrincipalId: PrincipalId
  mentioningPrincipalId: PrincipalId
  excerpt: string
}

export async function dispatchPostMentioned(
  actor: EventActor,
  input: PostMentionedInput
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.mentioned',
    data: {
      postId: input.postId,
      postTitle: input.postTitle,
      postUrl: input.postUrl,
      ...(input.boardId ? { boardId: input.boardId } : {}),
      mentionedPrincipalId: input.mentionedPrincipalId,
      mentioningPrincipalId: input.mentioningPrincipalId,
      excerpt: input.excerpt,
    },
  })
}

export interface CommentMentionedInput extends PostMentionedInput {
  commentId: PostCommentId
  isPrivate: boolean
}

/** A published comment @-mentions someone: their bell and email, never a webhook. */
export async function dispatchCommentMentioned(
  actor: EventActor,
  input: CommentMentionedInput
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'comment.mentioned',
    data: {
      postId: input.postId,
      postTitle: input.postTitle,
      postUrl: input.postUrl,
      ...(input.boardId ? { boardId: input.boardId } : {}),
      commentId: input.commentId,
      isPrivate: input.isPrivate,
      mentionedPrincipalId: input.mentionedPrincipalId,
      mentioningPrincipalId: input.mentioningPrincipalId,
      excerpt: input.excerpt,
    },
  })
}

export interface PostOwnerAssignedInput {
  postId: PostId
  postTitle: string
  boardSlug: string
  postUrl: string
  boardId?: BoardId
  ownerPrincipalId: PrincipalId
  previousOwnerPrincipalId: PrincipalId | null
}

export async function dispatchPostOwnerAssigned(
  actor: EventActor,
  input: PostOwnerAssignedInput
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.owner_assigned',
    data: {
      postId: input.postId,
      postTitle: input.postTitle,
      boardSlug: input.boardSlug,
      postUrl: input.postUrl,
      ...(input.boardId ? { boardId: input.boardId } : {}),
      ownerPrincipalId: input.ownerPrincipalId,
      previousOwnerPrincipalId: input.previousOwnerPrincipalId,
    },
  })
}

/** A post subscription changed by hand: see PostSubscriberChangedPayload. */
export async function dispatchPostSubscriberAdded(
  actor: EventActor,
  post: EventPostRef,
  subscriberPrincipalId: string,
  reason: string | null
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.subscriber_added',
    data: { post, subscriberPrincipalId, reason },
  })
}

export async function dispatchPostSubscriberRemoved(
  actor: EventActor,
  post: EventPostRef,
  subscriberPrincipalId: string,
  reason: string | null
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.subscriber_removed',
    data: { post, subscriberPrincipalId, reason },
  })
}

export async function dispatchPostUpdated(
  actor: EventActor,
  post: EventPostRef & { attachments?: EventAttachment[] },
  changedFields: string[]
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.updated',
    data: { post, changedFields },
  })
}

export async function dispatchPostDeleted(actor: EventActor, post: EventPostRef): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.deleted',
    data: {
      post,
      deletedBy: actor.email || actor.displayName,
    },
  })
}

export async function dispatchPostRestored(actor: EventActor, post: EventPostRef): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.restored',
    data: { post },
  })
}

export async function dispatchPostMerged(
  actor: EventActor,
  duplicatePost: EventPostRef,
  canonicalPost: EventPostRef
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.merged',
    data: { duplicatePost, canonicalPost },
  })
}

export async function dispatchPostUnmerged(
  actor: EventActor,
  post: EventPostRef,
  formerCanonicalPost: EventPostRef
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'post.unmerged',
    data: { post, formerCanonicalPost },
  })
}

export type CommentUpdatedInput = CommentCreatedInput

export async function dispatchCommentUpdated(
  actor: EventActor,
  comment: CommentUpdatedInput,
  post: CommentPostInput,
  changedFields: string[]
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'comment.updated',
    data: { comment, post, changedFields },
  })
}

export interface CommentDeletedInput {
  id: PostCommentId
  isPrivate?: boolean
}

export async function dispatchCommentDeleted(
  actor: EventActor,
  comment: CommentDeletedInput,
  post: CommentPostInput
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'comment.deleted',
    data: { comment, post },
  })
}

export interface ChangelogPublishedInput {
  id: ChangelogId
  title: string
  contentPreview: string
  /** Full body as sanitized HTML; the email renders it inline, other target
   *  kinds keep using the plain-text `contentPreview`. */
  contentHtml: string
  publishedAt: Date
  linkedPostCount: number
}

export async function dispatchChangelogPublished(
  actor: EventActor,
  changelog: ChangelogPublishedInput,
  tx: Transaction
): Promise<void> {
  // The first-publication claim and the outbox write must commit together.
  // Let a failed write abort the caller's transaction.
  const { processEvent } = await import('./process')
  await processEvent(
    {
      ...eventEnvelope(actor),
      type: 'changelog.published',
      data: {
        changelog: {
          id: changelog.id,
          title: changelog.title,
          contentPreview: changelog.contentPreview,
          contentHtml: changelog.contentHtml,
          publishedAt: changelog.publishedAt.toISOString(),
          linkedPostCount: changelog.linkedPostCount,
        },
      },
    },
    tx
  )
}

export async function dispatchConversationCreated(
  actor: EventActor,
  conversation: EventConversationData,
  routeAfterWorkflows = false
): Promise<void> {
  await dispatchEvent(
    {
      ...eventEnvelope(actor),
      type: 'conversation.created',
      data: {
        conversation,
        ...(routeAfterWorkflows ? { routeAfterWorkflows: true as const } : {}),
      },
    },
    { rethrow: routeAfterWorkflows }
  )
}

export async function dispatchConversationStatusChanged(
  actor: EventActor,
  conversation: EventConversationRef,
  previousStatus: string,
  newStatus: string,
  origin?: ConversationStatusOrigin,
  tx?: Transaction,
  at = new Date()
): Promise<void> {
  const aiClose =
    actor.type === 'service' &&
    newStatus === 'closed' &&
    !origin?.workflowRunId &&
    origin?.assistantResolution
  const event: EventData = {
    ...eventEnvelope(actor),
    timestamp: at.toISOString(),
    type: 'conversation.status_changed',
    // Keep the count out of the stored payload, including for older webhook workers.
    ...(actor.type === 'service' && newStatus === 'closed' && origin?.closeReplies !== undefined
      ? { closeReplies: origin.closeReplies }
      : {}),
    ...(aiClose && origin.assistantConfirmationMessageId
      ? { assistantConfirmationMessageId: origin.assistantConfirmationMessageId }
      : {}),
    data: {
      conversation,
      previousStatus,
      newStatus,
      // Pick only the internal fields. The producer can also carry a notice name.
      ...(origin?.workflowRunId
        ? { workflowRunId: origin.workflowRunId }
        : aiClose
          ? { assistantResolution: true as const }
          : {}),
    },
  }
  await dispatchConversationEvent(event, tx)
}

/** A producer that owns a transaction must persist its event before commit. */
async function dispatchConversationEvent(
  event: EventData,
  tx?: Transaction,
  survey?: SurveyOrigin
) {
  if (!tx) return dispatchEvent(event)
  const { writeEventToOutbox } = await import('./outbox-dispatch')
  if (!(await writeEventToOutbox(event, tx, survey))) {
    throw new Error(`Missing event definition for ${event.type}`)
  }
}

export async function dispatchConversationAssigned(
  actor: EventActor,
  conversation: EventConversationRef,
  assignedAgentPrincipalId: string | null,
  previousAgentPrincipalId: string | null,
  assignedTeamId: string | null,
  previousTeamId: string | null,
  collect?: CollectEvent
): Promise<void> {
  const event: EventData = {
    ...eventEnvelope(actor),
    type: 'conversation.assigned',
    data: {
      conversation,
      assignedAgentPrincipalId,
      previousAgentPrincipalId,
      assignedTeamId,
      previousTeamId,
    },
  }
  if (collect) return collect(event)
  await dispatchEvent(event)
}

export async function dispatchConversationPriorityChanged(
  actor: EventActor,
  conversation: EventConversationRef,
  previousPriority: string,
  newPriority: string
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'conversation.priority_changed',
    data: { conversation, previousPriority, newPriority },
  })
}

export async function dispatchConversationAttributeChanged(
  actor: EventActor,
  conversation: EventConversationRef,
  key: string,
  value: JsonValue | null,
  source: ConversationAttributeSource,
  tx?: Transaction
): Promise<void> {
  const event: EventData = {
    ...eventEnvelope(actor),
    type: 'conversation.attribute_changed',
    data: { conversationId: conversation.id, conversation, key, value, source },
  }
  await dispatchConversationEvent(event, tx)
}

export async function dispatchConversationCsatSubmitted(
  actor: EventActor,
  conversation: EventConversationRef,
  rating: number,
  comment: string | null,
  submittedAt: string,
  tx?: Transaction,
  survey?: SurveyOrigin
): Promise<void> {
  const event: EventData = {
    ...eventEnvelope(actor),
    type: 'conversation.csat_submitted',
    data: { conversation, rating, comment, submittedAt },
  }
  await dispatchConversationEvent(event, tx, survey)
}

export async function dispatchConversationCsatCommentAdded(
  actor: EventActor,
  conversation: EventConversationRef,
  rating: number,
  comment: string,
  submittedAt: string,
  tx?: Transaction
): Promise<void> {
  const event: EventData = {
    ...eventEnvelope(actor),
    type: 'conversation.csat_comment_added',
    data: { conversation, rating, comment, submittedAt },
  }
  await dispatchConversationEvent(event, tx)
}

export async function dispatchConversationCsatChanged(
  actor: EventActor,
  conversation: EventConversationRef,
  rating: number,
  previousRating: number,
  submittedAt: string,
  changedAt: string,
  tx?: Transaction
): Promise<void> {
  const event: EventData = {
    ...eventEnvelope(actor),
    type: 'conversation.csat_changed',
    data: { conversation, rating, previousRating, submittedAt, changedAt },
  }
  await dispatchConversationEvent(event, tx)
}

export interface ConversationNoteMentionedInput {
  /** The note's conversation; absent for a note on a ticket's own thread. */
  conversationId?: string
  /** The note's ticket, for a note on a ticket's own thread. */
  ticketId?: string
  conversationMessageId: string
  mentionedPrincipalIds: string[]
  authorName: string
  preview: string
}

export async function dispatchConversationNoteMentioned(
  actor: EventActor,
  input: ConversationNoteMentionedInput
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'conversation.note_mentioned',
    data: {
      ...(input.ticketId ? { ticketId: input.ticketId } : { conversationId: input.conversationId }),
      conversationMessageId: input.conversationMessageId,
      mentionedPrincipalIds: input.mentionedPrincipalIds,
      authorName: input.authorName,
      preview: input.preview,
    },
  })
}

export async function dispatchMessageCreated(
  actor: EventActor,
  message: EventMessageData,
  conversation: EventConversationRef,
  isFirstMessage: boolean,
  collect?: CollectEvent
): Promise<void> {
  const event: EventData = {
    ...eventEnvelope(actor),
    type: 'message.created',
    data: { message, conversation, isFirstMessage },
  }
  if (collect) return collect(event)
  await dispatchEvent(event)
}

export async function dispatchMessageNoteCreated(
  actor: EventActor,
  message: EventMessageData,
  conversation: EventConversationRef,
  tx?: Transaction
): Promise<void> {
  const event: EventData = {
    ...eventEnvelope(actor),
    type: 'message.note_created',
    data: { message, conversation },
  }
  await dispatchConversationEvent(event, tx)
}

export async function dispatchMessageDeleted(
  actor: EventActor,
  message: { id: string; conversationId: string },
  conversation: EventConversationRef
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'message.deleted',
    data: { message, conversation },
  })
}

export async function dispatchMessageUpdated(
  actor: EventActor,
  message: EventMessageData,
  conversation: EventConversationRef,
  editedAt: string
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'message.updated',
    data: { message, conversation, editedAt },
  })
}

export async function dispatchTicketCreated(
  actor: EventActor,
  ticket: EventTicketData,
  tx?: Transaction
): Promise<void> {
  await dispatchConversationEvent(
    {
      ...eventEnvelope(actor),
      type: 'ticket.created',
      data: { ticket },
    },
    tx
  )
}

export async function dispatchTicketStatusChanged(
  actor: EventActor,
  ticket: EventTicketRef,
  previousStatus: string,
  newStatus: string,
  stage: string | null,
  previousStage: string | null,
  requesterPrincipalId: string | null,
  title: string
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.status_changed',
    data: { ticket, previousStatus, newStatus, stage, previousStage, requesterPrincipalId, title },
  })
}

export async function dispatchTicketAssigned(
  actor: EventActor,
  ticket: EventTicketRef,
  assignedPrincipalId: string | null,
  previousPrincipalId: string | null,
  assignedTeamId: string | null,
  previousTeamId: string | null
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.assigned',
    data: { ticket, assignedPrincipalId, previousPrincipalId, assignedTeamId, previousTeamId },
  })
}

export async function dispatchTicketReplied(
  actor: EventActor,
  ticket: EventTicketRef,
  messageId: string,
  content: string,
  attachments: EventTicketMessageAttachment[] | null,
  senderType: 'agent' | 'visitor',
  title: string,
  authorName: string | null,
  requesterPrincipalId: string | null,
  collect?: CollectEvent
): Promise<void> {
  const event: EventData = {
    ...eventEnvelope(actor),
    type: 'ticket.replied',
    data: {
      ticket,
      messageId,
      content,
      attachments,
      senderType,
      title,
      authorName,
      requesterPrincipalId,
    },
  }
  if (collect) return collect(event)
  await dispatchEvent(event)
}

/** A watch changed by hand: see TicketSubscriberChangedPayload. */
export async function dispatchTicketSubscriberAdded(
  actor: EventActor,
  ticket: EventTicketRef,
  title: string,
  subscriberPrincipalId: string,
  reason: string | null
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.subscriber_added',
    data: { ticket, title, subscriberPrincipalId, reason },
  })
}

export async function dispatchTicketSubscriberRemoved(
  actor: EventActor,
  ticket: EventTicketRef,
  title: string,
  subscriberPrincipalId: string,
  reason: string | null
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.subscriber_removed',
    data: { ticket, title, subscriberPrincipalId, reason },
  })
}

export async function dispatchTicketExternalStatusChanged(
  actor: EventActor,
  ticket: EventTicketRef,
  title: string,
  integrationType: string,
  externalDisplayId: string | null,
  externalUrl: string | null,
  externalStatus: string,
  transition: 'closed' | 'reopened' | null
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.external_status_changed',
    data: {
      ticket,
      title,
      integrationType,
      externalDisplayId,
      externalUrl,
      externalStatus,
      transition,
    },
  })
}

/** A ticket field was edited (today: the title). */
export async function dispatchTicketUpdated(
  actor: EventActor,
  ticket: EventTicketRef,
  title: string,
  previousTitle: string,
  changedKeys: string[]
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.updated',
    data: { ticket, title, previousTitle, changedKeys },
  })
}

export async function dispatchTicketPriorityChanged(
  actor: EventActor,
  ticket: EventTicketRef,
  title: string,
  previousPriority: string,
  newPriority: string
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.priority_changed',
    data: { ticket, title, previousPriority, newPriority },
  })
}

/** A public reply on a ticket thread was edited (ticket.replied's shape + editedAt). */
export async function dispatchTicketReplyUpdated(
  actor: EventActor,
  ticket: EventTicketRef,
  messageId: string,
  content: string,
  attachments: EventTicketMessageAttachment[] | null,
  senderType: 'agent' | 'visitor',
  title: string,
  authorName: string | null,
  editedAt: string
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.reply_updated',
    data: { ticket, messageId, content, attachments, senderType, title, authorName, editedAt },
  })
}

/** A public reply was deleted from a ticket thread. */
export async function dispatchTicketReplyDeleted(
  actor: EventActor,
  ticket: EventTicketRef,
  messageId: string,
  senderType: 'agent' | 'visitor',
  title: string
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.reply_deleted',
    data: { ticket, messageId, senderType, title },
  })
}

/** A file was added to or removed from a public reply already sent. */
export async function dispatchTicketAttachmentChanged(
  type: 'ticket.attachment_added' | 'ticket.attachment_removed',
  actor: EventActor,
  ticket: EventTicketRef,
  messageId: string,
  senderType: 'agent' | 'visitor',
  title: string,
  attachment: EventTicketMessageAttachment
): Promise<void> {
  const data = { ticket, messageId, senderType, title, attachment }
  await dispatchEvent(
    type === 'ticket.attachment_added'
      ? { ...eventEnvelope(actor), type, data }
      : { ...eventEnvelope(actor), type, data }
  )
}

export async function dispatchTicketNoteAdded(
  actor: EventActor,
  ticket: EventTicketRef,
  messageId: string,
  content: string,
  attachments: EventTicketMessageAttachment[] | null,
  senderType: 'agent' | 'visitor',
  title: string,
  authorName: string | null
): Promise<void> {
  await dispatchEvent({
    ...eventEnvelope(actor),
    type: 'ticket.note_added',
    data: { ticket, messageId, content, attachments, senderType, title, authorName },
  })
}

/** Private workflow metadata, kept outside the public payload. */
export type HandoffOrigin =
  { handoffRunId: null } | { handoffRunId: string; handoffWaitSeq: number }

export async function dispatchAssistantHandedOff(
  actor: EventActor,
  conversationId: string,
  reason: string,
  routeAfterWorkflows = false,
  tx?: Transaction,
  origin?: HandoffOrigin
): Promise<void> {
  const event: EventData = {
    ...eventEnvelope(actor),
    type: 'assistant.handed_off',
    ...origin,
    data: {
      conversationId,
      reason,
      ...(routeAfterWorkflows ? { routeAfterWorkflows: true as const } : {}),
    },
  }
  if (tx) return dispatchConversationEvent(event, tx)
  await dispatchEvent(event, { rethrow: routeAfterWorkflows })
}

export async function dispatchAssistantResolved(
  actor: EventActor,
  conversationId: string,
  outcome: string,
  tx?: Transaction
): Promise<void> {
  await dispatchConversationEvent(
    {
      ...eventEnvelope(actor),
      type: 'assistant.resolved',
      data: { conversationId, outcome },
    },
    tx
  )
}

// ---------------------------------------------------------------------------
// Timer-driven workflow triggers (support platform §4.6): synthetic events
// raised by workflow-sweep.ts's 5-minute tick or the SLA domain's deadline
// scan, never by a human/system action. No human or service PRINCIPAL causes
// these — the actor is a fixed, non-attributable marker, distinct from a real
// service actor (Quackback AI, an integration) which always carries a principalId.
// ---------------------------------------------------------------------------

/** The fixed actor every timer-driven trigger carries — there is no
 *  principal to attribute a scheduled sweep tick to. `actorType` reads
 *  'service' downstream (event-trigger.ts), same as any other automated
 *  actor, but these four trigger types opt out of the automated-actor gate
 *  entirely (see event-trigger.ts's switch) since a workflow action can never
 *  itself produce silence or an SLA deadline — there is no re-trigger loop to
 *  guard against here. */
const TIMER_TRIGGER_ACTOR: EventActor = { type: 'service', displayName: 'Scheduled sweep' }

/**
 * Envelope for a synthetic timer-driven event, with a CALLER-SUPPLIED `id`
 * instead of eventEnvelope's random UUID. This is deliberate, not an
 * oversight: workflow-dispatch-queue.ts keys its BullMQ job id off
 * `event.id`, so a deterministic id (built by the caller from the trigger
 * type + workflow + conversation + a stable anchor — see
 * workflow-sweep.ts/sla.service.ts) is what makes repeated sweep ticks over
 * the same still-qualifying condition dedupe at the queue instead of firing a
 * fresh run every tick.
 */
function timerEventEnvelope(id: string) {
  return { id, timestamp: new Date().toISOString(), actor: TIMER_TRIGGER_ACTOR } as const
}

/**
 * Fire conversation.customer_unresponsive for the ONE workflow
 * workflow-sweep.ts determined crossed its own `inactivityMinutes` threshold.
 * `id` must be deterministic (see timerEventEnvelope) — workflow-sweep.ts
 * derives it from (triggerType, workflowId, conversationId, sinceAt) so a
 * later tick over the same unbroken silence period reuses the same id.
 */
export async function dispatchConversationCustomerUnresponsive(
  id: string,
  payload: ConversationUnresponsivePayload
): Promise<void> {
  await dispatchEvent(
    {
      ...timerEventEnvelope(id),
      type: 'conversation.customer_unresponsive',
      data: payload,
    },
    { rethrow: true }
  )
}

/** Fire conversation.teammate_unresponsive — mirrors
 *  dispatchConversationCustomerUnresponsive; see that doc. */
export async function dispatchConversationTeammateUnresponsive(
  id: string,
  payload: ConversationUnresponsivePayload
): Promise<void> {
  await dispatchEvent(
    {
      ...timerEventEnvelope(id),
      type: 'conversation.teammate_unresponsive',
      data: payload,
    },
    { rethrow: true }
  )
}

// An older worker may have committed this timer event but stopped before
// marking its clock. Keep the marker only for that exact conflict. Roll
// back the insert to a savepoint so the outer transaction can still commit.
async function dispatchSlaTimer(event: EventData, tx?: Transaction) {
  if (!tx) return dispatchEvent(event, { rethrow: true })
  try {
    await tx.transaction((inner) => dispatchConversationEvent(event, inner))
    return 'saved'
  } catch (err) {
    if (!isUniqueViolation(err)) throw err
    const cause = (err instanceof Error ? (err.cause ?? err) : err) as {
      constraint?: string
      constraint_name?: string
    }
    if ((cause.constraint ?? cause.constraint_name) !== 'events_dedupe_idx') throw err
    return 'duplicate'
  }
}

export async function dispatchSlaApproachingBreach(
  id: string,
  payload: SlaTimerPayload,
  tx?: Transaction,
  clock?: { policyId: string; origin: string; cycle: string | null }
) {
  const event = {
    ...timerEventEnvelope(id),
    type: 'sla.approaching_breach',
    ...(clock ? { slaPolicyId: clock.policyId } : {}),
    data: payload,
  } as const
  const result = await dispatchSlaTimer(event, tx)
  if (result !== 'duplicate' || !tx || !clock) return

  // The original key also catches warnings saved without a policy ID.
  // Its unique index waits for a concurrent warning to commit.
  const { and, eq, events, sql } = await import('@/lib/server/db')
  const [prior] = await tx
    .select({
      at: events.occurredAt,
      policyId: sql<string | null>`${events.context}->>'slaPolicyId'`,
    })
    .from(events)
    .where(and(eq(events.type, event.type), eq(events.dedupeKey, id)))
  if (!prior) throw new Error('Cannot identify the previous SLA warning')
  if (
    (!prior.policyId || prior.policyId === clock.policyId) &&
    prior.at.getTime() >=
      Math.max(Date.parse(clock.origin), Date.parse(clock.cycle ?? clock.origin))
  )
    return

  const key = `${id}:${clock.policyId}:${clock.origin}:${clock.cycle ?? ''}`
  await dispatchSlaTimer({ ...event, id: key }, tx)
}

// Propagate write errors so the sweep can leave the breach marker unset.
export async function dispatchSlaBreached(id: string, payload: SlaTimerPayload, tx?: Transaction) {
  await dispatchSlaTimer(
    {
      ...timerEventEnvelope(id),
      type: 'sla.breached',
      data: payload,
    },
    tx
  )
}
