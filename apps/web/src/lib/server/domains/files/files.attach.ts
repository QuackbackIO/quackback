/**
 * Files owned by posts and comments.
 *
 * A file is uploaded to the staging prefix (`files/`), where the retention
 * sweep removes whatever nothing takes within a day. A post or comment takes a
 * file in two steps, the way a message does (`resolveAttachments`, then
 * `linkFilesToMessage`):
 *
 *  1. `prepareAttachments`, before the owner's write transaction: read the
 *     rows, check who may attach them, and copy each file's objects to the
 *     owned prefix (`attachments/`). It reads through the shared `db`, so it
 *     must not run inside a transaction (the pool may hold one connection).
 *  2. `attachFilesToPost` / `attachFilesToComment`, inside that transaction:
 *     lock the rows, point them at the copies, and write the owner's
 *     attachment list.
 *
 * A caller wraps the transaction so the copies do not outlive a write that
 * failed:
 *
 *     const prepared = await prepareAttachments(requested, sender, owner)
 *     try {
 *       await db.transaction(async (tx) => {
 *         ...write the post...
 *         await attachFilesToPost(tx, prepared, postId)
 *       })
 *     } catch (err) {
 *       await prepared.discard()
 *       throw err
 *     }
 *
 * `discard()` deletes the copies step 1 made. It does nothing once step 2's
 * transaction has committed, so it is safe in a catch that also sees failures
 * from after the commit.
 *
 * What step 2 does to a row depends on what the row was:
 *
 *  - STAGED (never attached): the SAME row is re-keyed. Its `storage_key` and
 *    preview keys move to the copies and it gains its owner, so the file id
 *    the uploader was given stays the file's id. The staged objects are
 *    deleted once the transaction commits, unless a message already names
 *    the file: a message stores the URL of the object it was sent with, and a
 *    build that does not re-point it would be left with a dead link.
 *  - OWNED BY SOMETHING ELSE (a message, another post or comment): a NEW row
 *    is inserted for the copies. The original is untouched; a message re-signs
 *    the URL it stored, so its object must stay where it is. Only the file's
 *    uploader may do this: the copy is as readable as its new owner, and
 *    whoever may attach any file has not been checked against the place the
 *    file is in (see `copyFilesOwnedElsewhere`).
 *  - ALREADY ON THIS OWNER: passed through untouched, whoever sends it.
 *
 * The set sent replaces the owner's set: a file the owner had that is not in
 * it loses its owner in the same transaction, and the retention sweep's
 * orphan phase removes it.
 *
 * Why a separate prefix: a build from before posts could own files sweeps
 * every `files/` row no message carries. It selects and deletes by that
 * prefix, so after a rollback it never sees a row kept here.
 *
 * Crash safety: objects are copied before any row names them, and deleted only
 * after no row does. A crash between the two steps, or a failed delete,
 * leaves objects nothing references (storage cost), never a row whose object
 * is gone.
 */
