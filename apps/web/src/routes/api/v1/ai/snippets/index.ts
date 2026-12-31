import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  badRequestResponse,
  createdResponse,
  handleDomainError,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { parseCursor, parseLimit, readJsonBody } from '@/lib/server/domains/api/request'
import {
  assertCredentialCanChangeAiItem,
  availabilityForNewItem,
  knowledgeSnippetView,
  pageOf,
} from '@/lib/server/domains/api/ai-knowledge'
import { aiKeyPermissions, assertAiKnowledgeRead, availabilityBodySchema } from '../-knowledge'

const createSnippetSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    content: z.string().trim().min(1).max(2000),
    /** Omitted: every assistant the key manages. */
    availability: availabilityBodySchema.optional(),
    enabled: z.boolean().optional(),
  })
  .strict()

export const Route = createFileRoute('/api/v1/ai/snippets/')({
  server: {
    handlers: {
      /**
       * GET /api/v1/ai/snippets
       * Every snippet, enabled or not, newest first, with its availability.
       */
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertAiKnowledgeRead(auth)
          const url = new URL(request.url)
          const cursor = parseCursor(url)
          const limit = parseLimit(url)
          const { listSnippets } = await import('@/lib/server/domains/assistant/snippet.service')
          const page = pageOf(await listSnippets(), cursor, limit, 'assistant_snippet')
          return successResponse(page.items.map(knowledgeSnippetView), {
            pagination: { cursor: page.cursor, hasMore: page.hasMore, total: page.total },
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * POST /api/v1/ai/snippets
       * Body: { "title", "content", "availability"?: { "agent", "copilot" }, "enabled"? }
       */
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const held = aiKeyPermissions(auth)
          const parsed = createSnippetSchema.safeParse(await readJsonBody(request))
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
            })
          }
          const availability = availabilityForNewItem(held, parsed.data.availability)
          assertCredentialCanChangeAiItem(held, null, availability)
          const { createSnippet } = await import('@/lib/server/domains/assistant/snippet.service')
          const snippet = await createSnippet({
            title: parsed.data.title,
            content: parsed.data.content,
            availability,
            enabled: parsed.data.enabled,
            createdById: auth.principalId,
          })
          return createdResponse(knowledgeSnippetView(snippet))
        } catch (error) {
          return handleDomainError(error)
        }
      },
    },
  },
})
