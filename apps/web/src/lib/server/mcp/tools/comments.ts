/**
 * Comment tools: create, edit, delete, and emoji reactions.
 *
 * None of these declare `teamOnly` — the service layer allows comment authors
 * OR team members, and the edit/delete paths view-gate first so an author who
 * can no longer view the board cannot touch the comment.
 */

import { z } from 'zod'
import type { McpServer } from '@modelcontextprotocol/server'
import { createComment, deleteComment } from '@/lib/server/domains/comments/comment.service'
import { userEditComment } from '@/lib/server/domains/comments/comment.permissions'
import { addReaction, removeReaction } from '@/lib/server/domains/comments/comment.reactions'
import { assertNotBlocked } from '@/lib/server/domains/principals/blocking'
import type { PostId, PostCommentId } from '@quackback/ids'
import type { McpAuthContext } from '../types'
import {
  registerTool,
  mcpMemberActor,
  mcpAttachmentSender,
  attachedFiles,
  jsonResult,
  WRITE,
  DESTRUCTIVE,
  CONTENT_FORMAT_BLOCK,
  CONTENT_FIELD_DESCRIBE,
} from './helpers'

// ============================================================================
// Schemas
// ============================================================================

const addCommentSchema = {
  postId: z.string().describe('Post TypeID to comment on'),
  content: z
    .string()
    .max(5000)
    .describe(`Comment content (max 5,000 characters). ${CONTENT_FIELD_DESCRIBE}`),
  parentId: z.string().optional().describe('Parent comment TypeID for threaded reply'),
  isPrivate: z
    .boolean()
    .optional()
    .describe('If true, comment is an internal note visible only to team members'),
  fileIds: z
    .array(z.string())
    .max(10)
    .optional()
    .describe('File ids from upload_file to attach to the comment (max 10)'),
}

const updateCommentSchema = {
  commentId: z.string().describe('Comment TypeID to edit'),
  content: z
    .string()
    .max(5000)
    .describe(`New comment content (max 5,000 characters). ${CONTENT_FIELD_DESCRIBE}`),
  fileIds: z
    .array(z.string())
    .max(10)
    .optional()
    .describe(
      'The whole set of files the comment carries (max 10). Omit to leave them unchanged; [] removes them all'
    ),
}

const deleteCommentSchema = {
  commentId: z.string().describe('Comment TypeID to delete'),
}

const reactToCommentSchema = {
  action: z.enum(['add', 'remove']).describe('Whether to add or remove the reaction'),
  commentId: z.string().describe('Comment TypeID to react to'),
  emoji: z.string().max(32).describe('One emoji to react with (e.g., "👍", "❤️", "🎉")'),
}

// ============================================================================
// Type aliases — manually defined to avoid deep Zod type recursion.
// WARNING: These must stay in sync with the Zod schemas above.
// If you add/remove/rename a field in a schema, update the matching type here.
// ============================================================================

type AddCommentArgs = {
  postId: string
  content: string
  parentId?: string
  isPrivate?: boolean
  fileIds?: string[]
}

type UpdateCommentArgs = {
  commentId: string
  content: string
  fileIds?: string[]
}

type DeleteCommentArgs = { commentId: string }

type ReactToCommentArgs = {
  action: 'add' | 'remove'
  commentId: string
  emoji: string
}

// ============================================================================
// Tool registration
// ============================================================================

