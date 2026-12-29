/**
 * Files attached to conversation and ticket messages. Posts and comments take
 * files through `files.attach.ts`.
 *
 * Every entry point (the agent composer, the widget, the portal, inbound email
 * and the public API) stores bytes through `storeFile`, which decides the type
 * from the bytes, applies the policy of its source and the size cap, writes the object
 * and a `files` row, and queues the preview job. A message then attaches files
 * by id through `resolveAttachments`, which takes type, size and URL from the
 * row rather than from the request.
 */
import { createHash } from 'node:crypto'
import { isValidTypeId, type FileId, type PrincipalId } from '@quackback/ids'
import {
  db,
  files,
  principal,
  conversationMessages,
  eq,
  and,
  inArray,
  isNull,
  sql,
  type Transaction,
} from '@/lib/server/db'
import type { ConversationAttachment, FilePreviewMeta, FileRecord } from '@/lib/server/db'
import { sniffFile, isRefusedFromCustomer } from '@/lib/server/content/file-sniff'
import { generateStorageKey, uploadObject, getPublicUrlOrNull } from '@/lib/server/storage/s3'
import { isTrustedAttachmentUrl, namesPipelineFile } from '@/lib/server/storage/trusted-url'
import { storedAssetKeyFromSrc, toUserContentUrl } from '@/lib/server/storage/asset-url'
import {
  familyFor,
  maxBytesForFamily,
  formatBytes,
  PIPELINE_FILES_PREFIX,
  isBlockedExtension,
  savedNameFor,
  storedFileName,
  typeForExtension,
  type FileFamily,
} from '@/lib/shared/files/file-types'
import { stripInvisible } from '@/lib/shared/files/file-name'
import { MAX_CONVERSATION_ATTACHMENTS, type UploadedFile } from '@/lib/shared/conversation/types'
import { ValidationError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'files' })

/**
 * Object-storage prefix for every file stored through the pipeline. Private.
 * Alias for `PIPELINE_FILES_PREFIX` (`lib/shared/files/file-types.ts`), kept so
 * `files.retention.ts` and its tests need not name the shared module.
 */
export const FILES_PREFIX = PIPELINE_FILES_PREFIX

export type FileSource = 'agent' | 'visitor' | 'portal' | 'email' | 'api'

/**
 * The sources a customer's file arrives by. Whoever the customer is, signed in
 * or anonymous, these refuse executables, scripts, shortcuts and packages
 * (`isRefusedFromCustomer`). The others are a team member's composer and an
 * API key, which may store any type.
 */
const CUSTOMER_SOURCES: ReadonlySet<FileSource> = new Set(['visitor', 'portal', 'email'])

export type FileRejection = 'empty' | 'too_large' | 'blocked'

/** A file the pipeline will not store. `message` is safe to show the sender. */
export class FileRejectedError extends Error {
  readonly statusCode = 400
  constructor(
    readonly reason: FileRejection,
    message: string
  ) {
    super(message)
    this.name = 'FileRejectedError'
  }
}

export interface StoreFileInput {
  bytes: Uint8Array
  name: string
  declaredType?: string | null
  source: FileSource
  uploadedById?: PrincipalId | null
  /** Only an email reply can recheck the sender after a merge during upload. */
  pendingEmailFiles?: FileId[]
  /**
   * The bytes are UTF-8 text this server wrote out itself (an email's body
   * kept as a file), so they are stored as plain text whatever they begin
   * with: a body that opens with "#!" or "MZ" is still a body, and reading its
   * first bytes as a program's would refuse the one copy of the text there is.
   * Never set for bytes a person uploaded or attached: those are read for what
   * they are, and the customer file policy applies to them.
   */
  serverWrittenText?: boolean
}

/**
 * Strip any path, control, bidirectional and invisible characters and
 * surrounding space; cap the length.
 */
