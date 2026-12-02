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
  readDocumentUpload,
} from '../-knowledge'

export const Route = createFileRoute('/api/v1/ai/documents/$documentId/file')({
  server: {
    handlers: {
      /**
       * PUT /api/v1/ai/documents/:documentId/file
       * Replace a document's file (multipart/form-data: `file`, optional
       * `title`). It keeps its id and availability, and is read again in the
       * background.
       */
      PUT: async ({ request, params }) => {
        try {
          const auth = await withApiKeyAuth(request)
          const held = aiKeyPermissions(auth)
          assertCredentialCanChangeAiItem(held, null, null)
          assertTypeId(params.documentId, 'assistant_document')
          const id = params.documentId as AssistantDocumentId

          // The document's own availability decides, before any byte is read
          // and again under its row lock.
          const { getAssistantDocumentAvailability } =
            await import('@/lib/server/domains/assistant/document-availability')
          const current = await getAssistantDocumentAvailability(id)
          if (!current) throw new NotFoundError('NOT_FOUND', 'Document not found')
          assertCredentialCanChangeAiItem(held, current, null)

          const upload = await readDocumentUpload(request)
          if (upload instanceof Response) return upload
          const { createAssistantDocumentFromBytes, listAssistantDocuments } =
            await import('@/lib/server/domains/assistant/document.service')
          await createAssistantDocumentFromBytes({
            title: upload.title,
            fileName: upload.fileName,
            mimeType: upload.mimeType,
            bytes: upload.bytes,
            createdById: auth.principalId,
            // Replace file keeps the document's own availability.
            availability: current,
            replaceId: id,
            authorize: (locked) => assertCredentialCanChangeAiItem(held, locked, null),
          })
          const document = (await listAssistantDocuments()).find((d) => d.id === id)
          if (!document) throw new NotFoundError('NOT_FOUND', 'Document not found')
          return successResponse(knowledgeDocumentView(document))
        } catch (error) {
          return (await documentRefusalResponse(error)) ?? handleDomainError(error)
        }
      },
    },
  },
})
