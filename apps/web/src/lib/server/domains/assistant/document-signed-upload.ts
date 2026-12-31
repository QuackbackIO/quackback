/**
 * Signed knowledge-document uploads, for installs with object storage.
 *
 * `startAssistantDocumentUpload` hands the browser a signed PUT target
 * (`/api/storage/<key>`, which accepts a PDF or Word file only under the
 * documents prefix) and a ticket binding that key to this session, the
 * file's type and its target document. `confirmAssistantDocumentUpload`
 * checks the ticket, reads the stored size from storage rather than taking
 * the browser's word for it, and stages the document (`./document.service`).
 * Without object storage, start sends the browser to the direct upload route.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { db, assistantDocumentPendingUploads, eq } from '@/lib/server/db'
import type { AssistantDocumentId, PrincipalId } from '@quackback/ids'
import {
  isS3Usable,
  generateStorageKey,
  generatePresignedUploadUrl,
  getStorageSigningSecret,
  getS3Object,
  workspaceBind,
} from '@/lib/server/storage/s3'
import {
  KNOWLEDGE_DOCUMENT_DIRECT_UPLOAD_PATH,
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  KNOWLEDGE_DOCUMENT_STORAGE_PREFIX,
  isKnowledgeDocumentMimeType,
} from '@/lib/shared/assistant/knowledge-documents'
import {
  DocumentIngestError,
  DocumentNotFoundError,
  assertDocumentId,
  assertUploadable,
  removeStoredObject,
  stageAssistantDocument,
  type DocumentAuthorizer,
  type StagedDocument,
} from './document.service'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'

/** How long a signed upload stays valid. */
const UPLOAD_TICKET_SECONDS = 15 * 60

interface TicketFields {
  key: string
  mimeType: string
  principalId: PrincipalId
  replaceId: string | null
  exp: number
}

function ticketSignature(fields: TicketFields): string {
  // Workspace-bound like the storage tokens: the signing secret can be shared
  // across workspaces, and a key names a different object in each.
  return createHmac('sha256', getStorageSigningSecret())
    .update(
      workspaceBind(
        [
          'assistant-document-upload',
          fields.key,
          fields.mimeType,
          fields.principalId,
          fields.replaceId ?? '',
          fields.exp,
        ].join('|')
      )
    )
    .digest('hex')
}

/** Sign a ticket binding a storage key to the uploader, type and target; `<exp>.<sig>`. */
export function signUploadTicket(fields: TicketFields): string {
  return `${fields.exp}.${ticketSignature(fields)}`
}

/** True when the ticket was signed for exactly these fields and has not expired. */
export function verifyUploadTicket(
  ticket: string,
  fields: Omit<TicketFields, 'exp'>,
  now = Date.now()
): boolean {
  const [expRaw, sig] = ticket.split('.')
  const exp = Number(expRaw)
  if (!sig || !Number.isFinite(exp) || now > exp) return false
  const expected = ticketSignature({ ...fields, exp })
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
}

export type StartUploadResult =
  | { mode: 'direct'; uploadUrl: string }
  | { mode: 'presigned'; uploadUrl: string; key: string; ticket: string }

/**
 * Begin one file's upload. With object storage the browser PUTs to a signed
 * target and then confirms; without it the browser POSTs the file to the
 * direct upload route. Nothing is stored yet.
 */
export async function startAssistantDocumentUpload(input: {
  fileName: string
  mimeType: string
  byteSize: number
  principalId: PrincipalId
  replaceId?: AssistantDocumentId
}): Promise<StartUploadResult> {
  assertUploadable(input)
  if (input.replaceId) assertDocumentId(input.replaceId)
  if (!isS3Usable()) return { mode: 'direct', uploadUrl: KNOWLEDGE_DOCUMENT_DIRECT_UPLOAD_PATH }
  const key = generateStorageKey(KNOWLEDGE_DOCUMENT_STORAGE_PREFIX, input.fileName)
  const { uploadUrl } = await generatePresignedUploadUrl(key, input.mimeType, UPLOAD_TICKET_SECONDS)
  // Until confirmed, the key is pending: confirm claims it, and the sweep
  // removes the object of one never confirmed.
  await db.insert(assistantDocumentPendingUploads).values({ storageKey: key })
  const ticket = signUploadTicket({
    key,
    mimeType: input.mimeType,
    principalId: input.principalId,
    replaceId: input.replaceId ?? null,
    exp: Date.now() + UPLOAD_TICKET_SECONDS * 1000,
  })
  return { mode: 'presigned', uploadUrl, key, ticket }
}

