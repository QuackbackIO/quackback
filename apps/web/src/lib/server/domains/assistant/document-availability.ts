/**
 * Which assistants may use a knowledge document: read it for a check made
 * before any byte moves, and set it. Every change goes through
 * `lockDocument`, so `authorize` sees the current availability under the
 * row lock, in the same transaction as the write.
 */
import { db, assistantDocuments, and, eq, isNull } from '@/lib/server/db'
import type { AssistantDocumentId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import {
  assertDocumentId,
  DocumentIngestError,
  lockDocument,
  type DocumentAuthorizer,
} from './document.service'

const log = logger.child({ component: 'assistant-documents' })

/**
 * A live document's availability, for a check made before any byte moves
 * (the decisive check runs again under the row lock); null when it is gone.
 */
export async function getAssistantDocumentAvailability(
  id: AssistantDocumentId
): Promise<AssistantAvailability | null> {
  const [row] = await db
    .select({
      agent: assistantDocuments.availableToAgent,
      copilot: assistantDocuments.availableToCopilot,
    })
    .from(assistantDocuments)
    .where(and(eq(assistantDocuments.id, id), isNull(assistantDocuments.deletedAt)))
  return row ?? null
}

/** Set which assistants may use a document. Its file and passages are untouched. */
export async function setAssistantDocumentAvailability(
  id: AssistantDocumentId,
  availability: AssistantAvailability,
  authorize?: DocumentAuthorizer
): Promise<void> {
  assertDocumentId(id)
  await db.transaction(async (tx) => {
    await lockDocument(tx, id, authorize)
    await tx
      .update(assistantDocuments)
      .set({
        availableToAgent: availability.agent,
        availableToCopilot: availability.copilot,
        updatedAt: new Date(),
      })
      .where(eq(assistantDocuments.id, id))
  })
  log.info({ assistant_document_id: id, ...availability }, 'assistant document availability set')
}

/**
 * Rename a document and/or set its availability in one transaction, so a
 * refusal under the row lock leaves both unchanged. `authorize` sees the
 * current availability under the lock.
 */
export async function updateAssistantDocument(
  id: AssistantDocumentId,
  patch: { title?: string; availability?: AssistantAvailability },
  authorize?: DocumentAuthorizer
): Promise<void> {
  assertDocumentId(id)
  const title = patch.title?.trim()
  if (patch.title !== undefined && !title) throw new DocumentIngestError('A title is required.')
  await db.transaction(async (tx) => {
    await lockDocument(tx, id, authorize)
    await tx
      .update(assistantDocuments)
      .set({
        ...(title ? { title: title.slice(0, 200) } : {}),
        ...(patch.availability
          ? {
              availableToAgent: patch.availability.agent,
              availableToCopilot: patch.availability.copilot,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(assistantDocuments.id, id))
  })
  log.info({ assistant_document_id: id, ...patch.availability }, 'assistant document updated')
}
