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
import { NotFoundError } from '@/lib/shared/errors'
import {
  aiKeyPermissions,
  assertAiKnowledgeRead,
  documentRefusalResponse,
  readUploadFile,
  readUploadParams,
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
            await import('@/lib/server/domains/assistant/document-list')
          const page = pageOf(await listAssistantDocuments(), cursor, limit, 'assistant_document')
          return successResponse(page.items.map(knowledgeDocumentView), {
            pagination: { cursor: page.cursor, hasMore: page.hasMore, total: page.total },
          })
        } catch (error) {
          return handleDomainError(error)
        }
      },

      /**
       * POST /api/v1/ai/documents?fileName=...&title=...&agent=...&copilot=...
       * Upload a PDF or Word document: the request body is the file and its
       * `Content-Type` the file's type. It is read in the background: the
       * response is the new document, `processing`.
       */
      POST: async ({ request }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const held = aiKeyPermissions(auth)
          // Everything but the file is in the query, so the whole check runs
          // before any byte of the body is read.
          assertCredentialCanChangeAiItem(held, null, null)
          const params = readUploadParams(request, 'new')
          if (params instanceof Response) return params
          const availability = availabilityForNewItem(held, params.availability)
          assertCredentialCanChangeAiItem(held, null, availability)
          const file = await readUploadFile(request)
          if (file instanceof Response) return file

          const { createAssistantDocumentFromBytes } =
            await import('@/lib/server/domains/assistant/document.service')
          const { listAssistantDocuments } =
            await import('@/lib/server/domains/assistant/document-list')
          const staged = await createAssistantDocumentFromBytes({
            title: params.title,
            fileName: params.fileName,
            mimeType: file.mimeType,
            bytes: file.bytes,
            createdById: auth.principalId,
            availability,
          })
          const [document] = await listAssistantDocuments(new Date(), staged.id)
          if (!document) throw new NotFoundError('NOT_FOUND', 'Document not found')
          return createdResponse(knowledgeDocumentView(document))
        } catch (error) {
          return (await documentRefusalResponse(error)) ?? handleDomainError(error)
        }
      },
    },
  },
})
