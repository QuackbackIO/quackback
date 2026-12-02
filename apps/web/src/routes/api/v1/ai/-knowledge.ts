/**
 * Shared pieces of the `/api/v1/ai/*` knowledge routes (documents and
 * snippets). Route-local: the `-` prefix keeps it out of the route tree.
 *
 * Reads need the `read:feedback` scope (the AI permissions' scope) and either
 * AI permission. Changes follow the item rule in domains/api/ai-knowledge.ts,
 * checked on the key's permissions within its scopes.
 */
import { isValidTypeId } from '@quackback/ids'
import { z } from 'zod'
import { assertApiReadAccess, type ApiAuthContext } from '@/lib/server/domains/api/auth'
import { aiCredentialPermissions } from '@/lib/server/domains/api/ai-knowledge'
import { errorResponse } from '@/lib/server/domains/api/responses'
import { readUploadBody } from '@/lib/server/utils/read-body'
import { AI_ANY_PERMISSIONS } from '@/lib/shared/ai-permissions'
import { NotFoundError } from '@/lib/shared/errors'
import type { PermissionKey } from '@/lib/shared/permissions'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import {
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  isKnowledgeDocumentMimeType,
  sniffDocumentType,
  type KnowledgeDocumentMimeType,
} from '@/lib/shared/assistant/knowledge-documents'

/** The key's permissions that its scopes let it use. */
export function aiKeyPermissions(auth: ApiAuthContext): ReadonlySet<PermissionKey> {
  return aiCredentialPermissions(auth.permissions, auth.apiKey.scopes)
}

/** Reading the knowledge library: `read:feedback` and either AI permission. */
export function assertAiKnowledgeRead(auth: ApiAuthContext): void {
  assertApiReadAccess(auth, 'read:feedback', AI_ANY_PERMISSIONS)
}

export const availabilityBodySchema = z
  .object({ agent: z.boolean(), copilot: z.boolean() })
  .strict()

/** A path id of the given type, or a 404: a malformed id names no item. */
export function assertTypeId(id: string, prefix: 'assistant_document' | 'assistant_snippet') {
  if (!isValidTypeId(id, prefix)) {
    throw new NotFoundError(
      'NOT_FOUND',
      prefix === 'assistant_document' ? 'Document not found' : 'Snippet not found'
    )
  }
}

const DOCUMENT_ERROR_CODES: Record<number, string> = {
  400: 'VALIDATION_ERROR',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
}

/**
 * A document service refusal (a wrong type, a file too large, a document not
 * found) in the v1 error envelope, or null for any other error. The service's
 * `DocumentIngestError` carries a status but no code, which the shared error
 * path would answer with a 500.
 */
export async function documentRefusalResponse(err: unknown): Promise<Response | null> {
  const { DocumentIngestError } = await import('@/lib/server/domains/assistant/document.service')
  if (!(err instanceof DocumentIngestError)) return null
  const code = DOCUMENT_ERROR_CODES[err.statusCode] ?? 'BAD_REQUEST'
  return errorResponse(code, err.message, err.statusCode)
}

/** Room for the multipart envelope around the file: boundaries, part headers, the small fields. */
const MULTIPART_ENVELOPE_BYTES = 64 * 1024

const TOO_LARGE = 'The file is too large. The limit is 50 MB.'

export interface UploadedFile {
  bytes: Uint8Array
  fileName: string
  mimeType: KnowledgeDocumentMimeType
  title: string | undefined
  availability: AssistantAvailability | undefined
}

function flag(value: FormDataEntryValue | null): boolean | null | undefined {
  if (value === null) return undefined
  if (value === 'true') return true
  if (value === 'false') return false
  return null
}

/**
 * Read a multipart/form-data upload: a `file` part (a PDF or Word document),
 * an optional `title`, and optional `agent` and `copilot` ('true' or 'false',
 * given together). The body is read with a bound before it is parsed, so an
 * oversize or endless body is refused without being held. Returns the file, or
 * the v1 error response to send.
 */
export async function readDocumentUpload(request: Request): Promise<UploadedFile | Response> {
  const contentType = request.headers.get('content-type') ?? ''
  if (!/^multipart\/form-data\s*;/i.test(contentType)) {
    return errorResponse(
      'UNSUPPORTED_MEDIA_TYPE',
      'Send the file as multipart/form-data with a "file" field.',
      415
    )
  }
  const body = await readUploadBody(
    request,
    KNOWLEDGE_DOCUMENT_MAX_BYTES + MULTIPART_ENVELOPE_BYTES
  )
  if (!body) return errorResponse('PAYLOAD_TOO_LARGE', TOO_LARGE, 413)

  let form: FormData
  try {
    form = await new Response(body, { headers: { 'content-type': contentType } }).formData()
  } catch {
    return errorResponse('BAD_REQUEST', 'The multipart body could not be read.', 400)
  }
  const file = form.get('file')
  if (!file || typeof file === 'string') {
    return errorResponse('VALIDATION_ERROR', 'A "file" field with the document is required.', 400)
  }
  if (file.size > KNOWLEDGE_DOCUMENT_MAX_BYTES) {
    return errorResponse('PAYLOAD_TOO_LARGE', TOO_LARGE, 413)
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  // A client that does not name the type (curl names a .docx
  // application/octet-stream) is read by its first bytes.
  const declared = file.type.split(';')[0].trim()
  const mimeType = isKnowledgeDocumentMimeType(declared) ? declared : sniffDocumentType(bytes)
  if (!mimeType) {
    return errorResponse('UNSUPPORTED_MEDIA_TYPE', 'Upload a PDF or Word document.', 415)
  }

  const agent = flag(form.get('agent'))
  const copilot = flag(form.get('copilot'))
  if (agent === null || copilot === null || (agent === undefined) !== (copilot === undefined)) {
    return errorResponse(
      'VALIDATION_ERROR',
      'agent and copilot must both be given, each "true" or "false".',
      400
    )
  }
  const rawTitle = form.get('title')
  const title =
    typeof rawTitle === 'string' ? rawTitle.trim().slice(0, 200) || undefined : undefined
  const fileName = (file.name || 'document').trim().slice(0, 255) || 'document'

  return {
    bytes,
    fileName,
    mimeType,
    title,
    availability: agent === undefined || copilot === undefined ? undefined : { agent, copilot },
  }
}
