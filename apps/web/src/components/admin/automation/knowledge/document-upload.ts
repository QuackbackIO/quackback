/**
 * One knowledge document's upload from the browser: ask the server where the
 * file goes, send the bytes there with progress, and (for a signed upload)
 * confirm it. The server then reads the file in the background, so a
 * finished upload is a row that says Reading until the list says otherwise.
 *
 * Availability is not sent: a new document goes to every assistant the
 * uploader manages, the server's default. Replace file keeps the document's.
 */
import {
  confirmAssistantDocumentUploadFn,
  startAssistantDocumentUploadFn,
} from '@/lib/server/functions/assistant-documents'
import {
  isKnowledgeUploadRefusal,
  type KnowledgeDocumentMimeType,
  type KnowledgeUploadRefusal,
} from '@/lib/shared/assistant/knowledge-documents'
import { sendUploadRequest } from './upload-request'

export interface DocumentUploadInput {
  file: File
  mimeType: KnowledgeDocumentMimeType
  /** Replace this document's file instead of adding a document. */
  replaceId?: string
  onProgress?: (fraction: number) => void
}

/** A refusal keeps the server's words and its code; the screen words the code. */
export type DocumentUploadResult =
  { ok: true } | { ok: false; error: string | null; code: KnowledgeUploadRefusal | null }

function refusal(json: unknown): {
  ok: false
  error: string | null
  code: KnowledgeUploadRefusal | null
} {
  const body = json && typeof json === 'object' ? (json as Record<string, unknown>) : {}
  return {
    ok: false,
    error: typeof body.error === 'string' ? body.error : null,
    code: isKnowledgeUploadRefusal(body.code) ? body.code : null,
  }
}

export async function uploadKnowledgeDocument(
  input: DocumentUploadInput
): Promise<DocumentUploadResult> {
  const { file, mimeType, replaceId, onProgress } = input
  const started = await startAssistantDocumentUploadFn({
    data: { fileName: file.name, mimeType, byteSize: file.size, replaceId },
  })
  if (!started.ok) return { ok: false, error: started.error, code: started.code }

  if (started.mode === 'direct') {
    const params = new URLSearchParams({ fileName: file.name })
    if (replaceId) params.set('replaceId', replaceId)
    const response = await sendUploadRequest({
      method: 'POST',
      url: `${started.uploadUrl}?${params.toString()}`,
      body: file,
      contentType: mimeType,
      onProgress,
    })
    if (response.status < 200 || response.status >= 300) return refusal(response.json)
    return { ok: true }
  }

  const response = await sendUploadRequest({
    method: 'PUT',
    url: started.uploadUrl,
    body: file,
    contentType: mimeType,
    onProgress,
  })
  // Local storage reads the bytes and says why it refused them (not a PDF).
  if (response.status < 200 || response.status >= 300) return refusal(response.json)
  const confirmed = await confirmAssistantDocumentUploadFn({
    data: {
      key: started.key,
      ticket: started.ticket,
      fileName: file.name,
      mimeType,
      replaceId,
    },
  })
  if (!confirmed.ok) return { ok: false, error: confirmed.error, code: confirmed.code }
  return { ok: true }
}
