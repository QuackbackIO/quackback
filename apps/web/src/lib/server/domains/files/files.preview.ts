/**
 * The `file-preview` job: derive what a file's card and viewer can show
 * without opening it (counts, a thumbnail, the first rows or lines, a text
 * excerpt), write it to the `files` row, and copy it onto the message, post or
 * comment the file was attached to.
 *
 * Every file it reads came from a stranger. The bytes are read with the
 * file's own size cap, each deriver holds its own budgets, and the whole run
 * has a time budget. The derivers that parse bytes run on a worker thread
 * (`preview/sandbox.ts`) that is terminated when the budget runs out, so no
 * parser call holds the thread serving requests or outlives the budget; only
 * the media walk, a few bounded ranged reads of box headers, runs here. A
 * file that cannot be read is recorded as 'failed' and the job succeeds;
 * only a fault in storage, the database or a missing parser throws, so the
 * queue retries.
 */
import type { FileId, PostCommentId, PostId } from '@quackback/ids'
import {
  db,
  files,
  conversationMessages,
  posts,
  postComments,
  eq,
  and,
  isNull,
  type ConversationMessage,
  type FileRecord,
  type FilePreviewMeta,
  type Transaction,
} from '@/lib/server/db'
import { getS3Object, uploadObject } from '@/lib/server/storage/s3'
import { maxBytesForFamily, type FileFamily } from '@/lib/shared/files/file-types'
import { logger } from '@/lib/server/logger'
import {
  Deadline,
  NOTHING_TO_DERIVE,
  PreviewDependencyError,
  PreviewRefusedError,
  type PreviewResult,
} from './preview/result'
import { previewKind } from './preview/kind'
import { deriveMediaPreview } from './preview/media'
import { deriveInWorker } from './preview/sandbox'
import { withFilePreview } from './files.service'

export const FILE_PREVIEW_QUEUE = 'file-preview'

const log = logger.child({ component: 'file-preview' })

/** Wall-clock budget for one file: reading it, then the worker that parses it. */
const PREVIEW_BUDGET_MS = 60_000

export type PreviewOutcome = 'skipped' | 'ready' | 'none' | 'failed'

/** Storage could not be read: retry, the file is not at fault. */
class StorageReadError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('Stored file could not be read', options)
    this.name = 'StorageReadError'
  }
}

/** The stored object is bigger than its row's cap allows. */
class OverBudgetError extends Error {
  constructor() {
    super('Stored file is over its size cap')
    this.name = 'OverBudgetError'
  }
}

/**
 * Read an object, or a range of it, refusing more than `maxBytes`. A storage
 * that ignores the range would hand back the wrong bytes, so a ranged read
 * that does not come back as that range is a storage fault.
 */
