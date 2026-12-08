/**
 * Uploaded files named inside content.
 *
 * A file uploaded through the file pipeline (`POST /api/v1/files`, the MCP
 * `upload_file` tool) is staged under `files/` and swept a day later unless a
 * message, post or comment takes it by id. Its URL is a temporary preview, so
 * content that names it breaks once the sweep runs. On every write of a post,
 * comment, changelog entry or help-center article, before the content is
 * sanitised or stored:
 *
 *  - An image or video whose src is a staged upload is copied into the
 *    content's public prefix (where `/api/upload/image` puts it) and the src
 *    rewritten, when the sender may use the file and it is an image or
 *    playable video within the inline caps.
 *  - Any other image or video naming a pipeline file is refused.
 *  - A link to a pipeline file (staged or owned) is refused: files go on a
 *    post or comment as attachments, by id.
 *
 * A refusal is a validation error that names the fix, never a silent strip.
 * Every check runs before anything is copied, so a refused write leaves no
 * object behind and re-keys nothing (`checkInlineFiles` runs the checks alone,
 * for a caller that must refuse before it writes something else).
 *
 * File URLs the stored document already had pass through untouched, so an
 * edit of content written before this check is not refused for them. Only the
 * write path is checked; stored content is never rewritten.
 *
 * URLs on another host are not ours to look up and are left to the usual
 * handling of external images.
 */
import type { FileRecord } from '@/lib/server/db'
import { db, files, inArray } from '@/lib/server/db'
import {
  copyObject,
  deleteObject,
  generateStorageKey,
  getPublicUrl,
  isAllowedImageType,
  isAllowedVideoType,
  MAX_FILE_SIZE,
  MAX_VIDEO_FILE_SIZE,
  StorageObjectMissingError,
} from '@/lib/server/storage/s3'
import { isTrustedAttachmentUrl, pipelineFileKey } from '@/lib/server/storage/trusted-url'
import { PREFIX_BY_CONTENT_TYPE, type RehostContentType } from '@/lib/server/content/rehost-images'
import { PIPELINE_FILES_PREFIX } from '@/lib/shared/files/file-types'
import { ValidationError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { senderMayUseFile } from './files.attach'
import type { AttachmentSender } from './files.service'

const log = logger.child({ component: 'files' })

export type InlineContentType = RehostContentType

export interface InlineFilesOptions {
  contentType: InlineContentType
  /** Who is writing, under the rules files are attached by (`senderMayUseFile`). */
  sender: AttachmentSender
  /** The document as stored before this write; file URLs it had pass through. */
  previous?: unknown
}

const IMAGE_NODE_TYPES = new Set(['image', 'resizableImage', 'chatImage'])
const VIDEO_NODE_TYPE = 'video'

/** Where videos go; anything not listed keeps them beside its images (all public). */
const VIDEO_PREFIX: Partial<Record<InlineContentType, string>> = { post: 'post-media' }

/** Content that can carry attachments, so a refusal may point there. */
const HAS_ATTACHMENTS = new Set<InlineContentType>(['post', 'comment'])

const NOUN: Record<InlineContentType, string> = {
  post: 'a post',
  comment: 'a comment',
  changelog: 'a changelog entry',
  'help-center': 'a help center article',
}

interface MediaRef {
  node: { attrs: Record<string, unknown> }
  key: string
  video: boolean
}

interface Refs {
  media: MediaRef[]
  linkKeys: string[]
}

/** The pipeline key an own-host URL names, or null for anything else. */
function ownPipelineKey(url: unknown): string | null {
  if (typeof url !== 'string') return null
  const key = pipelineFileKey(url)
  return key && isTrustedAttachmentUrl(url) ? key : null
}

/**
 * Every pipeline file a document names: media srcs and link hrefs. Total over
 * any JSON, since some callers check content before it is sanitised.
 */
function collectRefs(doc: unknown): Refs {
  const refs: Refs = { media: [], linkKeys: [] }
  const stack: unknown[] = [doc]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node || typeof node !== 'object') continue
    const n = node as { type?: unknown; attrs?: unknown; marks?: unknown; content?: unknown }
    const attrs =
      n.attrs && typeof n.attrs === 'object' ? (n.attrs as Record<string, unknown>) : null
    const video = n.type === VIDEO_NODE_TYPE
    if (attrs && (video || IMAGE_NODE_TYPES.has(n.type as string))) {
      const key = ownPipelineKey(attrs.src)
      if (key) refs.media.push({ node: { attrs }, key, video })
    }
    if (Array.isArray(n.marks)) {
      for (const mark of n.marks) {
        const href = (mark as { type?: unknown; attrs?: { href?: unknown } } | null)?.attrs?.href
        const key = (mark as { type?: unknown })?.type === 'link' ? ownPipelineKey(href) : null
        if (key) refs.linkKeys.push(key)
      }
    }
    if (Array.isArray(n.content)) stack.push(...n.content)
  }
  return refs
}

function previousKeys(previous: unknown): Set<string> {
  if (!previous) return new Set()
  const refs = collectRefs(previous)
  return new Set([...refs.linkKeys, ...refs.media.map((m) => m.key)])
}

/** A file named in a message: its id when the sender may use it, else the key they sent. */
function nameOf(key: string, row: FileRecord | undefined, sender: AttachmentSender): string {
  return row && senderMayUseFile(row, sender) ? row.id : key
}

