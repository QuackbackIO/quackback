/**
 * Knowledge-document server fns: start and confirm an upload, rename, set
 * availability, list and delete the PDFs and Word documents Quackback AI grounds
 * answers on. Listing opens to either AI permission. Everything else takes
 * the AI permission of every assistant the document is on now and every
 * assistant it is put on (`assertCanChangeAiItem`): a new upload is checked
 * against the availability asked for, Replace file, rename and delete
 * against the document's own (again under the row lock, in the write).
 *
 * File bytes never ride a server fn. `startAssistantDocumentUploadFn` says
 * where the browser sends one file: a signed PUT to object storage (then
 * `confirmAssistantDocumentUploadFn`), or, with no object storage, a POST to
 * the direct upload route (routes/api/admin/assistant/documents.upload.ts).
 * Each file is its own call, so a batch uploads in parallel.
 *
 * Refusals the page shows (wrong type, too large, expired upload) are
 * returned as `{ ok: false, error, code }`, because a thrown error reaches
 * the client without its details; the page words the code.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AssistantDocumentId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { requireAuth, assertAnyPermission } from './auth-helpers'
import { AI_ANY_PERMISSIONS } from '@/lib/shared/ai-permissions'
import { assistantAvailabilitySchema } from '@/lib/shared/assistant/availability'
import { assertCanChangeAiItem, authorizeDocumentUpload } from './ai-item-access'
import {
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  KNOWLEDGE_DOCUMENT_MIME_TYPES,
  type KnowledgeUploadRefusal,
} from '@/lib/shared/assistant/knowledge-documents'

const log = logger.child({ component: 'assistant-documents' })

const documentId = z.string().min(1).max(64)

const startUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(KNOWLEDGE_DOCUMENT_MIME_TYPES),
  byteSize: z.number().int().positive(),
  /** Replace this document's file instead of adding a new document. */
  replaceId: documentId.optional(),
  /** Which assistants may use a new document. Omitted: every assistant the caller manages. Ignored on replace. */
  availability: assistantAvailabilitySchema.optional(),
})

const confirmUploadSchema = z.object({
  key: z.string().min(1).max(512),
  ticket: z.string().min(1).max(200),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(KNOWLEDGE_DOCUMENT_MIME_TYPES),
  title: z.string().trim().min(1).max(200).optional(),
  replaceId: documentId.optional(),
  availability: assistantAvailabilitySchema.optional(),
})

const setAvailabilitySchema = z.object({
  id: documentId,
  availability: assistantAvailabilitySchema,
})

const renameDocumentSchema = z.object({
  id: documentId,
  title: z.string().trim().min(1).max(200),
})

const deleteDocumentSchema = z.object({ id: z.string() })

/** A refusal in the server's words, and its code for the admin to word in the teammate's language. */
export type DocumentRefusal = { ok: false; error: string; code: KnowledgeUploadRefusal | null }

async function asRefusal<T>(work: () => Promise<T>): Promise<T | DocumentRefusal> {
  const { DocumentIngestError } = await import('@/lib/server/domains/assistant/document.service')
  try {
    return await work()
  } catch (err) {
    if (err instanceof DocumentIngestError) return { ok: false, error: err.message, code: err.code }
    throw err
  }
}

/** Where to send one file. Refuses a wrong type or an oversize file before any byte moves. */
export const startAssistantDocumentUploadFn = createServerFn({ method: 'POST' })
  .validator(startUploadSchema)
  .handler(async ({ data }) => {
    log.info({ file_name: data.fileName, bytes: data.byteSize }, 'start assistant document upload')
    const ctx = await requireAuth()
    await authorizeDocumentUpload(
      ctx,
      data.replaceId as AssistantDocumentId | undefined,
      data.availability
    )
    if (data.byteSize > KNOWLEDGE_DOCUMENT_MAX_BYTES) {
      return {
        ok: false,
        error: 'The file is too large. The limit is 50 MB.',
        code: 'too_large',
      } as const
    }
    const { startAssistantDocumentUpload } =
      await import('@/lib/server/domains/assistant/document-signed-upload')
    return asRefusal(async () => ({
      ok: true as const,
      ...(await startAssistantDocumentUpload({
        fileName: data.fileName,
        mimeType: data.mimeType,
        byteSize: data.byteSize,
        principalId: ctx.principal.id,
        replaceId: data.replaceId as AssistantDocumentId | undefined,
      })),
    }))
  })