export function cleanFileName(raw: string | null | undefined): string {
  const base = String(raw ?? '')
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop()!
  const cleaned = stripInvisible(base).trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'file'
  if (cleaned.length <= 255) return cleaned
  const dot = cleaned.lastIndexOf('.')
  const ext = dot > 0 && cleaned.length - dot <= 16 ? cleaned.slice(dot) : ''
  return cleaned.slice(0, 255 - ext.length) + ext
}

/**
 * The upload response. Its URL is for the uploader's browser, so it loads from
 * the user-content origin when one is configured.
 */
export function toUploadedFile(row: FileRecord): UploadedFile {
  const url = getPublicUrlOrNull(row.storageKey)
  return {
    fileId: row.id,
    url: url ? toUserContentUrl(url) : '',
    name: row.name,
    contentType: row.contentType,
    size: row.size,
    family: row.family as FileFamily,
  }
}

export async function storeFile(input: StoreFileInput): Promise<FileRecord> {
  const name = cleanFileName(input.name)
  const size = input.bytes.byteLength
  if (size === 0) throw new FileRejectedError('empty', 'The file is empty')

  const sniffed: ReturnType<typeof sniffFile> = input.serverWrittenText
    ? {
        contentType: 'text/plain',
        family: 'text',
        executable: false,
        script: false,
        macro: false,
      }
    : sniffFile(input.bytes, name)
  if (CUSTOMER_SOURCES.has(input.source) && isRefusedFromCustomer(sniffed, name)) {
    throw new FileRejectedError('blocked', "This file type can't be sent")
  }
  const cap = maxBytesForFamily(sniffed.family)
  if (size > cap) throw new FileRejectedError('too_large', `Over ${formatBytes(cap)}`)

  const key = generateStorageKey(FILES_PREFIX, name)
  await uploadObject(key, input.bytes, sniffed.contentType)

  const sha256 = createHash('sha256').update(input.bytes).digest('hex')
  const meta: FilePreviewMeta = sniffed.macro ? { macro: true } : {}
  const record: typeof files.$inferInsert = {
    storageKey: key,
    name,
    contentType: sniffed.contentType,
    declaredType: input.declaredType?.slice(0, 128) || null,
    family: sniffed.family,
    size,
    sha256,
    source: input.source,
    uploadedById: input.uploadedById ?? null,
    meta,
  }
  const sender = input.source === 'email' && input.pendingEmailFiles ? input.uploadedById : null
  // The upload has finished. Only hold the sender while registering the
  // file. A foreign key check alone can race a merge after it moved the
  // other files, leaving this row without an owner when the sender goes.
  const [row] = sender
    ? await db.transaction(async (tx) => {
        const [owner] = await tx
          .select({ id: principal.id })
          .from(principal)
          .where(eq(principal.id, sender))
          .for('share')
        // A merge finished during upload. Leave the file unattached until
        // this delivery verifies the new owner, or the retention sweep runs.
        if (!owner) record.uploadedById = null
        return tx.insert(files).values(record).returning()
      })
    : await db.insert(files).values(record).returning()

  if (sender && !row!.uploadedById) input.pendingEmailFiles!.push(row!.id)
  await queueFilePreview(row!.id)
  return row!
}

// Only IDs returned by storeFile in this delivery, never IDs from the email.
export async function claimPendingEmailFiles(ids: FileId[], sender: PrincipalId): Promise<void> {
  if (!ids.length) return
  await db
    .update(files)
    .set({ uploadedById: sender })
    .where(
      and(
        inArray(files.id, ids),
        eq(files.source, 'email'),
        isNull(files.uploadedById),
        isNull(files.attachedAt)
      )
    )
}

/**
 * Queue the preview job for a stored file. A failure to queue is logged, not
 * thrown: the file is stored and usable, it only lacks a thumbnail.
 */
async function queueFilePreview(fileId: FileId): Promise<void> {
  try {
    const { enqueueJob } = await import('@/lib/server/jobs/job-queue')
    await enqueueJob({
      queue: 'file-preview',
      payload: { fileId },
      dedupeKey: fileId,
      maxAttempts: 2,
    })
  } catch (err) {
    log.warn({ err, fileId }, 'file preview job could not be queued')
  }
}