/** The stored object's size, from a one-byte ranged read; null when it is not there. */
async function storedObjectSize(key: string): Promise<number | null> {
  let object: Awaited<ReturnType<typeof getS3Object>>
  try {
    object = await getS3Object(key, 'bytes=0-0')
  } catch {
    return null
  }
  await object.body.cancel().catch(() => {})
  const total = /\/(\d+)$/.exec(object.contentRange ?? '')?.[1]
  return total ? Number(total) : (object.contentLength ?? null)
}

/**
 * Create (or replace) the document for a finished signed upload. The ticket
 * proves this session asked for this key, type and target; the size is read
 * from storage, not taken from the browser.
 */
export async function confirmAssistantDocumentUpload(input: {
  key: string
  ticket: string
  fileName: string
  mimeType: string
  title?: string
  principalId: PrincipalId
  /** Which assistants may use a new document (authorized by the caller). */
  availability: AssistantAvailability
  replaceId?: AssistantDocumentId
  /** For Replace file: sees the document's current availability, under the row lock. */
  authorize?: DocumentAuthorizer
}): Promise<StagedDocument> {
  if (!isKnowledgeDocumentMimeType(input.mimeType)) {
    throw new DocumentIngestError('Upload a PDF or Word document.', 400, 'unsupported_type')
  }
  const signed = verifyUploadTicket(input.ticket, {
    key: input.key,
    mimeType: input.mimeType,
    principalId: input.principalId,
    replaceId: input.replaceId ?? null,
  })
  // Nothing is removed for a ticket that does not verify: the key is not
  // proven to be this session's.
  if (!signed) {
    throw new DocumentIngestError(
      'This upload has expired. Upload the file again.',
      403,
      'upload_incomplete'
    )
  }

  const [pending] = await db
    .select({ key: assistantDocumentPendingUploads.storageKey })
    .from(assistantDocumentPendingUploads)
    .where(eq(assistantDocumentPendingUploads.storageKey, input.key))
  if (!pending) {
    throw new DocumentIngestError(
      'This upload was already added, or has expired.',
      409,
      'upload_incomplete'
    )
  }

  const byteSize = await storedObjectSize(input.key)
  if (byteSize === null) {
    throw new DocumentIngestError("The file didn't finish uploading.", 400, 'upload_incomplete')
  }
  if (byteSize > KNOWLEDGE_DOCUMENT_MAX_BYTES) {
    await abandonUpload(input.key)
    throw new DocumentIngestError('The file is too large. The limit is 50 MB.', 413, 'too_large')
  }

  try {
    return await stageAssistantDocument({
      title: input.title,
      fileName: input.fileName,
      mimeType: input.mimeType,
      byteSize,
      storageKey: input.key,
      bytes: null,
      createdById: input.principalId,
      availability: input.availability,
      replaceId: input.replaceId,
      authorize: input.authorize,
      claimPendingKey: input.key,
    })
  } catch (err) {
    // The target document is gone: nothing will ever point at this object.
    // (A key already claimed belongs to the document that claimed it; a
    // refused authorize leaves the pending row for the sweep.)
    if (err instanceof DocumentNotFoundError) await abandonUpload(input.key)
    throw err
  }
}

/** Drop a signed upload that will never become a document: its object and its pending row. */
async function abandonUpload(key: string): Promise<void> {
  await removeStoredObject(key)
  await db
    .delete(assistantDocumentPendingUploads)
    .where(eq(assistantDocumentPendingUploads.storageKey, key))
}