function linkError(name: string, contentType: InlineContentType): ValidationError {
  const message = HAS_ATTACHMENTS.has(contentType)
    ? `File ${name} is linked in the content, and uploaded files can't be linked. Attach it with attachments: [{ fileId }] instead.`
    : `Uploaded files can't be linked in ${NOUN[contentType]} (file ${name}). Remove the link, or upload an image to /api/upload/image to show it inline.`
  return new ValidationError('VALIDATION_ERROR', message)
}

function inlineError(
  ref: MediaRef,
  name: string,
  reason: string,
  contentType: InlineContentType
): ValidationError {
  const fix = HAS_ATTACHMENTS.has(contentType)
    ? 'Upload it to /api/upload/image, or attach it with attachments: [{ fileId }].'
    : 'Upload it to /api/upload/image instead.'
  const kind = ref.video ? 'Video' : 'Image'
  return new ValidationError(
    'VALIDATION_ERROR',
    `${kind} ${name} can't be shown inline: ${reason}. ${fix}`
  )
}

const EXPIRED = 'it has expired (uploads are kept for 24 hours)'

/** Why a file can't be shown inline by this sender, or null when it can. */
function refusal(ref: MediaRef, row: FileRecord | undefined, sender: AttachmentSender) {
  if (!row || !senderMayUseFile(row, sender))
    return 'it is not an upload of yours that is still kept'
  if (!row.storageKey.startsWith(`${PIPELINE_FILES_PREFIX}/`)) return 'it is attached elsewhere'
  if (row.deletedAt) return EXPIRED
  if (ref.video) {
    if (!isAllowedVideoType(row.contentType)) return 'it is not a playable video'
    if (row.size > MAX_VIDEO_FILE_SIZE) return 'it is over 100 MB'
    return null
  }
  if (!isAllowedImageType(row.contentType)) return 'it is not an image'
  if (row.size > MAX_FILE_SIZE) return 'it is over 5 MB'
  return null
}

interface Plan {
  /** Keys the stored document already had: passed through untouched. */
  known: Set<string>
  rows: Map<string, FileRecord>
}

/** Every check, reading only. Null when the document names no new pipeline file. */
async function plan(content: unknown, opts: InlineFilesOptions): Promise<Plan | null> {
  const known = previousKeys(opts.previous)
  const refs = collectRefs(content)
  const media = refs.media.filter((m) => !known.has(m.key))
  const linkKeys = refs.linkKeys.filter((k) => !known.has(k))
  if (media.length === 0 && linkKeys.length === 0) return null

  const keys = [...new Set([...linkKeys, ...media.map((m) => m.key)])]
  const found = await db.select().from(files).where(inArray(files.storageKey, keys))
  const rows = new Map(found.map((r) => [r.storageKey, r]))

  const [link] = linkKeys
  if (link) throw linkError(nameOf(link, rows.get(link), opts.sender), opts.contentType)
  for (const ref of media) {
    const row = rows.get(ref.key)
    const reason = refusal(ref, row, opts.sender)
    if (reason) {
      throw inlineError(ref, nameOf(ref.key, row, opts.sender), reason, opts.contentType)
    }
  }
  return { known, rows }
}

/**
 * Refuse content that names an uploaded file it can't keep, without copying
 * anything. For a caller that must refuse before it writes something else;
 * `promoteInlineFiles` runs the same checks itself.
 */
export async function checkInlineFiles(content: unknown, opts: InlineFilesOptions): Promise<void> {
  await plan(content, opts)
}

/**
 * Copy each staged image or video the content shows into its public content
 * prefix and point the content at the copy. Refuses (a ValidationError) any
 * file URL it can't keep, before copying anything. Returns the content itself
 * when it names no new pipeline file.
 */
export async function promoteInlineFiles<T>(content: T, opts: InlineFilesOptions): Promise<T> {
  const checked = await plan(content, opts)
  if (!checked) return content

  // Rewrite a copy: walk it again so the refs point into the copy.
  const cloned = structuredClone(content)
  const media = collectRefs(cloned).media.filter((m) => !checked.known.has(m.key))

  const promoted = new Map<string, string>()
  const made: string[] = []
  try {
    for (const ref of media) {
      if (promoted.has(ref.key)) continue
      const row = checked.rows.get(ref.key)!
      const prefix =
        (ref.video && VIDEO_PREFIX[opts.contentType]) || PREFIX_BY_CONTENT_TYPE[opts.contentType]
      const toKey = generateStorageKey(prefix, row.name)
      await copyObject(row.storageKey, toKey)
      made.push(toKey)
      promoted.set(ref.key, getPublicUrl(toKey))
    }
  } catch (err) {
    await Promise.allSettled(made.map((key) => deleteObject(key)))
    if (err instanceof StorageObjectMissingError) {
      const ref = media.find((m) => !promoted.has(m.key))!
      throw inlineError(ref, checked.rows.get(ref.key)!.id, EXPIRED, opts.contentType)
    }
    throw err
  }

  for (const ref of media) ref.node.attrs.src = promoted.get(ref.key)
  log.info(
    { content_type: opts.contentType, count: promoted.size },
    'uploaded files shown inline copied to content storage'
  )
  return cloned
}
