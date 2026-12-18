/**
 * Attachment refusals for the composer's server functions, returned as values
 * (see `lib/shared/files/attachment-refusal.ts`).
 */
import type { AttachmentRefusal } from '@/lib/shared/files/attachment-refusal'
import { ValidationError } from '@/lib/shared/errors'
import { attachmentErrorReason } from './files.attach'

/** The refusal an error from attaching files stands for, or null for any other error. */
export function attachmentRefusalFrom(error: unknown): AttachmentRefusal | null {
  if (!(error instanceof ValidationError)) return null
  if (error.code === 'FILE_EXPIRED') {
    return { ok: false, code: 'FILE_EXPIRED', message: error.message }
  }
  const reason = attachmentErrorReason(error)
  if (reason === 'too_many') {
    return { ok: false, code: 'TOO_MANY_ATTACHMENTS', message: error.message }
  }
  if (reason === 'invalid') {
    return { ok: false, code: 'ATTACHMENT_INVALID', message: error.message }
  }
  return null
}

/** Runs a write, answering an attachment refusal as a value; any other error is thrown. */
export async function withAttachmentRefusals<T>(
  write: () => Promise<T>
): Promise<T | AttachmentRefusal> {
  try {
    return await write()
  } catch (error) {
    const refusal = attachmentRefusalFrom(error)
    if (refusal) return refusal
    throw error
  }
}

/**
 * Portal and widget: only a signed-in person attaches files. An anonymous
 * visitor may upload for a support thread, but never attaches to a post or a
 * comment. Sending no files, or clearing them, needs no sign-in.
 */
export function signInToAttachRefusal(
  principalType: string,
  attachments: ReadonlyArray<unknown> | null | undefined
): AttachmentRefusal | null {
  if (!attachments?.length || principalType === 'user') return null
  return { ok: false, code: 'ATTACHMENTS_SIGN_IN', message: 'Sign in to attach files' }
}
