/**
 * Knowledge documents: the limits and words shared by the upload server fns,
 * the direct upload route, the ingest job and the settings page.
 */

export const PDF_MIME_TYPE = 'application/pdf'
export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export const KNOWLEDGE_DOCUMENT_MIME_TYPES = [PDF_MIME_TYPE, DOCX_MIME_TYPE] as const
export type KnowledgeDocumentMimeType = (typeof KNOWLEDGE_DOCUMENT_MIME_TYPES)[number]

export function isKnowledgeDocumentMimeType(value: string): value is KnowledgeDocumentMimeType {
  return (KNOWLEDGE_DOCUMENT_MIME_TYPES as readonly string[]).includes(value)
}

/** What the first bytes say a file is, or null when it is neither a PDF nor a zip (.docx). */
export function sniffDocumentType(bytes: Uint8Array): KnowledgeDocumentMimeType | null {
  // PDF readers accept the header anywhere in the first kilobyte.
  const end = Math.min(bytes.byteLength, 1024) - 5
  for (let i = 0; i <= end; i++) {
    if (
      bytes[i] === 0x25 && // %
      bytes[i + 1] === 0x50 && // P
      bytes[i + 2] === 0x44 && // D
      bytes[i + 3] === 0x46 && // F
      bytes[i + 4] === 0x2d // -
    ) {
      return PDF_MIME_TYPE
    }
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return DOCX_MIME_TYPE
  }
  return null
}

/** Storage prefix of uploaded originals; the proxy PUT route accepts documents only here. */
export const KNOWLEDGE_DOCUMENT_STORAGE_PREFIX = 'assistant-documents'

/**
 * Largest file one upload may carry. A PDF is parsed on a worker thread with
 * a capped heap that is terminated at the read budget (see the ingest job),
 * and the job runs one file at a time.
 */
export const KNOWLEDGE_DOCUMENT_MAX_BYTES = 50 * 1024 * 1024

/** Where a browser POSTs a file when object storage is not configured. */
export const KNOWLEDGE_DOCUMENT_DIRECT_UPLOAD_PATH = '/api/admin/assistant/documents/upload'

export type KnowledgeDocumentStatus = 'processing' | 'ready' | 'failed'

export type KnowledgeDocumentFailureReason =
  | 'no_text'
  | 'password_protected'
  | 'too_large'
  | 'unsupported_type'
  | 'unreadable'
  | 'upload_incomplete'

/**
 * What a failed document's row says, in English. The settings page shows
 * these through its locale files; this is the source text.
 */
export const KNOWLEDGE_DOCUMENT_FAILURE_MESSAGES: Record<KnowledgeDocumentFailureReason, string> = {
  no_text: 'No text to read',
  password_protected: 'Password-protected PDF',
  too_large: 'File is too large',
  unsupported_type: 'Not a PDF or Word file',
  unreadable: "Couldn't read this file",
  upload_incomplete: "Upload didn't finish",
}

/**
 * Why the server refused an upload, as a code the uploader's screen words in
 * its own language: a wrong type, a file over the limit, an empty file, a
 * document gone or not theirs to change, or an upload that did not finish
 * (the one a Retry can fix).
 */
export const KNOWLEDGE_UPLOAD_REFUSALS = [
  'unsupported_type',
  'too_large',
  'empty',
  'document_gone',
  'access_denied',
  'upload_incomplete',
] as const

export type KnowledgeUploadRefusal = (typeof KNOWLEDGE_UPLOAD_REFUSALS)[number]

export function isKnowledgeUploadRefusal(value: unknown): value is KnowledgeUploadRefusal {
  return (KNOWLEDGE_UPLOAD_REFUSALS as readonly unknown[]).includes(value)
}

/** A document still `processing` this long after its upload is reported as failed. */
export const KNOWLEDGE_DOCUMENT_STALE_PROCESSING_MS = 30 * 60 * 1000
