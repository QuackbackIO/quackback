/**
 * Post tools: triage, votes (own + proxy), create, lifecycle (delete/restore),
 * merge/unmerge, and the activity log.
 */

import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { isTeamMember } from '@/lib/shared/roles'
import { ValidationError } from '@/lib/shared/errors'
import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import {
  assertPostUpdateValid,
  createPost,
  updatePost,
} from '@/lib/server/domains/posts/post.service'
import { changeStatus } from '@/lib/server/domains/posts/post.status'
import { changeStatuses } from '@/lib/server/domains/posts/post.status-bulk'
import { STATUS_CHANGE_MAX_POSTS } from '@/lib/shared/status-change-limit'
import { assertNotBlocked } from '@/lib/server/domains/principals/blocking'
import { segmentIdsForPrincipal } from '@/lib/server/domains/segments/segment-membership.service'
import {
  blockedVoteToggle,
  voteOnPost,
  addVoteOnBehalf,
  removeVote,
} from '@/lib/server/domains/posts/post.voting'
import { mergePost, unmergePost } from '@/lib/server/domains/posts/post.merge'
import { softDeletePost, restorePost } from '@/lib/server/domains/posts/post.user-actions'
import { getActivityForPost, createActivity } from '@/lib/server/domains/activity/activity.service'
import type { PostId, BoardId, PostTagId, PostStatusId, PrincipalId } from '@quackback/ids'
import type { McpAuthContext } from '../types'
import { withItemFacts } from '../untrusted'
import {
  registerTool,
  mcpMemberActor,
  mcpAgentActor,
  principalTypeOf,
  mcpAttachmentSender,
  attachedFiles,
  jsonResult,
  READ_ONLY,
  WRITE,
  DESTRUCTIVE,
  CONTENT_FORMAT_BLOCK,
  CONTENT_FIELD_DESCRIBE,
} from './helpers'

// ============================================================================
// Schemas
// ============================================================================

const triagePostSchema = {
  postId: z.string().describe('Post TypeID to update'),
  statusId: z.string().optional().describe('New status TypeID'),
  tagIds: z.array(z.string()).optional().describe('Replace all tags with these TypeIDs'),
  ownerPrincipalId: z
    .string()
    .nullable()
    .optional()
    .describe(
      'Assign to member TypeID, the token "me" for the authenticated teammate, or null to unassign'
    ),
  comment: z
    .string()
    .trim()
    .min(1)
    .max(5000)
    .optional()
    .describe(
      'With statusId: a comment (markdown) posted as you with the change. Followers get one email and notification with the new status and this comment. An @name in it is text, not a mention, so it notifies nobody. The comment needs no permission of its own: the change needs post.set_status, as the Change status dialog in the app does'
    ),
  notifySubscribers: z
    .boolean()
    .optional()
    .describe(
      'With statusId: false changes the status (and posts the comment) without emailing or notifying followers. Webhooks and integrations still receive the change. Default true'
    ),
}

const setPostsStatusSchema = {
  postIds: z
    .array(z.string())
    .min(1)
    .max(STATUS_CHANGE_MAX_POSTS)
    .describe(`Post TypeIDs to change (1 to ${STATUS_CHANGE_MAX_POSTS})`),
  statusId: z.string().describe('New status TypeID'),
  comment: triagePostSchema.comment.describe(
    'A comment (markdown) posted as you on each post with the change. Each follower gets one email and notification per post they follow, with the new status and this comment. An @name in it is text, not a mention, so it notifies nobody. The comment needs no permission of its own: the change needs post.set_status, as the Change status dialog in the app does'
  ),
  notifySubscribers: triagePostSchema.notifySubscribers.describe(
    'False changes the statuses (and posts the comments) without emailing or notifying followers. Webhooks and integrations still receive each change. Default true'
  ),
}

