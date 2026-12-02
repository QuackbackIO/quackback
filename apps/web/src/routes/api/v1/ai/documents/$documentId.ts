import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import type { AssistantDocumentId } from '@quackback/ids'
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
  knowledgeDocumentView,
} from '@/lib/server/domains/api/ai-knowledge'
import { NotFoundError } from '@/lib/shared/errors'
import {
  aiKeyPermissions,
  assertAiKnowledgeRead,
  assertTypeId,
  availabilityBodySchema,
  documentRefusalResponse,
} from '../-knowledge'

const updateDocumentSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    availability: availabilityBodySchema.optional(),
  })
  .strict()
  .refine((body) => body.title !== undefined || body.availability !== undefined, {
    message: 'Give a title, an availability, or both',
  })

async function findDocument(id: AssistantDocumentId) {
  const { listAssistantDocuments } = await import('@/lib/server/domains/assistant/document.service')
  const [document] = await listAssistantDocuments(new Date(), id)
  if (!document) throw new NotFoundError('NOT_FOUND', 'Document not found')
  return document
}

export const Route = createFileRoute('/api/v1/ai/documents/$documentId')({
  server: {
    handlers: {
      /**
       * GET /api/v1/ai/documents/:documentId
       */
      GET: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertAiKnowledgeRead(auth)
          assertTypeId(params.documentId, 'assistant_document')
          const document = await findDocument(params.documentId as AssistantDocumentId)
          return successResponse(knowledgeDocumentView(document))
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * PATCH /api/v1/ai/documents/:documentId
       * Rename a document and/or set which assistants may use it, in one
       * write. Body: { "title"?: string, "availability"?: { "agent": boolean, "copilot": boolean } }
       */
      PATCH: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const held = aiKeyPermissions(auth)
          const parsed = updateDocumentSchema.safeParse(await readJsonBody(request))
          if (!parsed.success) {
            return badRequestResponse('Invalid request body', {
              errors: parsed.error.flatten().fieldErrors,
              formErrors: parsed.error.flatten().formErrors,
            })
          }
          const next = parsed.data.availability ?? null
          assertCredentialCanChangeAiItem(held, null, next)
          assertTypeId(params.documentId, 'assistant_document')
          const id = params.documentId as AssistantDocumentId
          const { updateAssistantDocument } =
            await import('@/lib/server/domains/assistant/document-availability')
          await updateAssistantDocument(id, parsed.data, (current) =>
            assertCredentialCanChangeAiItem(held, current, next)
          )
          return successResponse(knowledgeDocumentView(await findDocument(id)))
        } catch (error) {
          return (await documentRefusalResponse(error)) ?? handleDomainError(error)
        }
      },

      /**
       * DELETE /api/v1/ai/documents/:documentId
       * The document leaves every assistant at once.
       */
      DELETE: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const held = aiKeyPermissions(auth)
          assertCredentialCanChangeAiItem(held, null, null)
          assertTypeId(params.documentId, 'assistant_document')
          const id = params.documentId as AssistantDocumentId
          const { getAssistantDocumentAvailability } =
            await import('@/lib/server/domains/assistant/document-availability')
          if (!(await getAssistantDocumentAvailability(id))) {
            throw new NotFoundError('NOT_FOUND', 'Document not found')
          }
          const { deleteAssistantDocument } =
            await import('@/lib/server/domains/assistant/document.service')
          await deleteAssistantDocument(id, (current) =>
            assertCredentialCanChangeAiItem(held, current, null)
          )
          return noContentResponse()
        } catch (error) {
          return (await documentRefusalResponse(error)) ?? handleDomainError(error)
        }
      },
    },
  },
})