import { isValidTypeId, type FileId, type PostCommentId, type PostId } from '@quackback/ids'
import {
  db,
  files,
  posts,
  postComments,
  eq,
  and,
  inArray,
  isNull,
  notInArray,
  type Transaction,
} from '@/lib/server/db'
import type { ConversationAttachment, FilePreviewMeta, FileRecord } from '@/lib/server/db'
import {
  copyObject,
  deleteObject,
  generateStorageKey,
  StorageObjectMissingError,
} from '@/lib/server/storage/s3'
import {
  familyFor,
  isPipelineStorageKey,
  MAX_OWNER_ATTACHMENTS,
  OWNED_FILES_PREFIX,
} from '@/lib/shared/files/file-types'
import { afterCommit } from '@/lib/server/workspaces/after-commit'
import { ValidationError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { fileExpiredError, withFilePreview, type AttachmentSender } from './files.service'
import { fileIdsNamedByMessages } from './files.retention'

const log = logger.child({ component: 'files' })

export { MAX_OWNER_ATTACHMENTS }

export interface PrepareAttachmentsOptions {
  /**
   * Copy files that a message, another post or another comment owns, whoever
   * uploaded them. Only for a caller that has itself checked the sender may
   * read every such file where it is now (turning a conversation into a post).
   * Never set it from a request that names file ids freely, such as the API.
   */
  copyFilesOwnedElsewhere?: boolean
}

/** The post or comment a set of files belongs to. Exactly one. */
export type AttachmentOwner = { postId: PostId } | { commentId: PostCommentId }

const META_KEY_FIELDS = ['thumbKey', 'renditionKey'] as const

interface Taken {
  fileId: FileId
  /** Staged rows are re-keyed; rows something else owns are copied into a new row. */
  mode: 'rekey' | 'copy'
  /** The row as it was read. */
  source: FileRecord
  /** Where each object the row named was copied to: old key -> new key. */
  moved: Map<string, string>
}

/**
 * The outcome of `prepareAttachments`: which of the requested files the owner
 * already has, and which were copied and wait for the owner's transaction.
 * Opaque to callers.
 */
export interface PreparedAttachments {
  /** Requested file ids, in order, without repeats. */
  readonly order: readonly FileId[]
  /** @internal */
  readonly taken: ReadonlyMap<string, Taken>
  /**
   * Delete the copies made for this set. Call it when the owner's write
   * transaction did not commit. Does nothing after a commit, or a second time.
   */
  discard(): Promise<void>
  /** @internal The owner's transaction committed: rows name the copies now. */
  committed(): void
}

function preparedSet(
  order: FileId[],
  taken: Map<string, Taken>,
  made: readonly string[]
): PreparedAttachments {
  // Whether the copies are spoken for: named by committed rows, or already deleted.
  let settled = false
  return {
    order,
    taken,
    async discard() {
      if (settled) return
      settled = true
      await deleteObjectsBestEffort([...made], 'copies for an attach that did not commit')
    },
    committed() {
      settled = true
    },
  }
}

/**
 * Why `prepareAttachments` refused a set, beside its `VALIDATION_ERROR` code
 * (which the public API keeps): a composer words each reason its own way.
 */
export type AttachmentErrorReason = 'invalid' | 'too_many'

function attachmentError(reason: AttachmentErrorReason, message: string): ValidationError {
  return Object.assign(new ValidationError('VALIDATION_ERROR', message), {
    attachmentReason: reason,
  })
}

/** The reason an error from `prepareAttachments` gives, if it is one of its own. */
export function attachmentErrorReason(error: unknown): AttachmentErrorReason | null {
  if (!(error instanceof ValidationError)) return null
  const reason = (error as { attachmentReason?: unknown }).attachmentReason
  return reason === 'invalid' || reason === 'too_many' ? reason : null
}

/** The refusal any file a sender may not attach gets, whatever the reason. */
export function invalidAttachment(): ValidationError {
  return attachmentError('invalid', 'Invalid attachment')
}

/** The refusal a set over `MAX_OWNER_ATTACHMENTS` gets. */
export function tooManyAttachments(): ValidationError {
  return attachmentError('too_many', `Too many attachments (max ${MAX_OWNER_ATTACHMENTS})`)
}

/** The file changed hands between the two steps; sending the request again resolves it. */
function attachmentChanged(): ValidationError {
  return attachmentError('invalid', 'This file was attached somewhere else just now. Try again.')
}

function ownerOf(row: Pick<FileRecord, 'postId' | 'commentId'>, owner: AttachmentOwner): boolean {
  return 'postId' in owner ? row.postId === owner.postId : row.commentId === owner.commentId
}

function isStaged(row: FileRecord): boolean {
  return !row.attachedAt && !row.messageId && !row.postId && !row.commentId
}

/**
 * Whether a sender may take a file into something new: their own upload, or,
 * for a sender who may attach any file, a staged one. A file on a message,
 * another post or a comment is as private as that place is, and being allowed
 * to attach any file says nothing about being allowed to read it there.
 */
export function senderMayUseFile(row: FileRecord, sender: AttachmentSender): boolean {
  // A sender with no identity owns no upload, including one whose uploader
  // was never recorded.
  const ownUpload = !!sender.principalId && row.uploadedById === sender.principalId
  return ownUpload || (isStaged(row) && sender.canAttachAnyFile)
}

/**
 * Where a derived object goes when its original moves to `toKey`. The preview
 * job writes `<storage key>.<suffix>`, and the copy keeps that suffix.
 */
function derivedKeyFor(key: string, fromKey: string, toKey: string, field: string): string {
  return key.startsWith(`${fromKey}.`)
    ? `${toKey}${key.slice(fromKey.length)}`
    : `${toKey}.${field}`
}

/** A row's preview data with each object key it names replaced by that object's copy. */
function movedMeta(meta: FilePreviewMeta | null, moved: Map<string, string>): FilePreviewMeta {
  const next: FilePreviewMeta = { ...meta }
  for (const field of META_KEY_FIELDS) {
    const key = next[field]
    // A key written after the copy (the preview job finishing in between)
    // stays where it is: the object exists and the row still names it.
    if (key && moved.has(key)) next[field] = moved.get(key)!
  }
  return next
}

async function deleteObjectsBestEffort(keys: string[], reason: string): Promise<void> {
  const results = await Promise.allSettled(keys.map((key) => deleteObject(key)))
  const failed = results.filter((r) => r.status === 'rejected').length
  if (failed > 0) log.warn({ failed, total: keys.length, reason }, 'file objects left behind')
}

/** Copy a file's object, and the derived objects its preview names, to the owned prefix. */
async function copyToOwnedPrefix(row: FileRecord, made: string[]): Promise<Map<string, string>> {
  const toKey = generateStorageKey(OWNED_FILES_PREFIX, row.name)
  const moved = new Map<string, string>([[row.storageKey, toKey]])
  for (const field of META_KEY_FIELDS) {
    const key = row.meta?.[field]
    if (key) moved.set(key, derivedKeyFor(key, row.storageKey, toKey, field))
  }
  const copies = await Promise.allSettled(
    [...moved].map(async ([from, to]) => {
      await copyObject(from, to)
      made.push(to)
    })
  )
  // Cleanup needs the complete list, including copies that finished after a failure.
  const failed = copies.find((copy) => copy.status === 'rejected')
  if (failed) throw failed.reason
  return moved
}

/** File families the workspace's hold on images covers: pictures and videos alike. */
const HELD_MEDIA_FAMILIES = ['image', 'video'] as const

/**
 * Whether any of the files a submission names is an image or a video, for the
 * workspace's hold on images. One read and no copy, so it can run before the
 * decision to hold; a file that does not exist or may not be attached counts
 * for nothing here and is refused by `prepareAttachments`.
 */
export async function namesHeldMediaFile(
  requested: ReadonlyArray<{ fileId: string }> | null | undefined
): Promise<boolean> {
  const ids = (requested ?? [])
    .map((entry) => entry?.fileId)
    .filter((id): id is FileId => typeof id === 'string' && isValidTypeId(id, 'file'))
  if (ids.length === 0) return false
  const [media] = await db
    .select({ id: files.id })
    .from(files)
    .where(and(inArray(files.id, ids), inArray(files.family, [...HELD_MEDIA_FAMILIES])))
    .limit(1)
  return !!media
}

/** Whether a stored attachment list carries an image or a video. */
export function carriesHeldMediaFile(
  stored: readonly ConversationAttachment[] | null | undefined
): boolean {
  return (stored ?? []).some((a) =>
    (HELD_MEDIA_FAMILIES as readonly string[]).includes(
      a.family ?? familyFor(a.name, a.contentType)
    )
  )
}

/**
 * Step 1, before the owner's write transaction: check the requested files and
 * copy the ones the owner does not have yet.
 *
 * `owner` is the post or comment when it already exists (an update), so files
 * it already carries pass through; they are not checked against the sender,
 * who may be a different editor than the one who attached them. Every other
 * file must be the sender's own upload, with one exception: a sender who may
 * attach any file may take a staged file someone else uploaded. A file
 * something else owns is never covered by that: see `copyFilesOwnedElsewhere`.
 * Pass null only when the owner is being created in the same transaction.
 */
export async function prepareAttachments(
  requested: ReadonlyArray<{ fileId: string }> | null | undefined,
  sender: AttachmentSender,
  owner: AttachmentOwner | null,
  options: PrepareAttachmentsOptions = {}
): Promise<PreparedAttachments> {
  const raw = requested ?? []
  if (raw.length > MAX_OWNER_ATTACHMENTS) throw tooManyAttachments()
  const order: FileId[] = []
  for (const entry of raw) {
    const id = entry?.fileId
    if (typeof id !== 'string' || !isValidTypeId(id, 'file')) throw invalidAttachment()
    if (!order.includes(id as FileId)) order.push(id as FileId)
  }
  if (order.length === 0) return preparedSet(order, new Map(), [])

  const rows = await db.select().from(files).where(inArray(files.id, order))
  const byId = new Map(rows.map((r) => [r.id as string, r]))

  const toTake: FileRecord[] = []
  for (const id of order) {
    const row = byId.get(id)
    if (!row) throw invalidAttachment()
    if (owner && ownerOf(row, owner) && !row.deletedAt) continue
    // A refusal is the answer an unknown id gets, whatever state the file is in.
    const allowed =
      senderMayUseFile(row, sender) || (!isStaged(row) && !!options.copyFilesOwnedElsewhere)
    if (!allowed) throw invalidAttachment()
    // Only the sender who may attach it learns that it is gone.
    if (row.deletedAt) throw fileExpiredError()
    toTake.push(row)
  }

  const taken = new Map<string, Taken>()
  const made: string[] = []
  try {
    for (const row of toTake) {
      const moved = await copyToOwnedPrefix(row, made)
      taken.set(row.id, {
        fileId: row.id,
        mode: isStaged(row) ? 'rekey' : 'copy',
        source: row,
        moved,
      })
    }
  } catch (err) {
    await deleteObjectsBestEffort(made, 'attach failed while copying')
    // The sweep removed the object between the read and the copy.
    if (err instanceof StorageObjectMissingError) throw fileExpiredError()
    throw err
  }
  return preparedSet(order, taken, made)
}

/**
 * Delete the staged objects of files that were re-keyed, once nothing names
 * them. A file some message names keeps its staged objects.
 */
async function deleteStagedObjects(staleKeys: Map<FileId, string[]>): Promise<void> {
  try {
    const named = await fileIdsNamedByMessages([...staleKeys.keys()])
    const keys = [...staleKeys].filter(([id]) => !named.has(id)).flatMap(([, fileKeys]) => fileKeys)
    await deleteObjectsBestEffort(keys, 'staged objects after a re-key')
  } catch (err) {
    log.warn({ err }, 'staged objects left behind after a re-key')
  }
}

/** What a post or comment stores for a file it owns. */
function ownedAttachment(row: FileRecord): ConversationAttachment {
  // No URL: a storage link is a capability, and a post is read by people the
  // file's uploader never met. The read path mints a link per request, after
  // checking the reader may see the owner.
  return withFilePreview(
    { url: '', name: row.name, contentType: row.contentType, size: row.size, fileId: row.id },
    row.family,
    row.meta ?? {}
  )
}

/**
 * Step 2, inside the owner's write transaction: make `prepared` the owner's
 * whole set of files. The owner row must already exist. A refusal here
 * deletes the copies step 1 made.
 */
async function attachFilesToOwner(
  executor: Transaction,
  prepared: PreparedAttachments,
  owner: AttachmentOwner
): Promise<ConversationAttachment[]> {
  try {
    return await writeOwnerFiles(executor, prepared, owner)
  } catch (err) {
    await prepared.discard()
    throw err
  }
}

async function writeOwnerFiles(
  executor: Transaction,
  prepared: PreparedAttachments,
  owner: AttachmentOwner
): Promise<ConversationAttachment[]> {
  const ownerColumns = 'postId' in owner ? { postId: owner.postId } : { commentId: owner.commentId }
  const ownedByOwner =
    'postId' in owner ? eq(files.postId, owner.postId) : eq(files.commentId, owner.commentId)

  // The owner row first: two edits of one post or comment take turns.
  const [ownerRow] =
    'postId' in owner
      ? await executor
          .select({ id: posts.id })
          .from(posts)
          .where(eq(posts.id, owner.postId))
          .for('no key update')
      : await executor
          .select({ id: postComments.id })
          .from(postComments)
          .where(eq(postComments.id, owner.commentId))
          .for('no key update')
  if (!ownerRow) throw new ValidationError('VALIDATION_ERROR', 'Invalid attachment owner')

  // Every row is read again under a lock. The retention sweep claims a file
  // with an UPDATE on the same row, so either it claimed the file before this
  // read (and the attach fails with FILE_EXPIRED) or it waits for this
  // transaction and finds the file owned.
  const locked = prepared.order.length
    ? await executor
        .select()
        .from(files)
        .where(inArray(files.id, [...prepared.order]))
        .for('no key update')
    : []
  const current = new Map(locked.map((r) => [r.id as string, r]))

  const keep: FileId[] = []
  for (const id of prepared.order) {
    const row = current.get(id)
    if (!row || row.deletedAt) throw fileExpiredError()
    const take = prepared.taken.get(id)
    if (!take) {
      // Passed through as the owner's own; a concurrent edit may have dropped it.
      if (!ownerOf(row, owner)) throw attachmentChanged()
      keep.push(id)
    } else if (take.mode === 'rekey') {
      if (!isStaged(row) || row.storageKey !== take.source.storageKey) throw attachmentChanged()
    }
  }

  // Dropped: what the owner had that the new set does not name.
  await executor
    .update(files)
    .set('postId' in owner ? { postId: null } : { commentId: null })
    .where(and(ownedByOwner, keep.length ? notInArray(files.id, keep) : undefined))

  const now = new Date()
  const staleKeys = new Map<FileId, string[]>()
  const result = new Map<string, FileRecord>()
  for (const id of prepared.order) {
    const take = prepared.taken.get(id)
    if (!take) {
      result.set(id, current.get(id)!)
      continue
    }
    const newKey = take.moved.get(take.source.storageKey)!
    if (take.mode === 'rekey') {
      const [row] = await executor
        .update(files)
        .set({
          storageKey: newKey,
          meta: movedMeta(current.get(id)!.meta, take.moved),
          attachedAt: now,
          ...ownerColumns,
        })
        .where(and(eq(files.id, id), isNull(files.deletedAt)))
        .returning()
      result.set(id, row!)
      // Only objects the pipeline stored are this code's to delete.
      staleKeys.set(id, [...take.moved.keys()].filter(isPipelineStorageKey))
      continue
    }
    const source = current.get(id)!
    const [row] = await executor
      .insert(files)
      .values({
        storageKey: newKey,
        name: source.name,
        contentType: source.contentType,
        declaredType: source.declaredType,
        family: source.family,
        size: source.size,
        sha256: source.sha256,
        source: source.source,
        uploadedById: source.uploadedById,
        attachedAt: now,
        // Preview data read with the keys that were copied; anything derived
        // since is derived again for the copy.
        previewStatus: take.source.previewStatus,
        meta: movedMeta(take.source.meta, take.moved),
        textExcerpt: take.source.textExcerpt,
        ...ownerColumns,
      })
      .returning()
    result.set(id, row!)
    if (row!.previewStatus === 'pending') {
      // On the owner's transaction: the job cannot run before the row exists.
      const { enqueueJob } = await import('@/lib/server/jobs/job-queue')
      await enqueueJob({
        queue: 'file-preview',
        payload: { fileId: row!.id },
        dedupeKey: row!.id,
        maxAttempts: 2,
        executor,
      })
    }
  }

  const snapshots = prepared.order.map((id) => ownedAttachment(result.get(id)!))
  const attachments = snapshots.length > 0 ? snapshots : null
  if ('postId' in owner) {
    await executor.update(posts).set({ attachments }).where(eq(posts.id, owner.postId))
  } else {
    await executor
      .update(postComments)
      .set({ attachments })
      .where(eq(postComments.id, owner.commentId))
  }

  // Once the transaction commits, rows name the copies: `discard()` must not
  // touch them. Then the staged objects go. A rollback runs neither.
  await afterCommit(async () => {
    prepared.committed()
    if (staleKeys.size > 0) await deleteStagedObjects(staleKeys)
  })
  return snapshots
}

/**
 * Make `prepared` the post's whole set of files, in the post's write
 * transaction, and write `posts.attachments`. Returns what was written.
 */
export function attachFilesToPost(
  executor: Transaction,
  prepared: PreparedAttachments,
  postId: PostId
): Promise<ConversationAttachment[]> {
  return attachFilesToOwner(executor, prepared, { postId })
}

/**
 * Make `prepared` the comment's whole set of files, in the comment's write
 * transaction, and write `post_comments.attachments`. Returns what was written.
 */
export function attachFilesToComment(
  executor: Transaction,
  prepared: PreparedAttachments,
  commentId: PostCommentId
): Promise<ConversationAttachment[]> {
  return attachFilesToOwner(executor, prepared, { commentId })
}
