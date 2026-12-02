/**
 * POST /api/admin/assistant/documents/upload — one knowledge document's file
 * as the raw request body, for installs without object storage (the signed
 * PUT path covers the rest; see functions/assistant-documents.ts).
 *
 * Query: `fileName` (required), `title` (optional), `replaceId` (optional:
 * replace that document's file). `Content-Type` is the file's type.
 *
 * Authenticates and checks the AI permission before reading a byte, refuses
 * a declared length over the limit at once, and stops reading as soon as the
 * body passes the limit. The body is read into one buffer allocated at its
 * declared length (the file is held once, not collected and then copied),
 * because storage takes the whole file. The row is written `processing` and
 * read in the background, so the response returns as soon as it is stored.
 */
import { createFileRoute } from '@tanstack/react-router'
import { isValidTypeId, type AssistantDocumentId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { contentLengthExceeds, readUploadBody } from '@/lib/server/utils/read-body'
import {
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  isKnowledgeDocumentMimeType,
} from '@/lib/shared/assistant/knowledge-documents'
import { AI_ANY_PERMISSIONS } from '@/lib/shared/ai-permissions'

const log = logger.child({ component: 'assistant-documents' })

const TOO_LARGE = 'The file is too large. The limit is 50 MB.'

export async function handleDocumentUpload({ request }: { request: Request }): Promise<Response> {
  const { requireAuth, assertAnyPermission } = await import('@/lib/server/functions/auth-helpers')
  let principalId
  try {
    const ctx = await requireAuth()
    assertAnyPermission(ctx, AI_ANY_PERMISSIONS)
    principalId = ctx.principal.id
  } catch {
    return Response.json({ ok: false, error: 'Access denied' }, { status: 403 })
  }

  const url = new URL(request.url)
  const fileName = url.searchParams.get('fileName')?.trim().slice(0, 255)
  const title = url.searchParams.get('title')?.trim().slice(0, 200) || undefined
  const replaceId = url.searchParams.get('replaceId') || undefined
  const mimeType = (request.headers.get('content-type') ?? '').split(';')[0].trim()
  if (replaceId && !isValidTypeId(replaceId, 'assistant_document')) {
    return Response.json({ ok: false, error: 'Document not found.' }, { status: 404 })
  }
  if (!fileName) {
    return Response.json({ ok: false, error: 'A file name is required.' }, { status: 400 })
  }
  if (!isKnowledgeDocumentMimeType(mimeType)) {
    return Response.json({ ok: false, error: 'Upload a PDF or Word document.' }, { status: 415 })
  }
  if (contentLengthExceeds(request, KNOWLEDGE_DOCUMENT_MAX_BYTES)) {
    return Response.json({ ok: false, error: TOO_LARGE }, { status: 413 })
  }

  const bytes = await readUploadBody(request, KNOWLEDGE_DOCUMENT_MAX_BYTES)
  if (!bytes) return Response.json({ ok: false, error: TOO_LARGE }, { status: 413 })

  const { createAssistantDocumentFromBytes, DocumentIngestError } =
    await import('@/lib/server/domains/assistant/document.service')
  try {
    const document = await createAssistantDocumentFromBytes({
      title,
      fileName,
      mimeType,
      bytes,
      createdById: principalId,
      replaceId: replaceId as AssistantDocumentId | undefined,
    })
    return Response.json({ ok: true, document }, { status: 201 })
  } catch (err) {
    if (err instanceof DocumentIngestError) {
      return Response.json({ ok: false, error: err.message }, { status: err.statusCode })
    }
    log.error({ err, file_name: fileName }, 'assistant document upload failed')
    return Response.json({ ok: false, error: 'Upload failed.' }, { status: 500 })
  }
}

export const Route = createFileRoute('/api/admin/assistant/documents/upload')({
  server: { handlers: { POST: handleDocumentUpload } },
})
