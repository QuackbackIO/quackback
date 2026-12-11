/**
 * Precise payload schemas (WO-5), replacing the WO-2 skeleton. Derived from the
 * legacy `EventData` shapes in ../types.ts. Top-level objects are `.loose()` so
 * an extra field on a real event never rejects emission during the transition;
 * field types are still validated.
 *
 * PII note: email/author fields are typed nullable. Sanitisation to real
 * addresses (dropping synthetic anon placeholders via realEmail()) happens at
 * the emit call sites (WO-6) — the schema documents the shape, it does not
 * scrub. Payloads persist ~90 days in the outbox, so keep snapshots minimal.
 */
import { z } from 'zod'
import { BLOCK_REPLY_KINDS } from '@/lib/shared/conversation/block-reply-kinds'

const id = z.string()
const nullableStr = z.string().nullable().optional()

// --- shared sub-schemas ---
/** The team's decision on a held post or comment, addressed to its author. */
const moderationDecision = z.looseObject({
  postId: id,
  postTitle: z.string(),
  boardId: id,
  boardSlug: z.string(),
  authorPrincipalId: id.nullable(),
  moderatorPrincipalId: id.nullable().optional(),
  submittedAt: z.string().optional(),
})
export const postRef = z.object({ id, title: z.string(), boardId: id, boardSlug: z.string() })
/**
 * The files a post or a comment carries (EventAttachment). `url` is the
 * stable link, never a storage link. Absent on events stored before posts and
 * comments carried files.
 */
const ownerAttachments = z
  .array(
    z.object({
      fileId: id,
      name: z.string(),
      contentType: z.string(),
      size: z.number(),
      family: z.string(),
      url: z.string(),
    })
  )
  .optional()
export const postData = z.object({
  id,
  title: z.string(),
  content: z.string(),
  boardId: id,
  boardSlug: z.string(),
  authorEmail: nullableStr,
  authorName: nullableStr,
  voteCount: z.number(),
  attachments: ownerAttachments,
})
export const commentData = z.object({
  id,
  content: z.string(),
  authorEmail: nullableStr,
  authorName: nullableStr,
  isPrivate: z.boolean().optional(),
  attachments: ownerAttachments,
})
export const conversationRef = z.object({
  id,
  status: z.string(),
  channel: z.string(),
  priority: z.string(),
  assignedTeamId: z.string().nullable().optional(),
})
export const messageData = z.object({
  id,
  conversationId: id,
  senderType: z.enum(['visitor', 'agent']),
  authorPrincipalId: nullableStr,
  authorName: nullableStr,
  authorEmail: nullableStr,
  content: z.string(),
  createdAt: z.string(),
  // The kind of conversation block the message answers ('csat', 'buttons', ...),
  // null for every other message. Absent on events stored before the field
  // existed, which reads the same as null.
  blockReplyKind: z.enum(BLOCK_REPLY_KINDS).nullable().optional(),
})
export const ticketRef = z.object({
  id,
  number: z.number(),
  type: z.string(),
  // The Phase 4 registry type; absent on pre-Phase-4 historical payloads.
  ticketTypeId: z.string().nullable().optional(),
  priority: z.string(),
  assignedPrincipalId: z.string().nullable().optional(),
  assignedTeamId: z.string().nullable().optional(),
  // The shared due date; absent on payloads recorded before due dates shipped.
  dueAt: z.string().nullable().optional(),
})
const attachment = z.object({
  name: z.string(),
  url: z.string(),
  contentType: z.string(),
  size: z.number(),
})

