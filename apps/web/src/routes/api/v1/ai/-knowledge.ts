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
import { contentLengthExceeds, readUploadBody } from '@/lib/server/utils/read-body'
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
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
}

/** The service's words for a file that is not a PDF or Word document. */
const TYPE_REFUSALS = new Set([
  'Upload a PDF or Word document.',
  'The file does not look like a PDF or Word document.',
])

/**
 * A document service refusal (a wrong type, a file too large, a document not
 * found) in the v1 error envelope, or null for any other error. The service's
 * `DocumentIngestError` carries a status but no code, which the shared error
 * path would answer with a 500.
 */
export async function documentRefusalResponse(err: unknown): Promise<Response | null> {
  const { DocumentIngestError } = await import('@/lib/server/domains/assistant/document.service')
  if (!(err instanceof DocumentIngestError)) return null
  // The service refuses a wrong type as a plain 400; the spec says 415.
  const status = TYPE_REFUSALS.has(err.message) ? 415 : err.statusCode
  const code = DOCUMENT_ERROR_CODES[status] ?? 'BAD_REQUEST'
  return errorResponse(code, err.message, status)
}

const TOO_LARGE = 'The file is too large. The limit is 50 MB.'
const NOT_A_DOCUMENT = 'Upload a PDF or Word document.'

/** What the query says about an upload, read before any byte of the body. */
export interface UploadParams {
  fileName: string
  title: string | undefined
  availability: AssistantAvailability | undefined
}

/**
 * The query of an upload: `fileName` (required), and for a new document
 * `title`, `agent` and `copilot` ('true' or 'false', given together). Replace
 * file takes the file only: a title or availability there is refused, since
 * rename and availability are PATCH /ai/documents/{id}. Returns the params,
 * or the v1 error response to send.
 */
export function readUploadParams(
  request: Request,
  kind: 'new' | 'replace'
): UploadParams | Response {
  const url = new URL(request.url)
  const param = (name: string) => url.searchParams.get(name)
  if (kind === 'replace' && ['title', 'agent', 'copilot'].some((n) => param(n) !== null)) {
    return errorResponse(
      'VALIDATION_ERROR',
      'Replace takes the file only. Rename it or set its availability with PATCH /ai/documents/{documentId}.',
      400
    )
  }
  const fileName = param('fileName')?.trim().slice(0, 255)
  if (!fileName) {
    return errorResponse('VALIDATION_ERROR', 'The fileName query parameter is required.', 400)
  }
  const flag = (value: string | null) =>
    value === null ? undefined : value === 'true' ? true : value === 'false' ? false : null
  const agent = flag(param('agent'))
  const copilot = flag(param('copilot'))
  if (agent === null || copilot === null || (agent === undefined) !== (copilot === undefined)) {
    return errorResponse(
      'VALIDATION_ERROR',
      'agent and copilot must both be given, each "true" or "false".',
      400
    )
  }
  return {
    fileName,
    title: param('title')?.trim().slice(0, 200) || undefined,
    availability: agent === undefined || copilot === undefined ? undefined : { agent, copilot },
  }
}

/**
 * Read an upload's body: the file itself, held once (the buffer is allocated
 * at its declared length and filled as it arrives). `Content-Type` names the
 * type; a client that sends application/octet-stream (or none) is read by
 * the file's first bytes. A declared length over 50 MB is refused before
 * reading, and the read stops as soon as the body passes it. Returns the file
 * and its type, or the v1 error response to send.
 */
export async function readUploadFile(
  request: Request
): Promise<{ bytes: Uint8Array; mimeType: KnowledgeDocumentMimeType } | Response> {
  const declared = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const named = isKnowledgeDocumentMimeType(declared)
  if (!named && declared !== '' && declared !== 'application/octet-stream') {
    return errorResponse('UNSUPPORTED_MEDIA_TYPE', NOT_A_DOCUMENT, 415)
  }
  if (contentLengthExceeds(request, KNOWLEDGE_DOCUMENT_MAX_BYTES)) {
    return errorResponse('PAYLOAD_TOO_LARGE', TOO_LARGE, 413)
  }
  const bytes = await readUploadBody(request, KNOWLEDGE_DOCUMENT_MAX_BYTES)
  if (!bytes) return errorResponse('PAYLOAD_TOO_LARGE', TOO_LARGE, 413)
  if (bytes.byteLength === 0) {
    return errorResponse('VALIDATION_ERROR', 'The request body is empty: send the file.', 400)
  }
  const sniffed = sniffDocumentType(bytes)
  if (!sniffed || (named && sniffed !== declared)) {
    return errorResponse(
      'UNSUPPORTED_MEDIA_TYPE',
      'The file does not look like a PDF or Word document.',
      415
    )
  }
  return { bytes, mimeType: sniffed }
}