export function registerCommentTools(server: McpServer, auth: McpAuthContext) {
  registerTool<AddCommentArgs>(server, auth, {
    name: 'add_comment',
    title: 'Add comment',
    permissions: 'none',
    description: `Post a comment on a feedback post. Supports threaded replies via parentId. Set isPrivate to create an internal note visible only to team members.
${CONTENT_FORMAT_BLOCK}

Examples:
- Top-level comment: add_comment({ postId: "post_01abc...", content: "Thanks for the feedback!" })
- Threaded reply: add_comment({ postId: "post_01abc...", content: "Good point.", parentId: "post_comment_01xyz..." })
- Internal note: add_comment({ postId: "post_01abc...", content: "Discussed in standup, prioritizing for Q3.", isPrivate: true })
- With files: add_comment({ postId: "post_01abc...", content: "Logs attached.", fileIds: ["file_01abc..."] })

Attach files already uploaded with upload_file by passing their ids in fileIds (max 10).`,
    schema: addCommentSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    handler: async (args) => {
      await assertNotBlocked(auth.principalId)
      // The actor carries the caller's REAL role so the policy gate inside
      // createComment reflects who is doing the write.
      const result = await createComment(
        {
          postId: args.postId as PostId,
          content: args.content,
          parentId: args.parentId as PostCommentId | undefined,
          isPrivate: args.isPrivate,
          attachments: args.fileIds?.map((fileId) => ({ fileId })),
        },
        {
          principalId: auth.principalId,
          userId: auth.userId,
          name: auth.name,
          email: auth.email,
          displayName: auth.name,
          role: auth.role,
        },
        await mcpMemberActor(auth),
        { attachmentSender: mcpAttachmentSender(auth) }
      )

      return jsonResult({
        id: result.comment.id,
        postId: result.comment.postId,
        content: result.comment.content,
        attachments: attachedFiles({ commentId: result.comment.id }, result.comment.attachments),
        parentId: result.comment.parentId,
        isPrivate: result.comment.isPrivate,
        isTeamMember: result.comment.isTeamMember,
        createdAt: result.comment.createdAt,
      })
    },
  })

  registerTool<UpdateCommentArgs>(server, auth, {
    name: 'update_comment',
    title: 'Edit comment',
    permissions: 'none',
    description: `Edit a comment's content. Team members can edit any comment; authors can edit their own.
${CONTENT_FORMAT_BLOCK}

Examples:
- Edit: update_comment({ commentId: "post_comment_01abc...", content: "Updated feedback response." })
- Replace its files: update_comment({ commentId: "post_comment_01abc...", content: "Updated feedback response.", fileIds: ["file_01abc..."] })

fileIds is the whole set of files the comment carries: omit it to leave them unchanged, pass [] to remove them all.`,
    schema: updateCommentSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    // No team role gate — the service layer allows comment authors OR team members
    handler: async (args) => {
      // View-gate first: an author who can no longer view the comment's
      // board (tightened to team / dropped from a segment) must not edit
      // it via MCP, matching the portal path (functions/comments.ts).
      const { assertCommentViewable } = await import('@/lib/server/domains/posts/post.access')
      await assertCommentViewable(args.commentId as PostCommentId, await mcpMemberActor(auth))
      const result = await userEditComment(
        args.commentId as PostCommentId,
        args.content,
        {
          principalId: auth.principalId,
          role: auth.role,
          permissions: auth.permissions && [...auth.permissions],
        },
        {
          // The whole set: an empty list clears the files.
          attachments: args.fileIds?.map((fileId) => ({ fileId })),
          attachmentSender: mcpAttachmentSender(auth),
        }
      )

      return jsonResult({
        id: result.id,
        postId: result.postId,
        content: result.content,
        attachments: attachedFiles({ commentId: result.id }, result.attachments),
      })
    },
  })

  registerTool<DeleteCommentArgs>(server, auth, {
    name: 'delete_comment',
    title: 'Delete comment',
    permissions: 'none',
    description: `Hard-delete a comment and all its replies (cascade). This cannot be undone.
Authors can delete their own comments; team members can delete any comment.

Examples:
- Delete: delete_comment({ commentId: "post_comment_01abc..." })`,
    schema: deleteCommentSchema,
    annotations: DESTRUCTIVE,
    scope: 'write:feedback',
    // No team role gate — the service layer allows comment authors OR team members
    handler: async (args) => {
      // View-gate before the irreversible cascade delete — same as the
      // portal path and react_to_comment.
      const { assertCommentViewable } = await import('@/lib/server/domains/posts/post.access')
      await assertCommentViewable(args.commentId as PostCommentId, await mcpMemberActor(auth))
      await deleteComment(args.commentId as PostCommentId, {
        principalId: auth.principalId,
        role: auth.role,
      })

      return jsonResult({ deleted: true, commentId: args.commentId })
    },
  })

  registerTool<ReactToCommentArgs>(server, auth, {
    name: 'react_to_comment',
    title: 'React to comment',
    permissions: 'none',
    description: `Add or remove an emoji reaction on a comment.

Examples:
- Add reaction: react_to_comment({ action: "add", commentId: "post_comment_01abc...", emoji: "👍" })
- Remove reaction: react_to_comment({ action: "remove", commentId: "post_comment_01abc...", emoji: "👍" })`,
    schema: reactToCommentSchema,
    annotations: WRITE,
    scope: 'write:feedback',
    handler: async (args) => {
      // The actor reflects who is reacting, for the canViewPost + isPrivate
      // gates inside add/removeReaction.
      await assertNotBlocked(auth.principalId)
      const reactionActor = await mcpMemberActor(auth)
      const result =
        args.action === 'add'
          ? await addReaction(
              args.commentId as PostCommentId,
              args.emoji,
              auth.principalId,
              reactionActor
            )
          : await removeReaction(
              args.commentId as PostCommentId,
              args.emoji,
              auth.principalId,
              reactionActor
            )

      return jsonResult({
        commentId: args.commentId,
        emoji: args.emoji,
        added: result.added,
        reactions: result.reactions,
      })
    },
  })
}
