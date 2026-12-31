import { createFileRoute } from '@tanstack/react-router'
import type { AssistantDocumentId } from '@quackback/ids'
import { withApiKeyAuth } from '@/lib/server/domains/api/auth'
import { handleDomainError, successResponse } from '@/lib/server/domains/api/responses'
import {
  assertCredentialCanChangeAiItem,
  knowledgeDocumentView,
} from '@/lib/server/domains/api/ai-knowledge'
import { NotFoundError } from '@/lib/shared/errors'
import {
  aiKeyPermissions,
  assertTypeId,
  documentRefusalResponse,
  readUploadFile,
  readUploadParams,
} from '../-knowledge'

export const Route = createFileRoute('/api/v1/ai/documents/$documentId/file')({
  server: {
    handlers: {
      /**
       * PUT /api/v1/ai/documents/:documentId/file?fileName=...
       * Replace a document's file: the request body is the new file and its
       * `Content-Type` the file's type. The file only: the document keeps its
       * id, title and availability (change those with PATCH), and is read
       * again in the background.
       */
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const held = aiKeyPermissions(auth)
          assertCredentialCanChangeAiItem(held, null, null)
          assertTypeId(params.documentId, 'assistant_document')
          const id = params.documentId as AssistantDocumentId
          const upload = readUploadParams(request, 'replace')
          if (upload instanceof Response) return upload

          // The document's own availability decides, before any byte is read
          // and again under its row lock.
          const { getAssistantDocumentAvailability } =
            await import('@/lib/server/domains/assistant/document-availability')
          const current = await getAssistantDocumentAvailability(id)
          if (!current) throw new NotFoundError('NOT_FOUND', 'Document not found')
          assertCredentialCanChangeAiItem(held, current, null)

          const file = await readUploadFile(request)
          if (file instanceof Response) return file
          const { createAssistantDocumentFromBytes } =
            await import('@/lib/server/domains/assistant/document.service')
          const { listAssistantDocuments } =
            await import('@/lib/server/domains/assistant/document-list')
          await createAssistantDocumentFromBytes({
            fileName: upload.fileName,
            mimeType: file.mimeType,
            bytes: file.bytes,
            createdById: auth.principalId,
            // Replace file keeps the document's own availability.
            availability: current,
            replaceId: id,
            authorize: (locked) => assertCredentialCanChangeAiItem(held, locked, null),
          })
          const [document] = await listAssistantDocuments(new Date(), id)
          if (!document) throw new NotFoundError('NOT_FOUND', 'Document not found')
          return successResponse(knowledgeDocumentView(document))
        } catch (error) {
          return (await documentRefusalResponse(error)) ?? handleDomainError(error)
        }
      },
    },
  },
})
