/**
 * Knowledge-document server fns: start and confirm an upload, rename, list
 * and delete the PDFs and Word documents Quinn grounds answers on. Gate on
 * either AI permission, same as snippets (assistant-snippets.ts) and
 * assistant-settings.ts; per-item Agent/Copilot gating comes later.
 *
 * File bytes never ride a server fn. `startAssistantDocumentUploadFn` says
 * where the browser sends one file: a signed PUT to object storage (then
 * `confirmAssistantDocumentUploadFn`), or, with no object storage, a POST to
 * the direct upload route (routes/api/admin/assistant/documents.upload.ts).
 * Each file is its own call, so a batch uploads in parallel.
 *
 * Refusals the page shows (wrong type, too large, expired upload) are
 * returned as `{ ok: false, error }`, because a thrown error reaches the
 * client without its details.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AssistantDocumentId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { requireAuth, assertAnyPermission } from './auth-helpers'
import { AI_ANY_PERMISSIONS } from '@/lib/shared/ai-permissions'
import {
  KNOWLEDGE_DOCUMENT_MAX_BYTES,
  KNOWLEDGE_DOCUMENT_MIME_TYPES,
} from '@/lib/shared/assistant/knowledge-documents'

const log = logger.child({ component: 'assistant-documents' })

const documentId = z.string().min(1).max(64)

const startUploadSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(KNOWLEDGE_DOCUMENT_MIME_TYPES),
  byteSize: z.number().int().positive(),
  /** Replace this document's file instead of adding a new document. */
  replaceId: documentId.optional(),
})

const confirmUploadSchema = z.object({
  key: z.string().min(1).max(512),
  ticket: z.string().min(1).max(200),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(KNOWLEDGE_DOCUMENT_MIME_TYPES),
  title: z.string().trim().min(1).max(200).optional(),
  replaceId: documentId.optional(),
})

const renameDocumentSchema = z.object({
  id: documentId,
  title: z.string().trim().min(1).max(200),
})

const deleteDocumentSchema = z.object({ id: z.string() })

export type DocumentRefusal = { ok: false; error: string }

async function asRefusal<T>(work: () => Promise<T>): Promise<T | DocumentRefusal> {
  const { DocumentIngestError } = await import('@/lib/server/domains/assistant/document.service')
  try {
    return await work()
  } catch (err) {
    if (err instanceof DocumentIngestError) return { ok: false, error: err.message }
    throw err
  }
}

/** Where to send one file. Refuses a wrong type or an oversize file before any byte moves. */
export const startAssistantDocumentUploadFn = createServerFn({ method: 'POST' })
  .validator(startUploadSchema)
  .handler(async ({ data }) => {
    log.info({ file_name: data.fileName, bytes: data.byteSize }, 'start assistant document upload')
    const ctx = await requireAuth()
    assertAnyPermission(ctx, AI_ANY_PERMISSIONS)
    if (data.byteSize > KNOWLEDGE_DOCUMENT_MAX_BYTES) {
      return { ok: false, error: 'The file is too large. The limit is 50 MB.' } as const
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
    assertAnyPermission(ctx, AI_ANY_PERMISSIONS)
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
        replaceId: data.replaceId as AssistantDocumentId | undefined,
      }),
    }))
  })

export const renameAssistantDocumentFn = createServerFn({ method: 'POST' })
  .validator(renameDocumentSchema)
  .handler(async ({ data }) => {
    log.info({ assistant_document_id: data.id }, 'rename assistant document')
    assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
    const { renameAssistantDocument } =
      await import('@/lib/server/domains/assistant/document.service')
    return asRefusal(async () => {
      await renameAssistantDocument(data.id as AssistantDocumentId, data.title)
      return { ok: true as const }
    })
  })

/** Every live document with its status, failure reason, size, type, dates and uploader. */
export const listAssistantDocumentsFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('list assistant documents')
  assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
  const { listAssistantDocuments } = await import('@/lib/server/domains/assistant/document.service')
  return listAssistantDocuments()
})

export const deleteAssistantDocumentFn = createServerFn({ method: 'POST' })
  .validator(deleteDocumentSchema)
  .handler(async ({ data }) => {
    log.info({ assistant_document_id: data.id }, 'delete assistant document')
    assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
    const { deleteAssistantDocument } =
      await import('@/lib/server/domains/assistant/document.service')
    await deleteAssistantDocument(data.id as AssistantDocumentId)
    return { ok: true }
  })