/** After the signed PUT: create (or replace) the document, which is then read in the background. */
export const confirmAssistantDocumentUploadFn = createServerFn({ method: 'POST' })
  .validator(confirmUploadSchema)
  .handler(async ({ data }) => {
    log.info({ file_name: data.fileName }, 'confirm assistant document upload')
    const ctx = await requireAuth()
    const replaceId = data.replaceId as AssistantDocumentId | undefined
    const availability = await authorizeDocumentUpload(ctx, replaceId, data.availability)
    const { confirmAssistantDocumentUpload } =
      await import('@/lib/server/domains/assistant/document-signed-upload')
    return asRefusal(async () => ({
      ok: true as const,
      document: await confirmAssistantDocumentUpload({
        key: data.key,
        ticket: data.ticket,
        fileName: data.fileName,
        mimeType: data.mimeType,
        title: data.title,
        principalId: ctx.principal.id,
        availability,
        replaceId,
        authorize: (current) => assertCanChangeAiItem(ctx, current, null),
      }),
    }))
  })

export const renameAssistantDocumentFn = createServerFn({ method: 'POST' })
  .validator(renameDocumentSchema)
  .handler(async ({ data }) => {
    log.info({ assistant_document_id: data.id }, 'rename assistant document')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { renameAssistantDocument } =
      await import('@/lib/server/domains/assistant/document.service')
    return asRefusal(async () => {
      await renameAssistantDocument(data.id as AssistantDocumentId, data.title, (current) =>
        assertCanChangeAiItem(ctx, current, null)
      )
      return { ok: true as const }
    })
  })

/** Which assistants may use a document: the Agent, Copilot, both or neither. */
export const setAssistantDocumentAvailabilityFn = createServerFn({ method: 'POST' })
  .validator(setAvailabilitySchema)
  .handler(async ({ data }) => {
    log.info({ assistant_document_id: data.id }, 'set assistant document availability')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, data.availability)
    const { setAssistantDocumentAvailability } =
      await import('@/lib/server/domains/assistant/document-availability')
    return asRefusal(async () => {
      await setAssistantDocumentAvailability(
        data.id as AssistantDocumentId,
        data.availability,
        (current) => assertCanChangeAiItem(ctx, current, data.availability)
      )
      return { ok: true as const }
    })
  })

/** Every live document with its status, failure reason, size, type, dates and uploader. */
export const listAssistantDocumentsFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('list assistant documents')
  assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
  const { listAssistantDocuments } = await import('@/lib/server/domains/assistant/document-list')
  return listAssistantDocuments()
})

export const deleteAssistantDocumentFn = createServerFn({ method: 'POST' })
  .validator(deleteDocumentSchema)
  .handler(async ({ data }) => {
    log.info({ assistant_document_id: data.id }, 'delete assistant document')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { deleteAssistantDocument } =
      await import('@/lib/server/domains/assistant/document.service')
    await deleteAssistantDocument(data.id as AssistantDocumentId, (current) =>
      assertCanChangeAiItem(ctx, current, null)
    )
    return { ok: true }
  })

/** Clear a failed Replace file from a document; its current file is untouched. */
export const dismissAssistantDocumentReplacementFn = createServerFn({ method: 'POST' })
  .validator(z.object({ id: documentId }))
  .handler(async ({ data }) => {
    log.info({ assistant_document_id: data.id }, 'dismiss assistant document replacement')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { dismissAssistantDocumentReplacement } =
      await import('@/lib/server/domains/assistant/document.service')
    return asRefusal(async () => {
      await dismissAssistantDocumentReplacement(data.id as AssistantDocumentId, (current) =>
        assertCanChangeAiItem(ctx, current, null)
      )
      return { ok: true as const }
    })
  })