/**
 * A file the retention sweep removed (it was never sent within a day of its
 * upload) or is removing. The code lets a client say what to do: attach it
 * again.
 */
export function fileExpiredError(): ValidationError {
  return new ValidationError('FILE_EXPIRED', 'This file is no longer available. Attach it again.')
}

export interface AttachmentSender {
  principalId?: PrincipalId | null
  /**
   * Team members may attach any stored file (forwarding a customer's file to
   * a ticket, say). Everyone else may attach only files they uploaded.
   */
  canAttachAnyFile: boolean
}

function legacyAttachment(
  a: ConversationAttachment,
  sender: AttachmentSender
): ConversationAttachment {
  if (!isTrustedAttachmentUrl(a?.url)) {
    throw new ValidationError('VALIDATION_ERROR', 'Invalid attachment')
  }
  // A pipeline file comes by id, whose row says who may attach it.
  if (namesPipelineFile(a.url)) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Invalid attachment: attach this file by its fileId'
    )
  }
  // The name is the sender's to choose, the type is not: it ends in the
  // extension of the stored object the URL names, so a stored image cannot be
  // handed on under another type's name. A customer cannot attach an object
  // stored under a blocked extension at all.
  const stored = storedFileName(a.url)
  const asked = stripInvisible(String(a.name ?? '')).slice(0, 255)
  const name = savedNameFor(stored, asked) ?? stored
  if (!sender.canAttachAnyFile && isBlockedExtension(name)) {
    throw new ValidationError('VALIDATION_ERROR', 'Invalid attachment')
  }
  // The type is the stored extension's when that is a known one, else as claimed.
  const contentType = typeForExtension(stored)?.mime ?? String(a.contentType ?? '').slice(0, 128)
  const size = Number(a.size)
  const cap = maxBytesForFamily(familyFor(name, contentType))
  if (!Number.isFinite(size) || size < 0 || size > cap) {
    throw new ValidationError('VALIDATION_ERROR', 'Attachment too large')
  }
  return { url: a.url, name, contentType, size }
}

/**
 * The attachment a message stores for a file row: every field from the row.
 * The URL stays a host-independent ref; `attachmentForClient` places it on an
 * origin at read time.
 */
export function attachmentFromFile(row: FileRecord): ConversationAttachment {
  return withFilePreview(
    {
      url: getPublicUrlOrNull(row.storageKey) ?? '',
      name: row.name,
      contentType: row.contentType,
      size: row.size,
      fileId: row.id,
    },
    row.family,
    row.meta ?? {}
  )
}

/**
 * Validate and normalize the attachments a sender put on a message.
 *
 * An entry with a `fileId` is rebuilt from its `files` row, so type, size and
 * URL are the stored truth whatever the request said. An entry without one is
 * an older client or an API caller referencing an object it stored some other
 * way; it keeps the rules attachments always had (a URL from our own storage,
 * a size within the cap).
 */
export async function resolveAttachments(
  raw: ConversationAttachment[] | null | undefined,
  sender: AttachmentSender
): Promise<ConversationAttachment[]> {
  if (!raw || raw.length === 0) return []
  if (raw.length > MAX_CONVERSATION_ATTACHMENTS) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      `Too many attachments (max ${MAX_CONVERSATION_ATTACHMENTS})`
    )
  }

  const ids = [
    ...new Set(
      raw
        .map((a) => a?.fileId)
        .filter((id): id is string => typeof id === 'string' && isValidTypeId(id, 'file'))
    ),
  ]
  const rows = ids.length
    ? await db
        .select()
        .from(files)
        .where(inArray(files.id, ids as FileId[]))
    : []
  const byId = new Map(rows.map((r) => [r.id as string, r]))

  return raw.map((a) => {
    if (typeof a?.fileId !== 'string') return legacyAttachment(a, sender)
    const row = byId.get(a.fileId)
    if (!row) throw new ValidationError('VALIDATION_ERROR', 'Invalid attachment')
    if (!sender.canAttachAnyFile && row.uploadedById !== (sender.principalId ?? null)) {
      throw new ValidationError('VALIDATION_ERROR', 'Invalid attachment')
    }
    // Only the sender who may attach it learns that it is gone.
    if (row.deletedAt) throw fileExpiredError()
    return attachmentFromFile(row)
  })
}