// --- post family ---
export const P = {
  'post.created': z.looseObject({ post: postData }),
  'post.status_changed': z.looseObject({
    post: postRef,
    previousStatus: z.string(),
    newStatus: z.string(),
    notifySubscribers: z.boolean().optional(),
    comment: z.object({ id, authorName: z.string(), excerpt: z.string() }).optional(),
    followersToldSeparately: z.boolean().optional(),
  }),
  'post.updated': z.looseObject({
    post: postRef.extend({ attachments: ownerAttachments }),
    changedFields: z.array(z.string()),
  }),
  'post.deleted': z.looseObject({ post: postRef, deletedBy: nullableStr }),
  'post.restored': z.looseObject({ post: postRef }),
  'post.merged': z.looseObject({ duplicatePost: postRef, canonicalPost: postRef }),
  'post.unmerged': z.looseObject({ post: postRef, formerCanonicalPost: postRef }),
  'post.voted': z.looseObject({
    post: postRef,
    voterEmail: nullableStr,
    voterName: nullableStr,
    voteCount: z.number(),
  }),
  'post.mentioned': z.looseObject({
    postId: id,
    postTitle: z.string(),
    postUrl: z.string(),
    boardId: id.optional(),
    mentionedPrincipalId: id,
    mentioningPrincipalId: id,
    excerpt: z.string(),
  }),
  'post.approved': moderationDecision,
  'post.rejected': moderationDecision,
  'comment.approved': moderationDecision.extend({ commentId: id }),
  'comment.rejected': moderationDecision.extend({ commentId: id }),
  'post.owner_assigned': z.looseObject({
    postId: id,
    postTitle: z.string(),
    boardSlug: z.string(),
    postUrl: z.string(),
    boardId: id.optional(),
    ownerPrincipalId: id,
    previousOwnerPrincipalId: nullableStr,
  }),
  'post.subscriber_added': z.looseObject({
    post: postRef,
    subscriberPrincipalId: id,
    reason: nullableStr,
  }),
  'post.subscriber_removed': z.looseObject({
    post: postRef,
    subscriberPrincipalId: id,
    reason: nullableStr,
  }),
  // comment family
  'comment.created': z.looseObject({
    comment: commentData,
    post: postRef,
    notifySubscribers: z.boolean().optional(),
    postedWithStatusChange: z.boolean().optional(),
  }),
  'comment.updated': z.looseObject({
    comment: commentData,
    post: postRef,
    changedFields: z.array(z.string()).optional(),
  }),
  'comment.deleted': z.looseObject({
    comment: z.looseObject({ id, isPrivate: z.boolean().optional() }),
    post: postRef,
  }),
  'comment.mentioned': z.looseObject({
    postId: id,
    postTitle: z.string(),
    postUrl: z.string(),
    boardId: id.optional(),
    commentId: id,
    isPrivate: z.boolean(),
    mentionedPrincipalId: id,
    mentioningPrincipalId: id,
    excerpt: z.string(),
  }),
  // changelog
  'changelog.published': z.looseObject({
    changelog: z.looseObject({
      id,
      title: z.string(),
      contentPreview: z.string(),
      contentHtml: z.string(),
      publishedAt: z.string(),
      linkedPostCount: z.number(),
    }),
  }),
  // status page
  'status.incident_created': z.looseObject({
    incident: z
      .looseObject({
        id,
        componentIds: z.array(z.string()),
        notifySubscribers: z.boolean().optional(),
      })
      .loose(),
  }),
  'status.maintenance_scheduled': z.looseObject({
    incident: z
      .looseObject({
        id,
        componentIds: z.array(z.string()),
        notifySubscribers: z.boolean().optional(),
      })
      .loose(),
  }),
  'status.incident_updated': z.looseObject({
    incidentId: id,
    updateId: id.optional(),
    kind: z.string(),
    status: z.string(),
    // The status before this update; absent on events written before it.
    previousStatus: z.string().optional(),
    body: z.string(),
    notifySubscribers: z.boolean().optional(),
  }),
  'status.maintenance_started': z.looseObject({
    incidentId: id,
    title: z.string(),
    componentIds: z.array(z.string()),
  }),
  'status.maintenance_completed': z.looseObject({
    incidentId: id,
    title: z.string(),
    componentIds: z.array(z.string()),
  }),
  'status.component_changed': z.looseObject({
    componentId: id,
    componentName: z.string(),
    previousStatus: z.string(),
    status: z.string(),
    source: z.string(),
  }),
  // A monitor's quorum confirmed it Down. Times are ISO strings; `startedAt` is
  // the first failed check, `confirmedAt` when the quorum was reached.
  'status.monitor_down': z.looseObject({
    // The payload's shape; a breaking change bumps it.
    version: z.literal(1).optional(),
    componentId: id,
    componentName: z.string(),
    downtimeId: id,
    startedAt: z.string(),
    confirmedAt: z.string(),
    postAt: z.string().nullable(),
    rootCause: z.string().nullable(),
    confirmingSourceIds: z.array(z.string()),
    uncountedSourceIds: z.array(z.string()),
    quorumRequired: z.number().int(),
    quorumTotal: z.number().int(),
    configRevision: z.number().int(),
    // Not Up once since it was created or its check last changed.
    neverUp: z.boolean(),
    // An outage that recovered minutes ago and returned: the same downtime.
    resumed: z.boolean(),
    // The group's shared incident it belongs to, and whether another monitor
    // of the group went Down first.
    groupDraftId: id.nullable().optional(),
    joinedGroup: z.boolean().optional(),
  }),
  // A monitor's quorum saw it come back Up (or Up for the first time).
  'status.monitor_up': z.looseObject({
    version: z.literal(1).optional(),
    componentId: id,
    componentName: z.string(),
    previousState: z.string(),
    downtimeId: id.nullable(),
    startedAt: z.string().nullable(),
    endedAt: z.string(),
    // The posted incident the closed downtime belongs to, when it was posted.
    incidentId: id.nullable().optional(),
    // Whether that incident resolved on its own. False when a person had
    // updated or edited it: the team is told it recovered and resolves it.
    incidentResolved: z.boolean().optional(),
  }),
  // A checked certificate crossed a warning threshold: told once per
  // threshold for each certificate (a renewed one is told afresh).
  'status.monitor_cert_expiring': z.looseObject({
    version: z.literal(1),
    componentId: id,
    componentName: z.string(),
    // When the certificate expires, and the whole days left when it was seen.
    expiresAt: z.string(),
    daysLeft: z.number().int(),
    // The warning threshold crossed, in days.
    thresholdDays: z.number().int(),
  }),
  // A monitor's Not posted incident was posted by a person.
  'status.monitor_posted': z.looseObject({
    componentId: id,
    componentName: z.string(),
    downtimeId: id,
    incidentId: id,
    postedBy: id,
    // Posted as a past incident: it had already recovered.
    pastIncident: z.boolean(),
    emailed: z.boolean(),
  }),
  // A monitor's Not posted incident posted with no person.
  'status.monitor_auto_posted': z.looseObject({
    componentId: id,
    componentName: z.string(),
    downtimeId: id,
    incidentId: id,
    // An incident resolved minutes ago, reopened ("The issue has returned").
    reopened: z.boolean(),
    emailed: z.boolean(),
    // Over the daily auto-post email cap: posted without the email.
    emailCapReached: z.boolean(),
    // A group's shared incident: its draft and every monitor it showed Down.
    groupDraftId: id.optional(),
    componentIds: z.array(id).optional(),
  }),
  // The unattended post guard held a Not posted incident back.
  'status.monitor_post_blocked': z.looseObject({
    componentId: id,
    componentName: z.string(),
    downtimeId: id,
    reason: z.string(),
    postAt: z.string().nullable(),
    groupDraftId: id.optional(),
  }),
  // Flap damping switched the monitor to Confirm first.
  'status.monitor_flap_damped': z.looseObject({
    componentId: id,
    componentName: z.string(),
    autoPosts: z.number().int(),
    windowMinutes: z.number().int(),
  }),
  // conversation
  'conversation.created': z.looseObject({ conversation: conversationRef.loose() }),
  'conversation.status_changed': z.looseObject({
    conversation: conversationRef,
    previousStatus: z.string(),
    newStatus: z.string(),
  }),
  'conversation.assigned': z.looseObject({
    conversation: conversationRef,
    assignedAgentPrincipalId: nullableStr,
    previousAgentPrincipalId: nullableStr,
  }),
  'conversation.priority_changed': z.looseObject({
    conversation: conversationRef,
    previousPriority: z.string(),
    newPriority: z.string(),
  }),
  'conversation.attribute_changed': z.looseObject({
    conversationId: id,
    conversation: conversationRef,
    key: z.string(),
    value: z.unknown(),
    source: z.string(),
  }),
  'conversation.csat_submitted': z.looseObject({
    conversation: conversationRef,
    rating: z.number(),
    comment: nullableStr,
    submittedAt: z.string(),
  }),
  'conversation.csat_comment_added': z.looseObject({
    conversation: conversationRef,
    rating: z.number(),
    comment: z.string(),
    submittedAt: z.string(),
  }),
  'conversation.csat_changed': z.looseObject({
    conversation: conversationRef,
    rating: z.number(),
    previousRating: z.number(),
    submittedAt: z.string(),
    changedAt: z.string(),
  }),
  // A note on a conversation carries conversationId; a note on a ticket's own
  // thread carries ticketId instead.
  'conversation.note_mentioned': z
    .looseObject({ conversationId: id.optional(), ticketId: id.optional() })
    .refine((d) => Boolean(d.conversationId ?? d.ticketId), {
      message: 'conversationId or ticketId is required',
    }),
  'conversation.customer_unresponsive': z.looseObject({
    conversationId: id,
    conversation: conversationRef,
    workflowId: id,
    silenceMinutes: z.number(),
    sinceAt: z.string(),
  }),
  'conversation.teammate_unresponsive': z.looseObject({
    conversationId: id,
    conversation: conversationRef,
    workflowId: id,
    silenceMinutes: z.number(),
    sinceAt: z.string(),
  }),
  // message
  'message.created': z.looseObject({ message: messageData, conversation: conversationRef }),
  'message.note_created': z.looseObject({ message: messageData, conversation: conversationRef }),
  'message.deleted': z.looseObject({
    message: z.looseObject({ id, conversationId: id }),
    conversation: conversationRef,
  }),
  'message.updated': z.looseObject({
    message: messageData,
    conversation: conversationRef,
    editedAt: z.string(),
  }),
  // ticket
  'ticket.created': z.looseObject({ ticket: ticketRef.loose() }),
  'ticket.status_changed': z.looseObject({
    ticket: ticketRef,
    previousStatus: z.string(),
    newStatus: z.string(),
    stage: nullableStr,
  }),
  'ticket.assigned': z.looseObject({
    ticket: ticketRef,
    assignedPrincipalId: nullableStr,
    previousPrincipalId: nullableStr,
    assignedTeamId: nullableStr,
    previousTeamId: nullableStr,
  }),
  'ticket.replied': z.looseObject({
    ticket: ticketRef,
    messageId: id,
    content: z.string(),
    attachments: z.array(attachment).nullable(),
    senderType: z.enum(['agent', 'visitor']),
    title: z.string(),
    authorName: nullableStr,
    requesterPrincipalId: nullableStr,
  }),
  'ticket.note_added': z.looseObject({
    ticket: ticketRef,
    messageId: id,
    content: z.string(),
    attachments: z.array(attachment).nullable(),
    senderType: z.enum(['agent', 'visitor']),
    title: z.string(),
    authorName: nullableStr,
  }),
  'ticket.external_status_changed': z.looseObject({
    ticket: ticketRef,
    title: z.string(),
    integrationType: z.string(),
    externalDisplayId: nullableStr,
    externalUrl: nullableStr,
    externalStatus: z.string(),
    transition: z.enum(['closed', 'reopened']).nullable(),
  }),
  'ticket.due_changed': z.looseObject({
    ticket: ticketRef,
    title: z.string(),
    dueAt: nullableStr,
    previousDueAt: nullableStr,
  }),
  'ticket.due_soon': z.looseObject({ ticket: ticketRef, title: z.string(), dueAt: z.string() }),
  'ticket.overdue': z.looseObject({ ticket: ticketRef, title: z.string(), dueAt: z.string() }),
  'ticket.subscriber_added': z.looseObject({
    ticket: ticketRef,
    title: z.string(),
    subscriberPrincipalId: id,
    reason: nullableStr,
  }),
  'ticket.subscriber_removed': z.looseObject({
    ticket: ticketRef,
    title: z.string(),
    subscriberPrincipalId: id,
    reason: nullableStr,
  }),
  'ticket.updated': z.looseObject({
    ticket: ticketRef,
    title: z.string(),
    previousTitle: z.string(),
    changedKeys: z.array(z.string()),
  }),
  'ticket.priority_changed': z.looseObject({
    ticket: ticketRef,
    title: z.string(),
    previousPriority: z.string(),
    newPriority: z.string(),
  }),
  'ticket.reply_updated': z.looseObject({
    ticket: ticketRef,
    messageId: id,
    content: z.string(),
    attachments: z.array(attachment).nullable(),
    senderType: z.enum(['agent', 'visitor']),
    title: z.string(),
    authorName: nullableStr,
    editedAt: z.string(),
  }),
  'ticket.reply_deleted': z.looseObject({
    ticket: ticketRef,
    messageId: id,
    senderType: z.enum(['agent', 'visitor']),
    title: z.string(),
  }),
  'ticket.attachment_added': z.looseObject({
    ticket: ticketRef,
    messageId: id,
    senderType: z.enum(['agent', 'visitor']),
    title: z.string(),
    attachment,
  }),
  'ticket.attachment_removed': z.looseObject({
    ticket: ticketRef,
    messageId: id,
    senderType: z.enum(['agent', 'visitor']),
    title: z.string(),
    attachment,
  }),
  // assistant + sla
  'assistant.handed_off': z.looseObject({ conversationId: id, reason: z.string() }),
  'assistant.resolved': z.looseObject({ conversationId: id, outcome: z.string() }),
  // SLA timer triggers (support platform §4.6). `ticketId`/`ticket` are
  // present only for the ticket-anchored time_to_resolve clock
  // (ticket-sla.service.ts); conversation clocks omit both.
  'sla.approaching_breach': z.looseObject({
    conversationId: id,
    conversation: conversationRef,
    clock: z.string(),
    dueAt: z.string(),
    ticketId: id.optional(),
    ticket: ticketRef.optional(),
  }),
  'sla.breached': z.looseObject({
    conversationId: id,
    conversation: conversationRef,
    clock: z.string(),
    dueAt: z.string(),
    ticketId: id.optional(),
    ticket: ticketRef.optional(),
  }),
  // --- WO-6a: identity/admin plane (new, catalogue-only) ---
  'apikey.created': z.looseObject({ apiKeyId: id, name: z.string(), scopes: z.array(z.string()) }),
  'apikey.deleted': z.looseObject({ apiKeyId: id }),
  'apikey.updated': z.looseObject({ apiKeyId: id, changedKeys: z.array(z.string()) }),
  'settings.updated': z.looseObject({ changedKeys: z.array(z.string()) }),
  // --- WO-6b: content / taxonomy plane (new, catalogue-only) ---
  'board.created': z.looseObject({ boardId: id, name: z.string(), slug: z.string() }),
  'board.updated': z.looseObject({ boardId: id, changedKeys: z.array(z.string()) }),
  'board.deleted': z.looseObject({ boardId: id }),
  'tag.created': z.looseObject({ tagId: id, name: z.string() }),
  'tag.deleted': z.looseObject({ tagId: id }),
  'article.published': z.looseObject({ articleId: id, title: z.string() }),
  'article.updated': z.looseObject({ articleId: id, changedKeys: z.array(z.string()) }),
  'article.deleted': z.looseObject({ articleId: id }),
  // Help center translations: one language of an article.
  'article.translation_published': z.looseObject({
    articleId: id,
    locale: z.string(),
    title: z.string(),
  }),
  'article.translation_updated': z.looseObject({
    articleId: id,
    locale: z.string(),
    title: z.string(),
    status: z.enum(['draft', 'published']),
  }),
  'article.translation_needs_update': z.looseObject({
    articleId: id,
    locale: z.string(),
    articleRevision: z.number().int(),
    translationRevision: z.number().int(),
  }),
  'article.translation_update_ready': z.looseObject({
    articleId: id,
    locale: z.string(),
    articleRevision: z.number().int(),
    checksPassed: z.boolean(),
    problems: z.array(z.object({ code: z.string(), detail: z.string().optional() })),
  }),
  // --- WO-6c: crm / ops plane (new, catalogue-only) ---
  'company.created': z.looseObject({ companyId: id, name: z.string() }),
  'company.deleted': z.looseObject({ companyId: id }),
} as const

export type PayloadFor<T extends keyof typeof P> = z.infer<(typeof P)[T]>
