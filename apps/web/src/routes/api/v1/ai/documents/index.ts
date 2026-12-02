import { createFileRoute } from '@tanstack/react-router'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import {
  createdResponse,
  handleDomainError,
  successResponse,
} from '@/lib/server/domains/api/responses'
import { parseCursor, parseLimit } from '@/lib/server/domains/api/request'
import {
  assertCredentialCanChangeAiItem,
  availabilityForNewItem,
  knowledgeDocumentView,
  pageOf,
} from '@/lib/server/domains/api/ai-knowledge'
import {
  aiKeyPermissions,
  assertAiKnowledgeRead,
  documentRefusalResponse,
  readDocumentUpload,
} from '../-knowledge'

export const Route = createFileRoute('/api/v1/ai/documents/')({
  server: {
    handlers: {
      /**
       * GET /api/v1/ai/documents
       * The knowledge documents Quackback AI answers from, newest first, each
       * with its status, failure reason and availability.
       */
      GET: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          assertAiKnowledgeRead(auth)
          const url = new URL(request.url)
          const cursor = parseCursor(url)
          const limit = parseLimit(url)
          const { listAssistantDocuments } =
            await import('@/lib/server/domains/assistant/document.service')
          const page = pageOf(await listAssistantDocuments(), cursor, limit)
          return successResponse(page.items.map(knowledgeDocumentView), {
            pagination: { cursor: page.cursor, hasMore: page.hasMore, total: page.total },
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * POST /api/v1/ai/documents
       * Upload a PDF or Word document (multipart/form-data: `file`, optional
       * `title`, `agent`, `copilot`). It is read in the background: the
       * response is the new document, `processing`.
       */
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const held = aiKeyPermissions(auth)
          // Some AI permission before any byte is read; the availability
          // asked for is checked once the form is read.
          assertCredentialCanChangeAiItem(held, null, null)
          const upload = await readDocumentUpload(request)
          if (upload instanceof Response) return upload
          const availability = availabilityForNewItem(held, upload.availability)
          assertCredentialCanChangeAiItem(held, null, availability)

          const { createAssistantDocumentFromBytes, listAssistantDocuments } =
            await import('@/lib/server/domains/assistant/document.service')
          const staged = await createAssistantDocumentFromBytes({
            title: upload.title,
            fileName: upload.fileName,
            mimeType: upload.mimeType,
            bytes: upload.bytes,
            createdById: auth.principalId,
            availability,
          })
          const document = (await listAssistantDocuments()).find((d) => d.id === staged.id)
          if (!document) throw new Error('uploaded document not listed')
          return createdResponse(knowledgeDocumentView(document))
        } catch (error) {
          return (await documentRefusalResponse(error)) ?? handleDomainError(error)
        }
      },
    },
  },
})
