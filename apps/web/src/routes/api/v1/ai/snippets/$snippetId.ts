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
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'Give at least one of title, content, availability or enabled',
  })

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
          const { getSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
          const snippet = await getSnippet(params.snippetId as AssistantSnippetId)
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
              formErrors: parsed.error.flatten().formErrors,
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
          const { deleteSnippet, getSnippet } =
            await import('@/lib/server/domains/assistant/snippet.service')
          if (!(await getSnippet(id))) throw notFound()
          await deleteSnippet(id, (current) => assertCredentialCanChangeAiItem(held, current, null))
          return noContentResponse()
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
