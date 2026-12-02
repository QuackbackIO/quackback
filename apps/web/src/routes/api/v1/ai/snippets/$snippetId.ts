import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import type { AssistantSnippetId } from '@quackback/ids'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  badRequestResponse,
  handleDomainError,
  noContentResponse,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { readJsonBody } from '@/lib/server/domains/api/request'
import {
  assertCredentialCanChangeAiItem,
  knowledgeSnippetView,
} from '@/lib/server/domains/api/ai-knowledge'
import { NotFoundError } from '@/lib/shared/errors'
import {
  aiKeyPermissions,
  assertAiKnowledgeRead,
  assertTypeId,
  availabilityBodySchema,
} from '../-knowledge'

const updateSnippetSchema = z
  .object({
    title: z.string().trim().min(1).max(120).optional(),
    content: z.string().trim().min(1).max(2000).optional(),
    availability: availabilityBodySchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()

const notFound = () => new NotFoundError('NOT_FOUND', 'Snippet not found')

export const Route = createFileRoute('/api/v1/ai/snippets/$snippetId')({
  server: {
    handlers: {
      /**
       * GET /api/v1/ai/snippets/:snippetId
       */
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertAiKnowledgeRead(auth)
          assertTypeId(params.snippetId, 'assistant_snippet')
          const { listSnippets } = await import('@/lib/server/domains/assistant/snippet.service')
          const snippet = (await listSnippets()).find((s) => s.id === params.snippetId)
          if (!snippet) throw notFound()
          return successResponse(knowledgeSnippetView(snippet))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * PATCH /api/v1/ai/snippets/:snippetId
       * Body: any of { "title", "content", "availability": { "agent", "copilot" }, "enabled" }
       */
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const held = aiKeyPermissions(auth)
          const parsed = updateSnippetSchema.safeParse(await readJsonBody(request))
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }
          const next = parsed.data.availability ?? null
          assertCredentialCanChangeAiItem(held, null, next)
          assertTypeId(params.snippetId, 'assistant_snippet')
          const { updateSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
          const snippet = await updateSnippet(
            params.snippetId as AssistantSnippetId,
            parsed.data,
            (current) => assertCredentialCanChangeAiItem(held, current, next)
          )
          if (!snippet) throw notFound()
          return successResponse(knowledgeSnippetView(snippet))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * DELETE /api/v1/ai/snippets/:snippetId
       */
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const held = aiKeyPermissions(auth)
          assertCredentialCanChangeAiItem(held, null, null)
          assertTypeId(params.snippetId, 'assistant_snippet')
          const id = params.snippetId as AssistantSnippetId
          const { deleteSnippet, listSnippets } =
            await import('@/lib/server/domains/assistant/snippet.service')
          if (!(await listSnippets()).some((s) => s.id === id)) throw notFound()
          await deleteSnippet(id, (current) => assertCredentialCanChangeAiItem(held, current, null))
          return noContentResponse()
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