/** Map the "me" token to the authenticated teammate; leave TypeIDs and null unchanged. */
export function resolveOwnerPrincipalId(
  value: string | null | undefined,
  selfPrincipalId: PrincipalId
): PrincipalId | null | undefined {
  if (value === 'me') return selfPrincipalId
  return value as PrincipalId | null | undefined
}

/** Every granular permission a triage call implies, as the REST post PATCH requires. */
function permissionsForTriage(args: TriagePostArgs): PermissionKey[] {
  const required: PermissionKey[] = []
  if (args.statusId !== undefined) required.push(PERMISSIONS.POST_SET_STATUS)
  if (args.tagIds !== undefined) required.push(PERMISSIONS.POST_SET_TAGS)
  if (args.ownerPrincipalId !== undefined) required.push(PERMISSIONS.POST_SET_OWNER)
  return required
}

const createPostSchema = {
  boardId: z.string().describe('Board TypeID (use quackback://boards resource to find IDs)'),
  title: z.string().max(200).describe('Post title (max 200 characters)'),
  content: z
    .string()
    .max(10000)
    .optional()
    .describe(`Post content (max 10,000 characters). ${CONTENT_FIELD_DESCRIBE}`),
  statusId: z.string().optional().describe('Initial status TypeID (defaults to board default)'),
  tagIds: z.array(z.string()).optional().describe('PostTag TypeIDs to apply'),
  fileIds: z
    .array(z.string())
    .max(10)
    .optional()
    .describe('File ids from upload_file to attach to the post (max 10)'),
}

const votePostSchema = {
  postId: z.string().describe('Post TypeID to vote on'),
}

const proxyVoteSchema = {
  action: z
    .enum(['add', 'remove'])
    .default('add')
    .describe('Whether to add or remove the proxy vote'),
  postId: z.string().describe('Post TypeID to vote on'),
  voterPrincipalId: z.string().describe('Principal TypeID of the user to vote on behalf of'),
  sourceType: z.string().optional().describe('Attribution source type (e.g. "zendesk", "slack")'),
  sourceExternalUrl: z.string().optional().describe('URL linking to the originating record'),
}

const mergePostSchema = {
  duplicatePostId: z.string().describe('Post TypeID of the duplicate to merge away'),
  canonicalPostId: z.string().describe('Post TypeID of the canonical post to merge into'),
}

const unmergePostSchema = {
  postId: z.string().describe('Post TypeID of the merged post to restore'),
}

const deletePostSchema = {
  postId: z.string().describe('Post TypeID to delete'),
}

const restorePostSchema = {
  postId: z.string().describe('Post TypeID to restore'),
}

const getPostActivitySchema = {
  postId: z.string().describe('Post TypeID to get activity for'),
}

const listPostSubscribersSchema = {
  postId: z.string().describe('Post TypeID'),
}

const subscribePostSchema = {
  postId: z.string().describe('Post TypeID'),
  principalId: z
    .string()
    .optional()
    .describe('Who to subscribe or unsubscribe. Omit to follow or unfollow the post yourself.'),
  action: z
    .enum(['add', 'remove'])
    .optional()
    .default('add')
    .describe('add (default) subscribes, remove unsubscribes'),
  level: z
    .enum(['all', 'status_only'])
    .optional()
    .describe('What a new subscription is notified about: all (default) or status_only'),
}

// ============================================================================
// Type aliases — manually defined to avoid deep Zod type recursion.
// WARNING: These must stay in sync with the Zod schemas above.
// If you add/remove/rename a field in a schema, update the matching type here.
// ============================================================================

type TriagePostArgs = {
  postId: string
  statusId?: string
  tagIds?: string[]
  ownerPrincipalId?: string | null
  comment?: string
  notifySubscribers?: boolean
}

type SetPostsStatusArgs = {
  postIds: string[]
  statusId: string
  comment?: string
  notifySubscribers?: boolean
}

type CreatePostArgs = {
  boardId: string
  title: string
  content?: string
  statusId?: string
  tagIds?: string[]
  fileIds?: string[]
}