/**
 * Record the message a set of files was first sent on. Files already attached
 * keep their first message; a later message (a copy into a ticket) only
 * references them.
 *
 * Every file is read again under a row lock first, in the sender's
 * transaction: the retention sweep claims a file with an UPDATE on the same
 * row, so either the sweep claimed it before this read (and the send fails
 * with `FILE_EXPIRED`) or it waits for this transaction and finds the file
 * linked or referenced.
 *
 * A post or comment may have taken a file between the send reading its row
 * and this link (`files.attach.ts` moves a staged file's objects). The row
 * read here says where the file is now, and the message is pointed there.
 */
export async function linkFilesToMessage(
  executor: Transaction | typeof db,
  attachments: ConversationAttachment[],
  messageId: string
): Promise<void> {
  const ids = [...new Set(attachments.map((a) => a.fileId).filter((id): id is string => !!id))]
  if (ids.length === 0) return
  const live = await executor
    .select({ id: files.id, storageKey: files.storageKey })
    .from(files)
    .where(and(inArray(files.id, ids as FileId[]), isNull(files.deletedAt)))
    .for('no key update')
  if (live.length < ids.length) throw fileExpiredError()

  const linked = await executor
    .update(files)
    .set({ messageId: messageId as never, attachedAt: new Date() })
    .where(and(inArray(files.id, ids as FileId[]), isNull(files.attachedAt)))
    .returning({ id: files.id, family: files.family, meta: files.meta })

  // The preview job may have written a file's preview after the send read the
  // row and before this link: it found no message to patch then, so the
  // message takes the row's current preview here. Linking locks the row, so a
  // job that writes later finds the message and patches it itself.
  const fresh = new Map(linked.map((r) => [r.id as string, r]))
  const keys = new Map(live.map((r) => [r.id as string, r.storageKey]))
  let changed = false
  const next = attachments.map((a) => {
    let out = a
    const key = a.fileId ? keys.get(a.fileId) : undefined
    if (key && storedAssetKeyFromSrc(a.url) !== key) {
      const url = getPublicUrlOrNull(key)
      if (url) {
        changed = true
        out = { ...out, url }
      }
    }
    const row = a.fileId ? fresh.get(a.fileId) : undefined
    if (!row || JSON.stringify(previewOf(row.meta ?? {})) === JSON.stringify(a.preview ?? {}))
      return out
    changed = true
    return withFilePreview(out, row.family, row.meta ?? {})
  })
  if (changed) {
    await executor
      .update(conversationMessages)
      .set({ attachments: next })
      .where(eq(conversationMessages.id, messageId as never))
  }
}

/** An attachment carrying its file's current family and preview. */
export function withFilePreview(
  attachment: ConversationAttachment,
  family: string,
  meta: FilePreviewMeta
): ConversationAttachment {
  const { preview: _stale, ...rest } = attachment
  const preview = previewOf(meta)
  return {
    ...rest,
    family: family as FileFamily,
    ...(Object.keys(preview).length > 0 ? { preview } : {}),
  }
}

/** What of a file's meta a reader sees: everything but the server's own records. */
function previewOf(meta: FilePreviewMeta): FilePreviewMeta {
  const { promoted: _promoted, ...preview } = meta
  return preview
}

/** Count a viewer open, so usage by format is measurable. */
export async function recordFileOpen(fileId: FileId): Promise<void> {
  await db
    .update(files)
    .set({ openCount: sql`${files.openCount} + 1` })
    .where(eq(files.id, fileId))
}

export async function getFile(fileId: FileId): Promise<FileRecord | null> {
  const [row] = await db
    .select()
    .from(files)
    .where(and(eq(files.id, fileId), isNull(files.deletedAt)))
    .limit(1)
  return row ?? null
}
