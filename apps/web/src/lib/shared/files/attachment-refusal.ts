/**
 * Why a post or comment write would not take the files it was sent, returned
 * by the server function as a value so the composer can say so under the
 * files, in the reader's language.
 *
 * - `FILE_EXPIRED`: a file was removed before it was attached (staged too
 *   long, or removed by the person). Attach it again.
 * - `ATTACHMENT_INVALID`: a file is not one this person may attach, or it was
 *   attached somewhere else at the same moment.
 * - `TOO_MANY_ATTACHMENTS`: over the cap.
 * - `ATTACHMENTS_SIGN_IN`: only a signed-in person may attach files.
 */
export const ATTACHMENT_REFUSAL_CODES = [
  'FILE_EXPIRED',
  'ATTACHMENT_INVALID',
  'TOO_MANY_ATTACHMENTS',
  'ATTACHMENTS_SIGN_IN',
] as const

export type AttachmentRefusalCode = (typeof ATTACHMENT_REFUSAL_CODES)[number]

export interface AttachmentRefusal {
  ok: false
  code: AttachmentRefusalCode
  /** The server's English sentence, for logs and an unknown code. */
  message: string
}

export function isAttachmentRefusal(value: unknown): value is AttachmentRefusal {
  if (!value || typeof value !== 'object') return false
  const v = value as { ok?: unknown; code?: unknown }
  return (
    v.ok === false &&
    typeof v.code === 'string' &&
    (ATTACHMENT_REFUSAL_CODES as readonly string[]).includes(v.code)
  )
}

/**
 * A refusal as a thrown error, for a mutation: its rollback and `onError` run
 * as for any other failure, and the composer reads `code`.
 */
export class AttachmentRefusalError extends Error {
  readonly code: AttachmentRefusalCode
  constructor(refusal: AttachmentRefusal) {
    super(refusal.message)
    this.name = 'AttachmentRefusalError'
    this.code = refusal.code
  }
}

/** The result, or the refusal thrown as an `AttachmentRefusalError`. */
export function throwIfAttachmentRefusal<T>(result: T | AttachmentRefusal): T {
  if (isAttachmentRefusal(result)) throw new AttachmentRefusalError(result)
  return result
}

/** The refusal code an error carries, when it is an attachment refusal. */
export function attachmentRefusalCodeOf(error: unknown): AttachmentRefusalCode | null {
  if (!error || typeof error !== 'object') return null
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' && (ATTACHMENT_REFUSAL_CODES as readonly string[]).includes(code)
    ? (code as AttachmentRefusalCode)
    : null
}
