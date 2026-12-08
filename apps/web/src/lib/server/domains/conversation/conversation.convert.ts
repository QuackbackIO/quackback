/**
 * Turn a support-inbox conversation into a feedback post — the feedback-platform
 * differentiator. An agent either creates a new post attributed to the VISITOR
 * (so the loop closes back to them) or upvotes an existing post on the
 * visitor's behalf (AI dedupe surfaces candidates in the UI). The conversation
 * is linked to the post via post_external_links for traceability.
 */
import {
  db,
  type Transaction,
  conversationMessages,
  files,
  postExternalLinks,
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
} from '@/lib/server/db'
import type { ConversationId, FileId, PostId, BoardId, PrincipalId } from '@quackback/ids'
import { ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { config } from '@/lib/server/config'
import type { Actor } from '@/lib/server/policy/types'
import { canActAsAgent } from '@/lib/server/policy/conversation'
import { assertConversationVisible } from './conversation-visibility'
import type { ConversationAuthorInput } from './conversation.types'
import { isTestCustomer } from '@/lib/server/test-data'
import { customerVisibleMessageSql } from '@/lib/server/messages/customer-audience'
import { familyFor, type FileFamily } from '@/lib/shared/files/file-types'
import {
  invalidAttachment,
  MAX_OWNER_ATTACHMENTS,
  tooManyAttachments,
} from '@/lib/server/domains/files/files.attach'

export interface ConvertConversationToPostInput {
  conversationId: ConversationId
  boardId: BoardId
  title?: string
  content?: string
  /** When set, upvote this existing post on the visitor's behalf instead of creating one. */
  asUpvoteOfPostId?: PostId
  /** Verbatim message text from the visitor — attached as a private team-only comment on the
   *  upvoted post so the original context is never lost. Only used on the upvote path. */
  sourceMessageContent?: string
  /**
   * Files from the conversation's messages to copy onto the new post, one by
   * one as the agent ticks them. Each must be on a message the customer can
   * see (see `postableConversationFiles`). Not carried on the upvote path: an
   * existing post never takes files from here.
   */
  fileIds?: readonly string[]
}

/** A file from a conversation that may be carried onto a post. */
export interface PostableConversationFile {
  fileId: FileId
  name: string
  contentType: string
  size: number
  family: FileFamily
}

export interface ConvertConversationToPostResult {
  postId: PostId
  created: boolean
  boardSlug: string | null
}

/**
 * The files on a conversation's messages that a post may take: those on live
 * messages the customer can see (`customerVisibleMessageSql`, the rule every
 * customer read uses), in the order they were sent. A file on an internal
 * note or a team-only notice is never one of them: a post can be public, and
 * those are for the team alone. Ticket-parented rows are left out too; since
 * the convergence migration they are notes (see `conversationMessages`).
 *
 * The snapshot is not trusted alone: the file's row must belong to one of
 * those messages, so a snapshot naming a file held elsewhere offers nothing.
 * With `lock`, inside the post's transaction, the messages are held
 * `FOR SHARE` so none is deleted or hidden before the post commits.
 */
async function postableFiles(
  executor: typeof db | Transaction,
  conversationId: ConversationId,
  opts: { lock?: boolean } = {}
): Promise<PostableConversationFile[]> {
  const query = executor
    .select({ id: conversationMessages.id, attachments: conversationMessages.attachments })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        customerVisibleMessageSql(),
        isNull(conversationMessages.deletedAt),
        isNotNull(conversationMessages.attachments)
      )
    )
    .orderBy(conversationMessages.createdAt, conversationMessages.id)
  const messages = opts.lock ? await query.for('share') : await query
  const named: FileId[] = []
  for (const message of messages) {
    for (const attachment of message.attachments ?? []) {
      const id = attachment.fileId as FileId | undefined
      if (id && !named.includes(id)) named.push(id)
    }
  }
  if (named.length === 0) return []
  // A file the retention sweep removed (its message was deleted) is not
  // offered, nor one never attached: a staged file would be moved onto the
  // post rather than copied, and the message must keep its own.
  const rows = await executor
    .select({
      id: files.id,
      name: files.name,
      contentType: files.contentType,
      size: files.size,
      family: files.family,
    })
    .from(files)
    .where(
      and(
        inArray(files.id, named),
        inArray(
          files.messageId,
          messages.map((m) => m.id)
        ),
        isNull(files.deletedAt),
        isNotNull(files.attachedAt)
      )
    )
  const byId = new Map(rows.map((r) => [r.id as string, r]))
  return named.flatMap((id) => {
    const row = byId.get(id)
    if (!row) return []
    return [
      {
        fileId: id,
        name: row.name,
        contentType: row.contentType,
        size: row.size,
        family: (row.family as FileFamily | null) ?? familyFor(row.name, row.contentType),
      },
    ]
  })
}

/** Refuses anyone who may not turn this conversation into a post. */
async function assertMayConvert(conversationId: ConversationId, actor: Actor) {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  return assertConversationVisible(conversationId, actor)
}

/** The files a teammate may tick when turning this conversation into a post. */
export async function postableConversationFiles(
  conversationId: ConversationId,
  actor: Actor
): Promise<PostableConversationFile[]> {
  await assertMayConvert(conversationId, actor)
  return postableFiles(db, conversationId)
}

