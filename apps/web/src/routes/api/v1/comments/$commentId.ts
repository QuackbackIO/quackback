import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  successResponse,
  noContentResponse,
  badRequestResponse,
  handleDomainError,
} from '@/lib/server/domains/api/responses'
import { NotFoundError } from '@/lib/shared/errors'
import { parseTypeId } from '@/lib/server/domains/api/validation'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { PostCommentId } from '@quackback/ids'
import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import { readJsonBody } from '@/lib/server/domains/api/request'
import { ownerAttachmentsForApi } from '@/lib/server/domains/files/files.links'
import { writeAttachmentsSchema } from '../-write-validation'

// Input validation schema
const updateCommentSchema = z.object({
  content: z.string().min(1).max(5000),
  contentJson: z.unknown().nullable().optional(),
  attachments: writeAttachmentsSchema.optional(),
})

export const Route = createFileRoute('/api/v1/comments/$commentId')({
  server: {
    handlers: {
      /**
       * GET /api/v1/comments/:commentId
       * Get a single comment by ID
       */
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, { permission: PERMISSIONS.POST_VIEW_PRIVATE })

          const commentId = parseTypeId<PostCommentId>(
            params.commentId,
            'post_comment',
            'comment ID'
          )

          const { getCommentById } = await import('@/lib/server/domains/comments/comment.query')

          const comment = await getCommentById(commentId)
          if (comment.isPrivate && !auth.permissions.has(PERMISSIONS.COMMENT_VIEW_PRIVATE))
            throw new NotFoundError('COMMENT_NOT_FOUND', 'Comment not found')

          return successResponse({
            id: comment.id,
            postId: comment.postId,
            parentId: comment.parentId,
            content: contentJsonToMarkdown(comment.contentJson, comment.content),
            contentJson: comment.contentJson ?? null,
            authorName: comment.authorName,
            authorEmail: comment.authorEmail,
            principalId: comment.principalId,
            isTeamMember: comment.isTeamMember,
            isPrivate: comment.isPrivate,
            attachments: ownerAttachmentsForApi({ commentId: comment.id }, comment.attachments),
            createdAt: comment.createdAt.toISOString(),
            deletedAt: comment.deletedAt?.toISOString() ?? null,
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * PATCH /api/v1/comments/:commentId
       * Update a comment
       */
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.COMMENT_EDIT,
          })

          const commentId = parseTypeId<PostCommentId>(
            params.commentId,
            'post_comment',
            'comment ID'
          )

          const body = await readJsonBody(request)
          const parsed = updateCommentSchema.safeParse(body)

          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }

          const { userEditComment } =
            await import('@/lib/server/domains/comments/comment.permissions')
          const { db, principal, eq } = await import('@/lib/server/db')

          const result = await userEditComment(
            commentId,
            parsed.data.content,
            {
              principalId: auth.principalId,
              role: auth.role,
              permissions: [...auth.permissions],
            },
            {
              contentJson: (parsed.data.contentJson ?? undefined) as
                import('@/lib/shared/db-types').TiptapContent | undefined,
              attachments: parsed.data.attachments,
              // A team key may attach any staged file, as a teammate's reply may.
              attachmentSender: { principalId: auth.principalId, canAttachAnyFile: true },
            }
          )

          const commentMember = await db.query.principal.findFirst({
            where: eq(principal.id, result.principalId),
            with: { user: { columns: { name: true } } },
          })

          return successResponse({
            id: result.id,
            postId: result.postId,
            parentId: result.parentId,
            content: contentJsonToMarkdown(result.contentJson, result.content),
            contentJson: result.contentJson ?? null,
            authorName: commentMember?.user?.name ?? null,
            principalId: result.principalId,
            isTeamMember: result.isTeamMember,
            isPrivate: result.isPrivate,
            attachments: ownerAttachmentsForApi({ commentId: result.id }, result.attachments),
            createdAt: result.createdAt.toISOString(),
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * DELETE /api/v1/comments/:commentId
       * Delete a comment
       */
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request, {
            permission: PERMISSIONS.COMMENT_EDIT,
          })

          const commentId = parseTypeId<PostCommentId>(
            params.commentId,
            'post_comment',
            'comment ID'
          )

          const { softDeleteComment } =
            await import('@/lib/server/domains/comments/comment.permissions')

          await softDeleteComment(commentId, {
            principalId: auth.principalId,
            role: auth.role,
            permissions: [...auth.permissions],
          })

          return noContentResponse()
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
