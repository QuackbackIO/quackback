/**
 * POST /api/admin/assistant/documents/upload — one knowledge document's file
 * as the raw request body, for installs without object storage (the signed
 * PUT path covers the rest; see functions/assistant-documents.ts).
 *
 * Query: `fileName` (required), `title` (optional), `replaceId` (optional:
 * replace that document's file), `agent` and `copilot` (optional, 'true' or
 * 'false', given together: which assistants may use a new document; omitted,
 * every assistant the caller manages). `Content-Type` is the file's type.
 *
 * Authenticates and checks the AI permissions before reading a byte (the
 * permission of every assistant the new document is put on, or for Replace
 * file every assistant the document is on, checked again under its row
 * lock), refuses a declared length over the limit at once, and stops reading
 * as soon as the body passes the limit. The body is read into one buffer
 * allocated at its declared length (the file is held once, not collected and
 * then copied), because storage takes the whole file. The row is written
 * `processing` and read in the background, so the response returns as soon
 * as it is stored.
 */
import { createFileRoute } from '@tanstack/react-router'
import { isValidTypeId, type AssistantDocumentId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { contentLengthExceeds, readUploadBody } from '@/lib/server/utils/read-body'
import {
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  isKnowledgeDocumentMimeType,
} from '@/lib/shared/assistant/knowledge-documents'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'

const log = logger.child({ component: 'assistant-documents' })

const TOO_LARGE = 'The file is too large. The limit is 50 MB.'

/** `agent` and `copilot` from the query, both or neither; undefined when absent or malformed. */
function availabilityParam(url: URL): AssistantAvailability | undefined | 'invalid' {
  const agent = url.searchParams.get('agent')
  const copilot = url.searchParams.get('copilot')
  if (agent === null && copilot === null) return undefined
  const flag = (value: string | null) =>
    value === 'true' ? true : value === 'false' ? false : null
  const a = flag(agent)
  const c = flag(copilot)
  if (a === null || c === null) return 'invalid'
  return { agent: a, copilot: c }
}

export async function handleDocumentUpload({ request }: { request: Request }): Promise<Response> {
  const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
  const { assertCanChangeAiItem, authorizeDocumentUpload } =
    await import('@/lib/server/functions/ai-item-access')
  const url = new URL(request.url)
  let ctx
  try {
    ctx = await requireAuth()
  } catch {
    return Response.json(
      { ok: false, error: 'Access denied', code: 'access_denied' },
      { status: 403 }
    )
  }
  const replaceId = (url.searchParams.get('replaceId') || undefined) as
    AssistantDocumentId | undefined
  if (replaceId && !isValidTypeId(replaceId, 'assistant_document')) {
    return Response.json(
      { ok: false, error: 'Document not found.', code: 'document_gone' },
      { status: 404 }
    )
  }
  const requested = availabilityParam(url)
  if (requested === 'invalid') {
    return Response.json(
      { ok: false, error: 'agent and copilot must both be true or false.' },
      { status: 400 }
    )
  }
  let availability: AssistantAvailability
  try {
    availability = await authorizeDocumentUpload(ctx, replaceId, requested)
  } catch {
    return Response.json(
      { ok: false, error: 'Access denied', code: 'access_denied' },
      { status: 403 }
    )
  }
  const auth = ctx

  const fileName = url.searchParams.get('fileName')?.trim().slice(0, 255)
  const title = url.searchParams.get('title')?.trim().slice(0, 200) || undefined
  const mimeType = (request.headers.get('content-type') ?? '').split(';')[0].trim()
  if (!fileName) {
    return Response.json({ ok: false, error: 'A file name is required.' }, { status: 400 })
  }
  if (!isKnowledgeDocumentMimeType(mimeType)) {
    return Response.json(
      { ok: false, error: 'Upload a PDF or Word document.', code: 'unsupported_type' },
      { status: 415 }
    )
  }
  if (contentLengthExceeds(request, KNOWLEDGE_DOCUMENT_MAX_BYTES)) {
    return Response.json({ ok: false, error: TOO_LARGE, code: 'too_large' }, { status: 413 })
  }

  const bytes = await readUploadBody(request, KNOWLEDGE_DOCUMENT_MAX_BYTES)
  if (!bytes) {
    return Response.json({ ok: false, error: TOO_LARGE, code: 'too_large' }, { status: 413 })
  }

  const { createAssistantDocumentFromBytes, DocumentIngestError } =
    await import('@/lib/server/domains/assistant/document.service')
  try {
    const document = await createAssistantDocumentFromBytes({
      title,
      fileName,
      mimeType,
      bytes,
      createdById: auth.principal.id,
      availability,
      replaceId,
      authorize: (current) => {
        try {
          assertCanChangeAiItem(auth, current, null)
        } catch {
          throw new DocumentIngestError('Access denied', 403, 'access_denied')
        }
      },
    })
    return Response.json({ ok: true, document }, { status: 201 })
  } catch (err) {
    if (err instanceof DocumentIngestError) {
      return Response.json(
        { ok: false, error: err.message, code: err.code },
        { status: err.statusCode }
      )
    }
    log.error({ err, file_name: fileName }, 'assistant document upload failed')
    return Response.json({ ok: false, error: 'Upload failed.' }, { status: 500 })
  }
}

export const Route = createFileRoute('/api/admin/assistant/documents/upload')({
  server: { handlers: { POST: handleDocumentUpload } },
})