async function readObject(
  key: string,
  maxBytes: number,
  range?: { offset: number; length: number }
): Promise<Uint8Array> {
  if (range && range.length <= 0) return new Uint8Array(0)
  let object: Awaited<ReturnType<typeof getS3Object>>
  try {
    object = await getS3Object(
      key,
      range ? `bytes=${range.offset}-${range.offset + range.length - 1}` : undefined
    )
  } catch (err) {
    throw new StorageReadError({ cause: err })
  }
  if (range && range.offset > 0 && !object.contentRange?.startsWith(`bytes ${range.offset}-`)) {
    await object.body.cancel().catch(() => {})
    throw new StorageReadError()
  }

  const reader = object.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new OverBudgetError()
      }
      chunks.push(value)
    }
  } catch (err) {
    if (err instanceof OverBudgetError) throw err
    throw new StorageReadError({ cause: err })
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

async function derive(file: FileRecord, deadline: Deadline): Promise<PreviewResult> {
  const family = file.family as FileFamily
  const kind = previewKind(family, file.contentType)
  if (!kind) return NOTHING_TO_DERIVE
  const cap = maxBytesForFamily(family)
  if (kind === 'media') {
    const size = Math.min(file.size, cap)
    return deriveMediaPreview((offset, length) => {
      const clamped = Math.max(0, Math.min(length, size - offset))
      return readObject(file.storageKey, clamped, { offset, length: clamped })
    }, size)
  }
  const bytes = await readObject(file.storageKey, cap)
  deadline.check()
  return deriveInWorker({ kind, bytes, contentType: file.contentType, deadlineAt: deadline.at })
}

function isInfrastructureFault(err: unknown): boolean {
  return err instanceof StorageReadError || err instanceof PreviewDependencyError
}

type FileOwner = { postId: PostId } | { commentId: PostCommentId }

/** Lock a post or comment row and read the attachments it stores. */
async function lockOwnerAttachments(tx: Transaction, owner: FileOwner) {
  const [row] =
    'postId' in owner
      ? await tx
          .select({ attachments: posts.attachments })
          .from(posts)
          .where(eq(posts.id, owner.postId))
          .for('no key update')
      : await tx
          .select({ attachments: postComments.attachments })
          .from(postComments)
          .where(eq(postComments.id, owner.commentId))
          .for('no key update')
  return row ?? null
}

function ownerOfFile(row: { postId: PostId | null; commentId: PostCommentId | null }) {
  if (row.postId) return { postId: row.postId }
  if (row.commentId) return { commentId: row.commentId }
  return null
}

/** Put a file's preview on the attachment its post or comment stores for it. */
async function patchOwnerAttachments(
  tx: Transaction,
  owner: FileOwner,
  file: FileRecord,
  meta: FilePreviewMeta
): Promise<void> {
  const row = await lockOwnerAttachments(tx, owner)
  if (!row?.attachments?.some((a) => a.fileId === file.id)) return
  const attachments = row.attachments.map((a) =>
    a.fileId === file.id ? withFilePreview(a, file.family, meta) : a
  )
  if ('postId' in owner) {
    await tx.update(posts).set({ attachments }).where(eq(posts.id, owner.postId))
  } else {
    await tx.update(postComments).set({ attachments }).where(eq(postComments.id, owner.commentId))
  }
}

/**
 * Write the outcome to the row and, when the file is already on a message,
 * post or comment, the preview onto that owner's attachment, in one
 * transaction. Returns the patched message, if any.
 */
async function writeOutcome(
  file: FileRecord,
  status: 'ready' | 'none' | 'failed',
  meta: FilePreviewMeta,
  excerpt: string | undefined
): Promise<ConversationMessage | null> {
  return db.transaction(async (tx) => {
    // An edit of a post or comment locks the owner row, then its files
    // (`files.attach.ts`). Take the locks in the same order, so the two wait
    // for each other rather than deadlock.
    const [before] = await tx
      .select({ postId: files.postId, commentId: files.commentId })
      .from(files)
      .where(eq(files.id, file.id))
    const ownerBefore = before ? ownerOfFile(before) : null
    if (status === 'ready' && ownerBefore) await lockOwnerAttachments(tx, ownerBefore)

    const [updated] = await tx
      .update(files)
      .set({
        previewStatus: status,
        ...(status === 'ready' ? { meta, ...(excerpt ? { textExcerpt: excerpt } : {}) } : {}),
      })
      .where(and(eq(files.id, file.id), isNull(files.deletedAt)))
      .returning({
        messageId: files.messageId,
        postId: files.postId,
        commentId: files.commentId,
      })
    // A file not sent yet has nothing to patch: sending copies the row's meta.
    if (status !== 'ready' || !updated) return null
    const owner = ownerOfFile(updated)
    if (owner) await patchOwnerAttachments(tx, owner, file, meta)
    if (!updated.messageId) return null

    const [message] = await tx
      .select({ id: conversationMessages.id, attachments: conversationMessages.attachments })
      .from(conversationMessages)
      .where(eq(conversationMessages.id, updated.messageId))
      .for('update')
    if (!message?.attachments?.some((a) => a.fileId === file.id)) return null

    const attachments = message.attachments.map((a) =>
      a.fileId === file.id ? withFilePreview(a, file.family, meta) : a
    )
    const [patched] = await tx
      .update(conversationMessages)
      .set({ attachments })
      .where(eq(conversationMessages.id, message.id))
      .returning()
    return patched ?? null
  })
}

/** Derive and store one file's preview. Throws only for faults worth retrying. */
export async function generateFilePreview(
  fileId: FileId,
  options: {
    budgetMs?: number
    /** Told about the message whose attachment now carries the preview. */
    onMessagePatched?: (message: ConversationMessage) => Promise<void>
  } = {}
): Promise<PreviewOutcome> {
  const [file] = await db.select().from(files).where(eq(files.id, fileId)).limit(1)
  if (!file || file.deletedAt || file.previewStatus === 'ready') return 'skipped'

  const started = Date.now()
  const deadline = new Deadline(options.budgetMs ?? PREVIEW_BUDGET_MS)
  let result: PreviewResult | null = null
  let reason: string | undefined
  try {
    result = await derive(file, deadline)
  } catch (err) {
    if (isInfrastructureFault(err)) throw err
    // The name (or a refusal's code) says which check refused the file;
    // messages can quote its bytes.
    reason =
      err instanceof PreviewRefusedError ? err.reason : err instanceof Error ? err.name : 'unknown'
  }

  let meta: FilePreviewMeta = file.meta ?? {}
  if (result?.status === 'ready') {
    meta = { ...meta, ...result.meta }
    for (const object of result.derived ?? []) {
      const key = `${file.storageKey}.${object.suffix}`
      await uploadObject(key, object.bytes, object.contentType)
      meta[object.field] = key
    }
  }
  const outcome = result ? result.status : 'failed'
  const patched = await writeOutcome(file, outcome, meta, result?.excerpt)

  if (patched && options.onMessagePatched) {
    try {
      await options.onMessagePatched(patched)
    } catch (err) {
      // Open threads miss the live update and show the preview on reload.
      log.warn({ err, fileId }, 'file preview update not published')
    }
  }

  log.info(
    { fileId, family: file.family, outcome, durationMs: Date.now() - started, reason },
    'file preview'
  )
  return outcome
}

/** A file whose preview attempts are spent stops waiting for one. */
export async function markFilePreviewFailed(fileId: FileId): Promise<void> {
  await db
    .update(files)
    .set({ previewStatus: 'failed' })
    .where(and(eq(files.id, fileId), eq(files.previewStatus, 'pending')))
}
