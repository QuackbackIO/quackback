/* oxlint-disable max-lines -- updatePost handles all side-effects (status, tags, owner, mentions)
 * in one function to avoid multiple DB round-trips; extraction would complicate transaction
 * semantics. announcePublishedPost was already split to post.announce.ts. */

/**
 * Post Service - Core CRUD operations
 *
 * This service handles basic post operations:
 * - Post creation and updates
 * - Post retrieval by ID
 *
 * For other operations, see:
 * - post.voting.ts - Vote operations
 * - post.status.ts - Status changes
 * - post.query.ts - Complex queries (inbox, export)
 * - post.permissions.ts - User edit/delete permissions
 */

import {
  db,
  and,
  boards,
  eq,
  inArray,
  postStatuses,
  posts,
  postTagAssignments,
  postTags,
  postVotes,
  principal as principalTable,
  type Post,
  type TiptapContent,
  type Transaction,
} from '@/lib/server/db'
import { sql, isNull, or, desc } from 'drizzle-orm'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { enforceCountLimit } from '@/lib/server/domains/settings/tier-enforce'
import { createId } from '@quackback/ids'
import { type PostId, type PrincipalId, type UserId, type PostTagId } from '@quackback/ids'
import {
  dispatchPostStatusChanged,
  dispatchPostUpdated,
  dispatchPostOwnerAssigned,
  buildEventActor,
} from '@/lib/server/events/dispatch'
import { announcePublishedPost } from './post.announce'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { isPausedTeamSeat } from '../plan-limits/plan-limits.seats'
import { isTeamMember } from '@/lib/shared/roles'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { markdownToTiptapJson, projectContentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import { discardRehostedImages, rehostExternalImages } from '@/lib/server/content/rehost-images'
import { checkInlineFiles, promoteInlineFiles } from '@/lib/server/domains/files/files.inline'
import { subscribeToPost } from '@/lib/server/domains/subscriptions/subscription.service'
import type { CreatePostInput, UpdatePostInput, CreatePostResult } from './post.types'
import { createActivity } from '@/lib/server/domains/activity/activity.service'
import type { FeedbackReceipt } from '@/lib/server/feedback-receipt'
import {
  canViewPost,
  canCreatePost,
  ANONYMOUS_ACTOR,
  isTeamActor,
  type Actor,
} from '@/lib/server/policy'
import { contentHoldReason } from '@/lib/server/content/content-holds'
import { getPortalConfig } from '@/lib/server/domains/settings/settings.service'
import { startOfUtcMonth } from '@/lib/shared/utils/date'
import { extractMentions, extractMentionExcerpts } from './extract-mentions'
import { syncPostMentions } from './sync-post-mentions'
import {
  CUSTOM_FIELDS_INVALID,
  validatePostCustomFieldValues,
} from '@/lib/shared/post-custom-fields'
import type { CustomFieldValues } from '@/lib/shared/db-types'
import { buildPostUrl } from '@/lib/server/integrations/message-utils'
import { logger } from '@/lib/server/logger'
import { isTestCustomer, notTestPrincipal } from '@/lib/server/test-data'
import { resolveTestFeedbackActor } from '@/lib/server/test-customer-feedback'
import { getSectionOrigins } from '@/lib/server/domains/settings/section-links'
import { assertBoardOpen } from '@/lib/server/domains/plan-limits/plan-limits.board-guard'
import type { StatusChangeCommentInput } from './post.status'
import { afterCommit } from '@/lib/server/workspaces/after-commit'
import { takeOverHeldStatusNotice } from './post.status-hold'
import { queuePostLanguageNaming } from './post-language.queue'
import {
  attachFilesToPost,
  namesHeldMediaFile,
  prepareAttachments,
  type PreparedAttachments,
} from '@/lib/server/domains/files/files.attach'
import type { AttachmentSender } from '@/lib/server/domains/files/files.service'
import { publishedAttachments } from '@/lib/server/domains/files/files.links'

const log = logger.child({ component: 'posts' })

/**
 * Refuse a tag list the assignment insert would fail on or should not write:
 * a repeated id, or one naming no live tag. `kept` are the tags the post
 * already carries; they stay assignable after the tag itself is deleted, so
 * re-sending a post's current tags never fails.
 */
async function assertAssignableTags(
  tagIds: readonly PostTagId[],
  kept: readonly PostTagId[] = []
): Promise<void> {
  if (new Set(tagIds).size !== tagIds.length) {
    throw new ValidationError('VALIDATION_ERROR', 'Tag IDs must not repeat')
  }
  const wanted = tagIds.filter((tagId) => !kept.includes(tagId))
  if (wanted.length === 0) return
  const live = await db
    .select({ id: postTags.id })
    .from(postTags)
    .where(and(inArray(postTags.id, wanted), isNull(postTags.deletedAt)))
  const found = new Set(live.map((t) => t.id))
  const missing = wanted.find((tagId) => !found.has(tagId))
  if (missing) {
    throw new NotFoundError('TAG_NOT_FOUND', `PostTag with ID ${missing} not found`)
  }
}

/**
 * Create a new post
 *
 * Validates that:
 * - Board exists and belongs to the organization
 * - User has permission to create posts
 * - Input data is valid
 *
 * Dispatches a post.created event for webhooks, Slack, etc.
 *
 * @param input - Post creation data
 * @param author - Author information (principalId, userId, name, email)
 * @returns Result containing the created post or an error
 */
export async function createPost(
  input: CreatePostInput,
  author: {
    principalId: PrincipalId
    userId?: UserId
    name?: string
    email?: string
    displayName?: string
    actor?: Actor
  },
  options?: {
    receipt?: FeedbackReceipt<PostId>
    /** Establish a reference atomically, before any post.created events. */
    afterInsert?: (tx: Transaction, postId: PostId) => Promise<void>
    skipDispatch?: boolean
    headers?: Headers
    /**
     * Who is attaching `input.attachments`: the caller, not the author a
     * teammate may be writing for. Defaults to the author attaching only
     * their own uploads.
     */
    attachmentSender?: AttachmentSender
    /**
     * Strip file URLs the body can't keep instead of refusing the post: for
     * text carried over from elsewhere (a conversation turned into a post).
     */
    unusableFiles?: 'refuse' | 'strip'
    /**
     * Copy files a message owns into the post. Only for a caller that has
     * checked the sender may read each file where it is now (turning a
     * conversation into a post); see `PrepareAttachmentsOptions`.
     */
    copyFilesOwnedElsewhere?: boolean
    /**
     * Runs in the post's transaction just before the files are taken: a
     * caller that checked where the files come from checks again, under the
     * same transaction, so nothing changed in between. A throw aborts the
     * post and discards the copies.
     */
    confirmAttachments?: (tx: Transaction) => Promise<void>
  }
): Promise<CreatePostResult> {
  log.info({ board_id: input.boardId }, 'create post')

  // Validate input before the tier gate — invalid input doesn't deserve a
  // count(*) query.
  const title = input.title?.trim()
  const content = input.content?.trim() ?? ''

  if (!title) {
    throw new ValidationError('VALIDATION_ERROR', 'Title is required')
  }
  if (title.length > 200) {
    throw new ValidationError('VALIDATION_ERROR', 'Title must not exceed 200 characters')
  }
  if (content.length > 10000) {
    throw new ValidationError('VALIDATION_ERROR', 'Content must not exceed 10,000 characters')
  }

  // Tier-limit gate (no-op in OSS — getTierLimits short-circuits to OSS_TIER_LIMITS
  // which has maxPosts: null, so enforceCountLimit returns immediately).
  // A test customer's idea is test data: it never counts toward a plan limit.
  const testIdea = await isTestCustomer(author.principalId)
  const limits = await getTierLimits()
  if (!testIdea && !options?.receipt?.savedId)
    await enforceCountLimit({
      limit: limits.maxPosts,
      name: 'maxPosts',
      friendly: 'posts',
      currentCount: async () => {
        const [row] = await db
          .select({ count: sql<number>`count(*)::int` })
          .from(posts)
          .where(and(isNull(posts.deletedAt), notTestPrincipal(posts.principalId)))
        return row?.count ?? 0
      },
    })

  // Refuse a bad tag list before anything is written, so it leaves no post.
  if (input.tagIds) await assertAssignableTags(input.tagIds)

  // Validate board exists and get status in parallel.
  // The deletedAt filter here is load-bearing: rehostExternalImages (below) uploads
  // to S3 before the locked recheck inside the transaction. Without this filter, a
  // soft-deleted board would only be rejected AFTER the S3 write, orphaning the
  // uploaded objects.
  const needsDefaultStatus = !input.statusId
  const [board, statusResult] = await Promise.all([
    db.query.boards.findFirst({
      where: and(eq(boards.id, input.boardId), isNull(boards.deletedAt)),
    }),
    needsDefaultStatus
      ? db
          .select()
          .from(postStatuses)
          // The status marked default, as the portal and admin dialog use;
          // the open slug only when no status is marked.
          .where(
            and(
              isNull(postStatuses.deletedAt),
              or(eq(postStatuses.isDefault, true), eq(postStatuses.slug, 'open'))
            )
          )
          .orderBy(desc(postStatuses.isDefault))
          .limit(1)
          .then((rows) => rows[0])
      : db.query.postStatuses.findFirst({
          where: and(eq(postStatuses.id, input.statusId!), isNull(postStatuses.deletedAt)),
        }),
  ])

  if (!board) {
    throw new NotFoundError('BOARD_NOT_FOUND', `Board with ID ${input.boardId} not found`)
  }
  const createActor = author.actor?.testFeedback
    ? await resolveTestFeedbackActor(author.actor)
    : (author.actor ?? ANONYMOUS_ACTOR)
  // A retry reads an existing post. Apply visibility and ownership checks
  // before returning it, even if the board no longer takes new posts or
  // its required fields have changed since the original save.
  if (options?.receipt?.savedId) {
    const saved = await db.query.posts.findFirst({
      where: and(
        eq(posts.id, options.receipt.savedId),
        eq(posts.boardId, board.id),
        eq(posts.principalId, author.principalId),
        isNull(posts.deletedAt)
      ),
    })
    if (
      !saved ||
      !canViewPost(createActor, { ...saved, authorIsTest: testIdea }, { access: board.access })
        .allowed
    )
      throw new NotFoundError('POST_NOT_FOUND', 'Post not found')
    return { ...saved, boardSlug: board.slug }
  }

  await assertBoardOpen(board.id, board.readOnly ?? false)

  // Validate submitted custom-field answers against the board's declared
  // fields. Unknown keys are dropped by the validator; a missing required
  // field rejects the submission before any row is written.
  const boardCustomFields = board.settings?.customFields ?? []
  let customFieldValues: CustomFieldValues | null = null
  if (boardCustomFields.length > 0) {
    const parsed = validatePostCustomFieldValues(boardCustomFields, input.customFields ?? {})
    if (!parsed.ok) {
      // Its own code, so a composer that loaded the board before its fields
      // changed can say so and fetch them again.
      throw new ValidationError(CUSTOM_FIELDS_INVALID, parsed.errors[0].message)
    }
    customFieldValues = parsed.values
  }

  // Workspace moderation gate. Submissions matching the configured
  // requireApproval category land in 'pending' instead of 'published'.
  // Team always bypasses.
  const portalConfig = await getPortalConfig()
  const createDecision = canCreatePost(
    createActor,
    { access: board.access },
    portalConfig.moderationDefault.requireApproval
  )
  if (!createDecision.allowed) {
    throw new ValidationError('POST_CREATE_DENIED', createDecision.reason)
  }
  // Provisional — recomputed authoritatively under the board row lock inside
  // the transaction below (closes the TOCTOU across the image-rehost window).
  let moderationState: 'published' | 'pending' = createDecision.requiresApproval
    ? 'pending'
    : 'published'
  let holdReason: ReturnType<typeof contentHoldReason> = null

  // Determine statusId - either from input or the default status
  let statusId = input.statusId
  if (!statusId) {
    if (!statusResult) {
      throw new ValidationError(
        'VALIDATION_ERROR',
        'No default status found. Please ensure post statuses are configured for this organization.'
      )
    }
    statusId = statusResult.id
  } else {
    // Validate provided statusId exists
    if (!statusResult) {
      throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${input.statusId} not found`)
    }
  }

  // Create post, add tags, and auto-upvote in a single transaction
  // Who takes files into the post, inline or attached.
  const sender = options?.attachmentSender ?? {
    principalId: author.actor?.principalId ?? author.principalId,
    canAttachAnyFile: false,
  }
  // Uploaded files the body names are checked (and shown ones copied) before
  // any attachment is taken, so a refused body takes nothing.
  const promoted = await promoteInlineFiles(input.contentJson ?? markdownToTiptapJson(content), {
    contentType: 'post',
    sender,
    unusable: options?.unusableFiles,
  })
  // The rest of the write runs inside: a refusal from here on (an attachment,
  // the board recheck) deletes the copies the promotion made.
  const uploadedKeys: string[] = []
  const saving = promoted.run(async (parsedContentJson) => {
    const contentJson = await rehostExternalImages(parsedContentJson, {
      contentType: 'post',
      principalId: author.principalId,
      uploadedKeys,
    })

    // Files are checked and copied last of all, once nothing else can refuse the
    // post, and before the transaction: a copy is a storage call.
    const preparedAttachments = input.attachments?.length
      ? await prepareAttachments(input.attachments, sender, null, {
          copyFilesOwnedElsewhere: options?.copyFilesOwnedElsewhere,
        })
      : null

    // An attached image or video is held as an inline one is. Read here: the decision is
    // made under the board lock below.
    const attachesImage =
      !!portalConfig.moderationDefault?.holdImages && (await namesHeldMediaFile(input.attachments))

    return db
      .transaction(async (tx) => {
        // Re-fetch the board (with its access matrix) under a row lock to close the
        // TOCTOU between the precheck above and the insert. Two races are covered:
        // (1) an admin soft-deletes the board — the insert would otherwise land the
        // post under a deleted board (no FK violation; only deletedAt is set); and
        // (2) an admin tightens the submit tier or flips moderation while the
        // network-bound rehostExternalImages call above runs. SELECT ... FOR UPDATE
        // serializes board writes for the transaction, so re-running canCreatePost
        // against the locked access is decisive, and moderationState is derived
        // from it rather than the stale precheck.
        const [lockedBoard] = await tx
          .select({ access: boards.access })
          .from(boards)
          .where(and(eq(boards.id, input.boardId), isNull(boards.deletedAt)))
          .for('update')
        if (!lockedBoard) {
          throw new NotFoundError('BOARD_NOT_FOUND', `Board with ID ${input.boardId} not found`)
        }
        const lockedActor = createActor.testFeedback
          ? await resolveTestFeedbackActor(createActor, tx)
          : createActor
        const lockedDecision = canCreatePost(
          lockedActor,
          { access: lockedBoard.access },
          portalConfig.moderationDefault.requireApproval
        )
        if (!lockedDecision.allowed) {
          throw new ValidationError('POST_CREATE_DENIED', lockedDecision.reason)
        }
        moderationState = lockedDecision.requiresApproval ? 'pending' : 'published'
        const actor = lockedActor
        holdReason = isTeamActor(actor)
          ? null
          : contentHoldReason(
              portalConfig.moderationDefault,
              contentJson,
              `${title}\n${content}`,
              attachesImage
            )
        if (holdReason) moderationState = 'pending'

        const [newPost] = await tx
          .insert(posts)
          .values({
            boardId: input.boardId,
            title,
            // Store the markdown projection of the canonical contentJson so every
            // consumer of the `content` column (webhooks, notifications) sees images.
            content: projectContentJsonToMarkdown(contentJson, content),
            contentJson,
            statusId,
            principalId: author.principalId,
            widgetMetadata: input.widgetMetadata ?? null,
            customFieldValues,
            trackedByPrincipalId: input.trackedByPrincipalId ?? null,
            voteCount: 1,
            moderationState,
            ...(input.createdAt && { createdAt: input.createdAt }),
          })
          .returning()

        // Add tags if provided
        if (input.tagIds && input.tagIds.length > 0) {
          await tx
            .insert(postTagAssignments)
            .values(input.tagIds.map((tagId) => ({ postId: newPost.id, tagId })))
        }

        // Auto-upvote by the author
        await tx.insert(postVotes).values({
          id: createId('post_vote'),
          postId: newPost.id,
          principalId: author.principalId,
        })

        await options?.receipt?.remember?.(tx, newPost.id)
        await options?.afterInsert?.(tx, newPost.id)

        // Include held posts so the author can follow the thread after approval.
        // A failed subscription must roll back the post before the caller retries.
        if (!options?.skipDispatch) {
          await subscribeToPost(author.principalId, newPost.id, 'author', { tx })
        }

        let attachments
        if (preparedAttachments) {
          await options?.confirmAttachments?.(tx)
          attachments = await attachFilesToPost(tx, preparedAttachments, newPost.id)
        }
        // Once this callback returns, COMMIT can succeed even if its reply is
        // lost. Never delete an image that a committed post might reference.
        uploadedKeys.length = 0
        return attachments ? { ...newPost, attachments } : newPost
      })
      .catch(async (err) => {
        // The copies made for this post belong to nothing now.
        await preparedAttachments?.discard()
        throw err
      })
  })
  const post = await saving.catch(async (error) => {
    if (uploadedKeys.length) await discardRehostedImages(uploadedKeys)
    throw error
  })

  if (moderationState === 'pending') {
    await recordAuditEvent({
      event: 'post.moderation.held',
      actor: {
        userId: author.userId,
        email: author.email,
        role: author.actor?.role ?? null,
        type: author.actor?.principalType ?? 'anonymous',
      },
      headers: options?.headers,
      target: { type: 'post', id: post.id },
      after: { moderationState: 'pending' },
      metadata: {
        principalType: author.actor?.principalType ?? 'anonymous',
        ...(holdReason ? { reason: holdReason } : {}),
        previouslyPublished: false,
      },
    })
  }

  // AI auto-tagging: evaluate the post against every tag carrying an AI
  // prompt. Fire-and-forget like the embedding regen in updatePost — the
  // service degrades to a no-op on any AI failure and never blocks creation.
  // A test idea spends no AI tokens.
  if (!testIdea)
    import('./post.autotag')
      .then(({ autoTagPost }) => autoTagPost(post.id, post.title, post.content ?? ''))
      .catch((err) => log.error({ err, post_id: post.id }, 'ai auto-tag failed'))

  // Name the post's language on the worker, so its own readers need no AI call.
  await queuePostLanguageNaming(post.id)

  if (!options?.skipDispatch) {
    createActivity({
      postId: post.id,
      principalId: author.principalId,
      type: 'post.created',
      metadata: { boardName: board.name },
    })

    // External dispatch (webhooks, Slack, @-mention emails) is deferred until
    // the post is visible. A held post must not trigger integrations until a
    // moderator approves it — approvePostFn calls announcePublishedPost() then.
    if (moderationState === 'published') {
      await announcePublishedPost(post.id, {
        post: {
          id: post.id,
          title: post.title,
          content: post.content,
          boardId: post.boardId,
          contentJson: post.contentJson,
          voteCount: post.voteCount,
          attachments: post.attachments,
        },
        board: { slug: board.slug, name: board.name },
        author,
        // On a teammate's create for a customer, the teammate wrote the text.
        writerPrincipalId: author.actor?.principalId ?? author.principalId,
      })
    }
  }

  return { ...post, boardSlug: board.slug }
}

/**
 * Refuse a post update that would fail, without writing anything: a missing
 * or deleted post, an unknown status, a bad title or content, an owner who is
 * not a teammate, or tags that cannot be assigned. A caller that writes
 * something else first (a status change with a comment, which emails
 * followers) runs this before, so a refused request writes and sends nothing.
 */
export async function assertPostUpdateValid(
  id: PostId,
  input: UpdatePostInput,
  sender?: AttachmentSender
): Promise<void> {
  const { existingPost } = await checkPostUpdate(id, input)
  if (sender && (input.contentJson !== undefined || input.content !== undefined)) {
    await checkInlineFiles(postBodyOf(input), {
      contentType: 'post',
      sender,
      previous: existingPost.contentJson,
    })
  }
}

/** The document an update's body describes. */
function postBodyOf(input: UpdatePostInput): TiptapContent {
  return input.contentJson ?? markdownToTiptapJson((input.content ?? '').trim())
}

/** {@link assertPostUpdateValid}, returning what it read for updatePost. */
async function checkPostUpdate(id: PostId, input: UpdatePostInput) {
  // Get existing post; a deleted post is not found, so it cannot be edited
  const existingPost = await db.query.posts.findFirst({
    where: and(eq(posts.id, id), isNull(posts.deletedAt)),
  })
  if (!existingPost) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${id} not found`)
  }

  const statusChanged = input.statusId !== undefined && input.statusId !== existingPost.statusId

  // Verify post belongs to this organization (via its board)
  const [board, previousStatus, newStatus] = await Promise.all([
    db.query.boards.findFirst({ where: eq(boards.id, existingPost.boardId) }),
    statusChanged && existingPost.statusId
      ? db.query.postStatuses.findFirst({ where: eq(postStatuses.id, existingPost.statusId) })
      : null,
    statusChanged
      ? db.query.postStatuses.findFirst({
          where: and(eq(postStatuses.id, input.statusId!), isNull(postStatuses.deletedAt)),
        })
      : null,
  ])

  if (!board) {
    throw new NotFoundError('BOARD_NOT_FOUND', `Board with ID ${existingPost.boardId} not found`)
  }
  if (statusChanged && !newStatus) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${input.statusId} not found`)
  }

  // Validate input
  if (input.title !== undefined) {
    if (!input.title.trim()) {
      throw new ValidationError('VALIDATION_ERROR', 'Title cannot be empty')
    }
    if (input.title.length > 200) {
      throw new ValidationError('VALIDATION_ERROR', 'Title must be 200 characters or less')
    }
  }
  if (input.content !== undefined) {
    if (input.content.length > 10000) {
      throw new ValidationError('VALIDATION_ERROR', 'Content must be 10,000 characters or less')
    }
  }

  // A post's owner is a teammate: refuse a customer (or nobody) before writing.
  if (input.ownerPrincipalId && input.ownerPrincipalId !== existingPost.ownerPrincipalId) {
    const owner = await db.query.principal.findFirst({
      where: eq(principalTable.id, input.ownerPrincipalId),
      columns: { id: true, type: true, role: true, blockedAt: true },
    })
    if (
      !owner ||
      owner.type !== 'user' ||
      !isTeamMember(owner.role) ||
      owner.blockedAt ||
      (await isPausedTeamSeat(owner))
    ) {
      throw new ValidationError('INVALID_OWNER', 'A post owner must be a teammate')
    }
  }

  // Capture current tag IDs before update (for activity diff), and refuse a
  // tag list the replacement would fail on before anything is written
  let currentTagIds: PostTagId[] = []
  if (input.tagIds !== undefined) {
    const currentTags = await db
      .select({ tagId: postTagAssignments.tagId })
      .from(postTagAssignments)
      .where(eq(postTagAssignments.postId, id))
    currentTagIds = currentTags.map((t) => t.tagId)
    await assertAssignableTags(input.tagIds, currentTagIds)
  }

  return { existingPost, board, previousStatus, newStatus, statusChanged, currentTagIds }
}

/**
 * Check and copy the files an update names, before anything is written. The
 * post's own files pass through. Whoever calls this discards the set if the
 * update fails.
 */
export function preparePostAttachments(
  id: PostId,
  attachments: ReadonlyArray<{ fileId: string }>,
  sender: AttachmentSender
): Promise<PreparedAttachments> {
  return prepareAttachments(attachments, sender, { postId: id })
}

/**
 * Update an existing post
 *
 * Validates that:
 * - Post exists and belongs to the organization
 * - Update data is valid
 *
 * Note: Authorization is handled at the action layer before calling this function.
 *
 * @param id - Post ID to update
 * @param input - Update data
 * @returns Result containing the updated post or an error
 */
export async function updatePost(
  id: PostId,
  input: UpdatePostInput,
  actor: {
    principalId: PrincipalId
    userId?: UserId
    email?: string
    displayName?: string
  },
  options: {
    /** notifySubscribers false: a status change tells no follower. Default true. */
    notifySubscribers?: boolean
    /** Who is attaching `input.attachments`. Defaults to the actor's own uploads. */
    attachmentSender?: AttachmentSender
    /** A teammate's note accompanying the status in this edit. */
    statusComment?: StatusChangeCommentInput
  } = {}
): Promise<Post> {
  log.info({ post_id: id }, 'update post')
  if (!actor?.principalId) {
    throw new ValidationError('VALIDATION_ERROR', 'Actor principal ID is required for post updates')
  }

  const { existingPost, board, previousStatus, newStatus, statusChanged, currentTagIds } =
    await checkPostUpdate(id, input)

  // Build update data
  const updateData: Partial<Post> = {}
  if (input.title !== undefined) updateData.title = input.title.trim()
  // New words may be in another language; post translation names it again.
  if (input.title !== undefined || input.contentJson !== undefined || input.content !== undefined)
    updateData.contentLanguage = null
  // Who takes files into the post, inline or attached.
  const sender = options.attachmentSender ?? {
    principalId: actor.principalId,
    canAttachAnyFile: false,
  }
  const bodySent = input.contentJson !== undefined || input.content !== undefined
  const promoted = await promoteInlineFiles(bodySent ? postBodyOf(input) : null, {
    contentType: 'post',
    sender,
    previous: existingPost.contentJson,
  })
  // The rest of the write runs inside: a refusal from here on deletes the
  // copies the promotion made.
  const updated = await promoted.run(async (parsed) => {
    if (bodySent) {
      const contentJson = await rehostExternalImages(parsed!, {
        contentType: 'post',
        principalId: existingPost.principalId,
      })
      updateData.contentJson = contentJson
      updateData.content = projectContentJsonToMarkdown(
        contentJson,
        // Blank when the edit sent no markdown: the previous version's is not this document's.
        (input.content ?? '').trim(),
        existingPost.content
      )
    }
    if (!options.statusComment && input.statusId !== undefined) updateData.statusId = input.statusId
    if (input.ownerPrincipalId !== undefined) updateData.ownerPrincipalId = input.ownerPrincipalId
    if (input.eta !== undefined) {
      // ETAs are month-granular; truncate to the first of the UTC month here so
      // the invariant holds no matter which caller supplies the timestamp.
      updateData.eta = input.eta ? startOfUtcMonth(input.eta) : null
    }
    if (input.pinned !== undefined) {
      updateData.pinnedAt = input.pinned ? new Date() : null
    }

    // Prepared here, so discarded here if the write fails.
    const preparedAttachments =
      input.attachments !== undefined
        ? await preparePostAttachments(id, input.attachments, sender)
        : null

    const writeFields = async (tx: Transaction) => {
      let row = existingPost
      if (Object.keys(updateData).length > 0) {
        const [result] = await tx
          .update(posts)
          .set(updateData)
          .where(and(eq(posts.id, id), isNull(posts.deletedAt)))
          .returning()
        if (!result) {
          throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${id} not found`)
        }
        row = result
      }
      if (input.tagIds !== undefined) {
        await tx.delete(postTagAssignments).where(eq(postTagAssignments.postId, id))
        if (input.tagIds.length > 0) {
          await tx
            .insert(postTagAssignments)
            .values(input.tagIds.map((tagId) => ({ postId: id, tagId })))
        }
      }
      if (preparedAttachments) {
        const attachments = await attachFilesToPost(tx, preparedAttachments, id)
        row = { ...row, attachments: attachments.length > 0 ? attachments : null }
      }
      return row
    }
    try {
      if (options.statusComment && input.statusId) {
        // The comment writer owns the transaction and the single status notice.
        const { changeStatus } = await import('./post.status')
        const row = await changeStatus(id, input.statusId, actor, {
          notifySubscribers: options.notifySubscribers,
          comment: {
            ...options.statusComment,
            async writeFields(tx) {
              const edited = await writeFields(tx)
              // A failure dispatching the comment after commit must keep these copies.
              await afterCommit(() => promoted.committed())
              return edited.title
            },
          },
        })
        return { row, tookOver: false }
      }
      return await db.transaction(async (tx) => {
        const row = await writeFields(tx)
        const tookOver =
          statusChanged && newStatus
            ? await takeOverHeldStatusNotice(
                id,
                newStatus.id,
                options.notifySubscribers !== false,
                tx
              )
            : false
        return { row, tookOver }
      })
    } catch (err) {
      await preparedAttachments?.discard()
      throw err
    }
  })
  const updatedPost = updated.row

  // Regenerate embedding (and cascade to merge check) if title or content changed
  if (input.title !== undefined || input.content !== undefined || input.contentJson !== undefined) {
    await queuePostLanguageNaming(id)
    import('@/lib/server/domains/embeddings/embedding.service')
      .then(({ generatePostEmbedding }) =>
        generatePostEmbedding(id, updatedPost.title, updatedPost.content)
      )
      .catch((err) => log.error({ err, post_id: id }, 'embedding regen failed'))
  }

  if (!options.statusComment && statusChanged && newStatus) {
    const previousStatusName = previousStatus?.name ?? 'Open'
    const notify = options.notifySubscribers !== false
    const tookOver = updated.tookOver
    await dispatchPostStatusChanged(
      buildEventActor(actor),
      {
        id: updatedPost.id,
        title: updatedPost.title,
        boardId: board.id,
        boardSlug: board.slug,
      },
      previousStatusName,
      newStatus.name,
      tookOver && notify
        ? { followersToldSeparately: true }
        : { notifySubscribers: options.notifySubscribers }
    )

    createActivity({
      postId: id,
      principalId: actor.principalId,
      type: 'status.changed',
      metadata: {
        fromName: previousStatusName,
        fromColor: previousStatus?.color ?? null,
        toName: newStatus.name,
        // Stable identifier (names are editable) so analytics can match the
        // target status by slug even after a rename.
        toSlug: newStatus.slug,
        toColor: newStatus.color ?? null,
      },
    })
  }

  // Record activity for owner changes
  if (input.ownerPrincipalId !== undefined) {
    const oldOwner = existingPost.ownerPrincipalId
    const newOwner = input.ownerPrincipalId
    if (oldOwner !== newOwner) {
      const resolveName = (pid: PrincipalId) =>
        db.query.principal.findFirst({
          where: eq(principalTable.id, pid),
          columns: { displayName: true },
        })

      if (newOwner) {
        const [ownerRow, prevOwnerRow] = await Promise.all([
          resolveName(newOwner),
          oldOwner ? resolveName(oldOwner) : null,
        ])
        createActivity({
          postId: id,
          principalId: actor.principalId,
          type: 'owner.assigned',
          metadata: {
            ownerName: ownerRow?.displayName ?? null,
            ...(oldOwner ? { previousOwnerName: prevOwnerRow?.displayName ?? null } : {}),
          },
        })
        // Every assignment is an event (webhooks see self-assignment too); the
        // notification target skips a teammate who assigned the post to themselves.
        dispatchPostOwnerAssigned(buildEventActor(actor), {
          postId: updatedPost.id,
          postTitle: updatedPost.title,
          boardSlug: board.slug,
          postUrl: buildPostUrl(await getSectionOrigins(), board.slug, updatedPost.id),
          boardId: updatedPost.boardId,
          ownerPrincipalId: newOwner,
          previousOwnerPrincipalId: oldOwner ?? null,
        })
        // The owner follows the post they now own, the way a ticket's assignee
        // watches it. A subscription they already have (and its level) is kept.
        try {
          await subscribeToPost(newOwner, id, 'owner')
        } catch (err) {
          log.warn({ err, post_id: id }, 'owner subscription failed')
        }
      } else {
        const prevOwnerRow = oldOwner ? await resolveName(oldOwner) : null
        createActivity({
          postId: id,
          principalId: actor.principalId,
          type: 'owner.unassigned',
          metadata: { previousOwnerName: prevOwnerRow?.displayName ?? null },
        })
      }
    }
  }

  // Record activity for tag changes
  if (input.tagIds !== undefined) {
    const newTagIds = input.tagIds
    const added = newTagIds.filter((t) => !currentTagIds.includes(t))
    const removed = currentTagIds.filter((t) => !newTagIds.includes(t))

    if (added.length > 0 || removed.length > 0) {
      // Resolve all tag names in one query
      const allChangedIds = [...added, ...removed]
      const tagRows =
        allChangedIds.length > 0
          ? await db
              .select({ id: postTags.id, name: postTags.name })
              .from(postTags)
              .where(inArray(postTags.id, allChangedIds))
          : []
      const tagNameMap = new Map(tagRows.map((t) => [String(t.id), t.name]))

      if (added.length > 0) {
        createActivity({
          postId: id,
          principalId: actor.principalId,
          type: 'tags.added',
          metadata: { tagNames: added.map((t) => tagNameMap.get(t) ?? 'Unknown') },
        })
      }
      if (removed.length > 0) {
        createActivity({
          postId: id,
          principalId: actor.principalId,
          type: 'tags.removed',
          metadata: { tagNames: removed.map((t) => tagNameMap.get(t) ?? 'Unknown') },
        })
      }
    }
  }

  // Dispatch post.updated for non-status field changes
  const changedFields: string[] = []
  if (input.title !== undefined && input.title.trim() !== existingPost.title)
    changedFields.push('title')
  if (
    (input.content !== undefined && input.content.trim() !== existingPost.content) ||
    input.contentJson !== undefined
  )
    changedFields.push('content')
  if (input.tagIds !== undefined) changedFields.push('tags')
  if (
    input.ownerPrincipalId !== undefined &&
    input.ownerPrincipalId !== existingPost.ownerPrincipalId
  )
    changedFields.push('owner')
  // The set was sent, so it was rewritten; re-sending the same set says so too.
  if (input.attachments !== undefined) changedFields.push('attachments')

  if (changedFields.length > 0) {
    dispatchPostUpdated(
      buildEventActor(actor),
      {
        id: updatedPost.id,
        title: updatedPost.title,
        boardId: board.id,
        boardSlug: board.slug,
        ...publishedAttachments({ postId: updatedPost.id }, updatedPost),
      },
      changedFields
    )
  }

  // Reconcile @-mentions whenever the body was touched. We call this even when
  // the new mention set is empty so that mentions removed during an edit get
  // deleted from post_mentions. Skipped when neither content nor contentJson
  // was part of the update — a title-only edit must not clobber existing rows.
  if (input.contentJson !== undefined || input.content !== undefined) {
    const contentJson = updatedPost.contentJson
    // The edit is already saved: a failure reconciling its mentions is logged,
    // never turned into a failed request.
    try {
      await syncPostMentions({
        postId: updatedPost.id,
        postTitle: updatedPost.title,
        postUrl: buildPostUrl(await getSectionOrigins(), board.slug, updatedPost.id),
        boardId: updatedPost.boardId,
        mentionedIds: contentJson ? extractMentions(contentJson) : new Set(),
        excerptByPrincipalId: contentJson ? extractMentionExcerpts(contentJson) : new Map(),
        actor: buildEventActor(actor),
      })
    } catch (error) {
      log.error({ err: error, post_id: updatedPost.id }, 'post mention reconcile failed')
    }
  }

  return updatedPost
}

/**
 * Get a post by ID with details
 *
 * @param postId - Post ID to fetch
 * @returns Result containing the post with details or an error
 */
export async function getPostById(postId: PostId): Promise<Post> {
  // Single query with board relation (validates both exist)
  const post = await db.query.posts.findFirst({
    where: eq(posts.id, postId),
    with: { board: { columns: { id: true } } },
  })

  if (!post) {
    throw new NotFoundError('POST_NOT_FOUND', `Post with ID ${postId} not found`)
  }

  // Board relation validates post belongs to a valid board
  if (!post.board) {
    throw new NotFoundError('BOARD_NOT_FOUND', `Board with ID ${post.boardId} not found`)
  }

  return post
}