type VotePostArgs = { postId: string }

type ProxyVoteArgs = {
  action: 'add' | 'remove'
  postId: string
  voterPrincipalId: string
  sourceType?: string
  sourceExternalUrl?: string
}

type MergePostArgs = {
  duplicatePostId: string
  canonicalPostId: string
}

type UnmergePostArgs = { postId: string }

type DeletePostArgs = { postId: string }

type RestorePostArgs = { postId: string }

type GetPostActivityArgs = { postId: string }
type ListPostSubscribersArgs = { postId: string }
type SubscribePostArgs = {
  postId: string
  principalId?: string
  action: 'add' | 'remove'
  level?: 'all' | 'status_only'
}

/** Someone else's subscription, as opposed to the caller's own follow. */
function forSomeoneElse(args: SubscribePostArgs, auth: McpAuthContext): boolean {
  return !!args.principalId && args.principalId !== auth.principalId
}

// ============================================================================
// Tool registration
// ============================================================================

export function registerPostTools(server: McpServer, auth: McpAuthContext) {
  registerTool<TriagePostArgs>(server, auth, {
    name: 'triage_post',
    title: 'Triage post',
    permissions: (args) => permissionsForTriage(args),
    description: `Update a post: set status, tags, and/or owner. All fields optional — only provided fields are updated.

Examples:
- Change status: triage_post({ postId: "post_01abc...", statusId: "post_status_01xyz..." })
- Assign owner: triage_post({ postId: "post_01abc...", ownerPrincipalId: "principal_01xyz..." })
- Assign to the authenticated teammate: triage_post({ postId: "post_01abc...", ownerPrincipalId: "me" })
- Replace tags: triage_post({ postId: "post_01abc...", tagIds: ["tag_01a...", "tag_01b..."] })
- Change status with a note to followers: triage_post({ postId: "post_01abc...", statusId: "post_status_01xyz...", comment: "Shipping next week." })
- Change status quietly: triage_post({ postId: "post_01abc...", statusId: "post_status_01xyz...", notifySubscribers: false })`,
    schema: triagePostSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      if (args.comment !== undefined && args.statusId === undefined) {
        throw new ValidationError(
          'VALIDATION_ERROR',
          'A comment is posted with a status change: send statusId'
        )
      }
      const actor = {
        principalId: auth.principalId,
        userId: auth.userId,
        email: auth.email,
        displayName: auth.name,
      }
      const update = {
        statusId: args.statusId as PostStatusId | undefined,
        tagIds: args.tagIds as PostTagId[] | undefined,
        ownerPrincipalId: resolveOwnerPrincipalId(args.ownerPrincipalId, auth.principalId),
      }
      // A status change with a comment posts the comment as the caller and
      // moves the status with it (one email to followers, carrying both).
      // Every field is checked first, so a refused call writes and sends nothing.
      if (args.statusId && args.comment) await assertPostUpdateValid(args.postId as PostId, update)
      const statusChange =
        args.statusId && args.comment
          ? await changeStatus(args.postId as PostId, args.statusId as PostStatusId, actor, {
              notifySubscribers: args.notifySubscribers,
              comment: {
                content: args.comment,
                author: {
                  principalId: auth.principalId,
                  userId: auth.userId,
                  name: auth.name,
                  email: auth.email,
                  displayName: auth.name,
                  role: auth.role,
                },
                actor: await mcpMemberActor(auth),
              },
            })
          : null
      const result =
        statusChange && args.tagIds === undefined && args.ownerPrincipalId === undefined
          ? statusChange
          : await updatePost(
              args.postId as PostId,
              { ...update, statusId: statusChange ? undefined : update.statusId },
              actor,
              { notifySubscribers: args.notifySubscribers }
            )

      return jsonResult({
        id: result.id,
        title: result.title,
        statusId: result.statusId,
        ownerPrincipalId: result.ownerPrincipalId,
        updatedAt: result.updatedAt,
      })
    },
  })

  registerTool<SetPostsStatusArgs>(server, auth, {
    name: 'set_posts_status',
    title: 'Set status of many posts',
    permissions: [PERMISSIONS.POST_SET_STATUS],
    description: `Change the status of up to ${STATUS_CHANGE_MAX_POSTS} posts at once. Each post changes as triage_post would change it; a post that cannot be changed is listed in "failed" with a reason and the others still change.

Examples:
- Close three posts: set_posts_status({ postIds: ["post_01a...", "post_01b...", "post_01c..."], statusId: "post_status_01xyz..." })
- With a note to followers: set_posts_status({ postIds: [...], statusId: "post_status_01xyz...", comment: "Shipped in 2.4." })
- Quietly: set_posts_status({ postIds: [...], statusId: "post_status_01xyz...", notifySubscribers: false })`,
    schema: setPostsStatusSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      const policyActor = await mcpMemberActor(auth)
      const result = await changeStatuses(
        args.postIds as PostId[],
        args.statusId as PostStatusId,
        {
          principalId: auth.principalId,
          userId: auth.userId,
          email: auth.email,
          displayName: auth.name,
        },
        {
          policyActor,
          notifySubscribers: args.notifySubscribers,
          comment: args.comment
            ? {
                content: args.comment,
                author: {
                  principalId: auth.principalId,
                  userId: auth.userId,
                  name: auth.name,
                  email: auth.email,
                  displayName: auth.name,
                  role: auth.role,
                },
                actor: policyActor,
              }
            : undefined,
        }
      )
      return jsonResult({
        succeeded: result.succeeded,
        failed: result.failed.map((f) => ({ postId: f.id, code: f.code, reason: f.reason })),
      })
    },
  })

  registerTool<VotePostArgs>(server, auth, {
    name: 'vote_post',
    title: 'Vote on post',
    permissions: 'none',
    description: `Toggle vote on a feedback post. If not yet voted, adds a vote. If already voted, removes the vote.

Examples:
- Vote on a post: vote_post({ postId: "post_01abc..." })
- Unvote (call again): vote_post({ postId: "post_01abc..." })`,
    schema: votePostSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    handler: async (args) => {
      // A blocked person may only take back a vote they gave (blocking.ts).
      const blockedAnswer = await blockedVoteToggle(args.postId as PostId, auth.principalId)
      if (blockedAnswer) return jsonResult({ postId: args.postId, ...blockedAnswer })
      // Chokepoint: resolves the post + board, then runs canVotePost
      // (which composes canViewPost). Team API keys always pass the
      // tier check; this primarily enforces post.deletedAt /
      // board.deletedAt + per-board vote tier — protections that
      // voteOnPost alone skipped.
      const { assertPostVotable } = await import('@/lib/server/domains/posts/post.access')
      const votingActor = {
        principalId: auth.principalId,
        role: auth.role,
        principalType: 'user' as const,
        segmentIds: await segmentIdsForPrincipal(auth.principalId),
      }
      await assertPostVotable(args.postId as PostId, votingActor)
      const result = await voteOnPost(args.postId as PostId, auth.principalId)

      return jsonResult({
        postId: args.postId,
        voted: result.voted,
        voteCount: result.voteCount,
      })
    },
  })

  registerTool<ProxyVoteArgs>(server, auth, {
    name: 'proxy_vote',
    title: 'Vote on behalf of a user',
    permissions: [PERMISSIONS.POST_VOTE_ON_BEHALF],
    description: `Add or remove a vote on behalf of another user. Requires team role.

Examples:
- Add proxy vote: proxy_vote({ postId: "post_01abc...", voterPrincipalId: "principal_01xyz..." })
- Add with attribution: proxy_vote({ postId: "post_01abc...", voterPrincipalId: "principal_01xyz...", sourceType: "zendesk", sourceExternalUrl: "https://..." })
- Remove vote: proxy_vote({ action: "remove", postId: "post_01abc...", voterPrincipalId: "principal_01xyz..." })`,
    schema: proxyVoteSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      // Team-authority tool: records a vote on behalf of `voterPrincipalId`
      // (e.g. from a support ticket). It routes to addVoteOnBehalf and
      // deliberately does NOT run assertPostVotable — the per-board vote
      // tier gates a user voting for THEMSELVES, not a teammate attributing
      // signal gathered off-portal. Enforcing the target's tier would defeat
      // the feature (e.g. logging customer demand on a vote='team' roadmap).
      // Pinned by handler.test.ts "intentional team-attributed bypass".
      if (args.action === 'remove') {
        const result = await removeVote(args.postId as PostId, args.voterPrincipalId as PrincipalId)
        if (result.removed) {
          createActivity({
            postId: args.postId as PostId,
            principalId: auth.principalId,
            type: 'vote.removed',
            metadata: { voterPrincipalId: args.voterPrincipalId },
          })
        }
        return jsonResult({
          postId: args.postId,
          voterPrincipalId: args.voterPrincipalId,
          removed: result.removed,
          voteCount: result.voteCount,
        })
      }

      const source = args.sourceType
        ? { type: args.sourceType, externalUrl: args.sourceExternalUrl ?? '' }
        : { type: 'proxy', externalUrl: '' }

      const result = await addVoteOnBehalf(
        args.postId as PostId,
        args.voterPrincipalId as PrincipalId,
        source,
        auth.principalId
      )
      if (result.voted) {
        createActivity({
          postId: args.postId as PostId,
          principalId: auth.principalId,
          type: 'vote.proxy',
          metadata: { voterPrincipalId: args.voterPrincipalId },
        })
      }
      return jsonResult({
        postId: args.postId,
        voterPrincipalId: args.voterPrincipalId,
        voted: result.voted,
        voteCount: result.voteCount,
      })
    },
  })

  registerTool<CreatePostArgs>(server, auth, {
    name: 'create_post',
    title: 'Create feedback post',
    // A teammate needs post.create, as the dashboard requires; a portal user
    // is gated by the board's submit policy inside createPost.
    permissions: (_args, caller) => (isTeamMember(caller.role) ? [PERMISSIONS.POST_CREATE] : []),
    description: `Submit new feedback on a board. Requires board and title; content/status/tags optional. Status and tags apply only for team members.

Examples:
- Minimal: create_post({ boardId: "board_01abc...", title: "Add dark mode" })
- Full: create_post({ boardId: "board_01abc...", title: "Add dark mode", content: "Would love a dark theme option.", statusId: "post_status_01xyz...", tagIds: ["tag_01a..."] })
- With files: create_post({ boardId: "board_01abc...", title: "Crash on start", fileIds: ["file_01abc..."] })

Attach files already uploaded with upload_file by passing their ids in fileIds (max 10).${CONTENT_FORMAT_BLOCK}`,
    schema: createPostSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    handler: async (args) => {
      // The actor carries the caller's REAL role so the policy gate inside
      // createPost (submit tier + moderation axis) reflects who is writing.
      const actor = await mcpMemberActor(auth)
      await assertNotBlocked(auth.principalId)
      // Status and tags are triage, which the portal never offers its users: a
      // portal user's post takes the board default status and no tags.
      const team = isTeamMember(auth.role)

      const result = await createPost(
        {
          boardId: args.boardId as BoardId,
          title: args.title,
          content: args.content ?? '',
          statusId: team ? (args.statusId as PostStatusId | undefined) : undefined,
          tagIds: team ? (args.tagIds as PostTagId[] | undefined) : undefined,
          attachments: args.fileIds?.map((fileId) => ({ fileId })),
        },
        {
          principalId: auth.principalId,
          userId: auth.userId,
          name: auth.name,
          email: auth.email,
          displayName: auth.name,
          actor,
        },
        { attachmentSender: mcpAttachmentSender(auth) }
      )

      return jsonResult({
        id: result.id,
        title: result.title,
        boardId: result.boardId,
        statusId: result.statusId,
        attachments: attachedFiles({ postId: result.id }, result.attachments),
        createdAt: result.createdAt,
      })
    },
  })

  registerTool<MergePostArgs>(server, auth, {
    name: 'merge_post',
    title: 'Merge duplicate post',
    permissions: [PERMISSIONS.POST_MERGE],
    description: `Merge a duplicate post into a canonical post. Aggregates votes. Reversible via unmerge_post.

Examples:
- Merge: merge_post({ duplicatePostId: "post_01dup...", canonicalPostId: "post_01canon..." })`,
    schema: mergePostSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      const result = await mergePost(
        args.duplicatePostId as PostId,
        args.canonicalPostId as PostId,
        auth.principalId
      )

      return jsonResult({
        canonicalPost: result.canonicalPost,
        duplicatePost: result.duplicatePost,
      })
    },
  })

  registerTool<UnmergePostArgs>(server, auth, {
    name: 'unmerge_post',
    title: 'Unmerge post',
    permissions: [PERMISSIONS.POST_MERGE],
    description: `Restore a merged post to independent state. Recalculates vote counts.

Examples:
- Unmerge: unmerge_post({ postId: "post_01merged..." })`,
    schema: unmergePostSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      const result = await unmergePost(args.postId as PostId, auth.principalId)

      return jsonResult({
        post: result.post,
        canonicalPost: result.canonicalPost,
      })
    },
  })

  registerTool<DeletePostArgs>(server, auth, {
    name: 'delete_post',
    title: 'Delete post',
    permissions: [PERMISSIONS.POST_DELETE],
    description: `Soft-delete a feedback post. The post is hidden from public views but can be restored within 30 days.

Examples:
- Delete: delete_post({ postId: "post_01abc..." })`,
    schema: deletePostSchema,
    annotations: DESTRUCTIVE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      await softDeletePost(args.postId as PostId, {
        principalId: auth.principalId,
        role: auth.role,
      })

      return jsonResult({ deleted: true, postId: args.postId })
    },
  })

  registerTool<RestorePostArgs>(server, auth, {
    name: 'restore_post',
    title: 'Restore deleted post',
    permissions: [PERMISSIONS.POST_DELETE],
    description: `Restore a soft-deleted post. Posts can only be restored within 30 days of deletion.

Examples:
- Restore: restore_post({ postId: "post_01abc..." })`,
    schema: restorePostSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      const result = await restorePost(args.postId as PostId, auth.principalId)

      return jsonResult({ restored: true, postId: args.postId, title: result.title })
    },
  })

  registerTool<GetPostActivityArgs>(server, auth, {
    name: 'get_post_activity',
    title: 'Get post activity',
    permissions: [PERMISSIONS.POST_VIEW_PRIVATE],
    description: `Get the activity log for a post. Shows status changes, merges, tag changes, owner assignments, proxy votes, and other events.

Examples:
- Get activity: get_post_activity({ postId: "post_01abc..." })`,
    schema: getPostActivitySchema,
    annotations: READ_ONLY,
    scope: 'read:feedback',
    teamOnly: true,
    handler: async (args) => {
      const activities = await getActivityForPost(args.postId as PostId)

      // Whether each actor is on the team today (from the same read) decides
      // if their name is marked untrusted; it rides beside the result and is
      // never sent.
      return withItemFacts(
        jsonResult({
          postId: args.postId,
          activities: activities.map((a) => ({
            id: a.id,
            type: a.type,
            actorName: a.actorName,
            metadata: a.metadata,
            createdAt: a.createdAt,
          })),
        }),
        Object.fromEntries(
          activities.map((a, i) => [`activities[${i}]`, { authorOnTeam: a.actorOnTeam }])
        )
      )
    },
  })
  registerTool<ListPostSubscribersArgs>(server, auth, {
    name: 'list_post_subscribers',
    title: 'List post subscribers',
    permissions: [PERMISSIONS.POST_VIEW_PRIVATE],
    description: `List who follows a post's thread (the post and the posts merged into it): why each follows it (author, vote, comment, manual, owner, added by a teammate), at what level (all or status_only), and whether they can still see the post (someone who can't stays subscribed but is not notified).

Example: list_post_subscribers({ postId: "post_01abc..." })`,
    schema: listPostSubscribersSchema,
    annotations: READ_ONLY,
    scope: 'read:feedback',
    teamOnly: true,
    handler: async (args) => {
      const { listPostSubscribers } = await import('@/lib/server/domains/posts/post.subscribers')
      const subscribers = await listPostSubscribers(args.postId as PostId, mcpAgentActor(auth))
      return jsonResult({
        postId: args.postId,
        subscribers: subscribers.map((s) => ({
          principalId: s.principalId,
          displayName: s.displayName,
          email: s.email,
          isTeamMember: s.isTeamMember,
          reason: s.reason,
          level: s.level,
          canView: s.canView,
        })),
      })
    },
  })

  registerTool<SubscribePostArgs>(server, auth, {
    name: 'subscribe_post',
    title: 'Subscribe to a post',
    // Your own follow needs only a post you can see; anyone else's rides
    // post.vote_on_behalf, the permission that already acts for a customer.
    permissions: (args, ctx) =>
      forSomeoneElse(args, ctx) ? [PERMISSIONS.POST_VOTE_ON_BEHALF] : [],
    description: `Subscribe someone to a post, or unsubscribe them, so they get (or stop getting) its comments and status changes. Omit principalId to follow or unfollow the post yourself (a signed-in person only; an API key has no subscription of its own). Someone you subscribe must have an account and be able to see the post (INVALID_SUBSCRIBER, SUBSCRIBER_CANNOT_SEE_POST); they are notified. Subscribing someone who already follows the thread changes nothing.

Examples:
- Follow a post yourself: subscribe_post({ postId: "post_01abc..." })
- Subscribe a customer to status changes: subscribe_post({ postId: "post_01abc...", principalId: "principal_01xyz...", level: "status_only" })
- Unsubscribe someone: subscribe_post({ postId: "post_01abc...", principalId: "principal_01xyz...", action: "remove" })`,
    schema: subscribePostSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    teamOnly: true,
    handler: async (args) => {
      const postId = args.postId as PostId
      const subscribers = await import('@/lib/server/domains/posts/post.subscribers')
      if (forSomeoneElse(args, auth)) {
        const principalId = args.principalId as PrincipalId
        const actor = mcpAgentActor(auth)
        if (args.action === 'remove') {
          const { removed } = await subscribers.removePostSubscriber(postId, principalId, actor)
          return jsonResult({ postId, principalId, subscribed: false, changed: removed })
        }
        const { added } = await subscribers.addPostSubscriber(postId, principalId, actor, {
          level: args.level,
        })
        return jsonResult({ postId, principalId, subscribed: true, changed: added })
      }
      if (principalTypeOf(auth) !== 'user') {
        throw new ValidationError(
          'PERSON_REQUIRED',
          'An API key cannot follow a post: following is per person. Sign in as a teammate, or pass principalId to subscribe someone else.'
        )
      }
      const actor = await mcpMemberActor(auth)
      if (args.action === 'remove') {
        const { removed } = await subscribers.unfollowPost(postId, actor)
        return jsonResult({
          postId,
          principalId: auth.principalId,
          subscribed: false,
          changed: removed,
        })
      }
      const { added } = await subscribers.followPost(postId, actor, { level: args.level })
      return jsonResult({ postId, principalId: auth.principalId, subscribed: true, changed: added })
    },
  })
}