/**
 * The requested files, checked against the conversation: each must be one
 * `postableFiles` offers. Anything else gets the same refusal an unknown file
 * does, so a request learns nothing about files elsewhere.
 */
async function checkedFileIds(
  conversationId: ConversationId,
  requested: readonly string[] | undefined
): Promise<FileId[]> {
  const ids = [...new Set(requested ?? [])]
  if (ids.length === 0) return []
  if (ids.length > MAX_OWNER_ATTACHMENTS) throw tooManyAttachments()
  await assertStillPostable(db, conversationId, ids)
  return ids as FileId[]
}

/** Refuses unless every id is one `postableFiles` offers now. */
async function assertStillPostable(
  executor: typeof db | Transaction,
  conversationId: ConversationId,
  ids: readonly string[],
  opts: { lock?: boolean } = {}
): Promise<void> {
  const offered = new Set<string>(
    (await postableFiles(executor, conversationId, opts)).map((f) => f.fileId)
  )
  if (!ids.every((id) => offered.has(id))) throw invalidAttachment()
}

export async function createPostFromConversation(
  input: ConvertConversationToPostInput,
  ctx: { agentActor: Actor; agentPrincipalId: PrincipalId; agent: ConversationAuthorInput }
): Promise<ConvertConversationToPostResult> {
  const conversation = await assertMayConvert(input.conversationId, ctx.agentActor)
  const visitorPrincipalId = conversation.visitorPrincipalId
  if (await isTestCustomer(visitorPrincipalId)) {
    throw new ForbiddenError(
      'CANNOT_CONVERT_TEST_CONVERSATION',
      'Test conversations cannot be tracked as feedback'
    )
  }
  const externalUrl = `${config.baseUrl.replace(/\/$/, '')}/admin/inbox?i=${input.conversationId}`

  let postId: PostId
  let created: boolean
  let boardSlug: string | null = null

  if (input.asUpvoteOfPostId) {
    const { addVoteOnBehalf } = await import('@/lib/server/domains/posts/post.voting')
    await addVoteOnBehalf(
      input.asUpvoteOfPostId,
      visitorPrincipalId,
      { type: 'live_chat', externalUrl },
      ctx.agentPrincipalId
    )
    if (input.sourceMessageContent?.trim()) {
      const { createComment } = await import('@/lib/server/domains/comments/comment.service')
      await createComment(
        {
          postId: input.asUpvoteOfPostId,
          content: `Tracked from a support conversation:\n\n${input.sourceMessageContent.trim()}`,
          isPrivate: true,
        },
        {
          principalId: ctx.agentPrincipalId,
          role: ctx.agentActor.role as 'admin' | 'member',
          name: ctx.agent.displayName ?? undefined,
          email: ctx.agent.email ?? undefined,
        },
        ctx.agentActor,
        // The customer's words may paste a link to a file they sent in the
        // chat; it is dropped rather than refusing the conversion.
        { unusableFiles: 'strip' }
      )
    }
    postId = input.asUpvoteOfPostId
    created = false
  } else {
    const title = input.title?.trim()
    if (!title) throw new ValidationError('VALIDATION_ERROR', 'A title is required')
    const fileIds = await checkedFileIds(input.conversationId, input.fileIds)
    const { createPost } = await import('@/lib/server/domains/posts/post.service')
    // Attribute the post to the visitor; the agent actor satisfies the
    // moderation gate (team bypasses approval). createPost auto-subscribes and
    // auto-upvotes the author (the visitor).
    const result = await createPost(
      {
        boardId: input.boardId,
        title,
        content: input.content,
        widgetMetadata: { source: 'live_chat', conversationId: input.conversationId },
        trackedByPrincipalId: ctx.agentPrincipalId,
        attachments: fileIds.map((fileId) => ({ fileId })),
      },
      { principalId: visitorPrincipalId, actor: ctx.agentActor },
      {
        // The customer's words may paste a link to a file they sent in the
        // chat; it is dropped rather than refusing the conversion.
        unusableFiles: 'strip',
        // Each file was checked above to be on a message of this conversation
        // the customer can see, which the agent may view: the post takes a
        // copy, and the message keeps its own.
        copyFilesOwnedElsewhere: true,
        // Checked again in the post's transaction, holding the messages: one
        // deleted or turned into a note since the check above gives nothing.
        confirmAttachments: fileIds.length
          ? (tx) => assertStillPostable(tx, input.conversationId, fileIds, { lock: true })
          : undefined,
      }
    )
    postId = result.id
    boardSlug = result.boardSlug
    created = true
  }

  // Durable conversation -> post link (idempotent on the unique external-link key).
  await db
    .insert(postExternalLinks)
    .values({
      postId,
      integrationType: 'live_chat',
      externalId: input.conversationId,
      externalUrl,
      externalDisplayId: conversation.subject ?? null,
    })
    .onConflictDoNothing()

  // Confirmation embed to the customer thread so they can follow/upvote the post.
  // The embed resolver viewer-scopes the card's content at render time, so a post
  // the visitor can't see degrades to "unavailable" — no gated content leaks.
  const { sendAgentMessage } = await import('./conversation.service')
  const { postEmbedDoc } = await import('./conversation.cards')
  await sendAgentMessage(
    input.conversationId,
    '',
    ctx.agent,
    ctx.agentActor,
    undefined,
    postEmbedDoc(postId),
    undefined,
    { card: true }
  )

  return { postId, created, boardSlug }
}
