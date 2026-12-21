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
 *    content's public prefix (where the editor's own uploads go) and the src
 *    rewritten, when the sender may use the file and it is an image or
 *    playable video within the inline caps. A file already copied into that
 *    prefix by an earlier write reuses the copy.
 *  - Any other image or video naming a pipeline file is refused.
 *  - A link to a pipeline file (staged or owned) is refused: files go on a
 *    post or comment as attachments, by id.
 *
 * A refusal is a validation error that names the fix, never a silent strip.
 * Every check runs before anything is copied, so a refused write leaves no
 * object behind and re-keys nothing (`checkInlineFiles` runs the checks alone,
 * for a caller that must refuse before it writes something else). The copies
 * are deleted if the caller's own write then fails, and noted on the file for
 * the next write to reuse once it commits:
 *
 *     const promoted = await promoteInlineFiles(doc, opts)
 *     const row = await promoted.run((content) => ...write content...)
 *
 * (or `discard()` on failure and `committed()` on success, by hand).
 *
 * Text carried over from elsewhere (a conversation turned into a post) asks
 * for `unusable: 'strip'`: what can't be kept is dropped instead of refused.
 *
 * File URLs the stored document already had pass through untouched, so an
 * edit of content written before this check is not refused for them. Only the
 * write path is checked; stored content is never rewritten.
 *
 * URLs on another host are not ours to look up and are left to the usual
 * handling of external images.
 */
import type { FileRecord } from '@/lib/server/db'
import { db, eq, files, inArray, sql } from '@/lib/server/db'
import {
  copyObject,
  deleteObject,
  generateStorageKey,
  getPublicUrl,
  getS3Object,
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
  /**
   * What happens to a file URL that can't be kept: `refuse` the write (the
   * default), or `strip` it (a link loses its link, a bare pasted URL its
   * text, an image or video is dropped). Strip only text carried over from
   * somewhere the writer did not write it for this place.
   */
  unusable?: 'refuse' | 'strip'
}

/** Content with its shown uploads copied, and what to do with the copies. */
export interface PromotedContent<T> {
  content: T
  /**
   * Delete the copies this call made. For a write that did not commit; does
   * nothing after `committed()`, or a second time.
   */
  discard(): Promise<void>
  /** The write committed: keep the copies, and note them for the next write to reuse. */
  committed(): Promise<void>
  /**
   * Run the rest of the write with the content: its failure discards the
   * copies, its success keeps them. Everything `write` does must be the write
   * itself, up to and including its commit.
   */
  run<R>(write: (content: T) => Promise<R>): Promise<R>
}

/** Wrap a promotion's two outcomes with `run`. */
function withRun<T>(promoted: Omit<PromotedContent<T>, 'run'>): PromotedContent<T> {
  return {
    ...promoted,
    async run(write) {
      let result
      try {
        result = await write(promoted.content)
      } catch (err) {
        await promoted.discard()
        throw err
      }
      await promoted.committed()
      return result
    },
  }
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

type Node = Record<string, unknown> & { type?: unknown; attrs?: Record<string, unknown> }

interface MediaRef {
  node: Node
  /** The array holding the node, to drop it from. */
  siblings: unknown[]
  key: string
  video: boolean
}

interface LinkRef {
  /** The text node carrying the link mark. */
  node: Node
  siblings: unknown[]
  mark: unknown
  href: string
  key: string
}

interface Refs {
  media: MediaRef[]
  links: LinkRef[]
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
  const refs: Refs = { media: [], links: [] }
  const stack: Array<{ node: unknown; siblings: unknown[] }> = [{ node: doc, siblings: [] }]
  while (stack.length > 0) {
    const { node, siblings } = stack.pop()!
    if (!node || typeof node !== 'object') continue
    const n = node as Node & { marks?: unknown; content?: unknown }
    const attrs = n.attrs && typeof n.attrs === 'object' ? n.attrs : null
    const video = n.type === VIDEO_NODE_TYPE
    if (attrs && (video || IMAGE_NODE_TYPES.has(n.type as string))) {
      const key = ownPipelineKey(attrs.src)
      if (key) refs.media.push({ node: n, siblings, key, video })
    }
    if (Array.isArray(n.marks)) {
      for (const mark of n.marks) {
        const m = mark as { type?: unknown; attrs?: { href?: unknown } } | null
        const href = m?.attrs?.href
        const key = m?.type === 'link' ? ownPipelineKey(href) : null
        if (key) refs.links.push({ node: n, siblings, mark, href: href as string, key })
      }
    }
    if (Array.isArray(n.content)) {
      for (const child of n.content) stack.push({ node: child, siblings: n.content })
    }
  }
  return refs
}

function previousKeys(previous: unknown): Set<string> {
  if (!previous) return new Set()
  const refs = collectRefs(previous)
  return new Set([...refs.links.map((l) => l.key), ...refs.media.map((m) => m.key)])
}

/** A file named in a message: its id when the sender may use it, else the key they sent. */
function nameOf(key: string, row: FileRecord | undefined, sender: AttachmentSender): string {
  return row && senderMayUseFile(row, sender) ? row.id : key
}

function linkError(name: string, contentType: InlineContentType): ValidationError {
  const message = HAS_ATTACHMENTS.has(contentType)
    ? `File ${name} is linked in the content, and uploaded files can't be linked. Attach it with attachments: [{ fileId }] instead.`
    : `Uploaded files can't be linked in ${NOUN[contentType]} (file ${name}). Remove the link; an image or video can be shown inline instead.`
  return new ValidationError('VALIDATION_ERROR', message)
}

/** Why a file can't be shown inline, and what fixes it. */
interface Refusal {
  reason: string
  /** Sending the file again fixes it; nothing about the file's kind does. */
  gone?: boolean
}

const EXPIRED: Refusal = { reason: 'it has expired (uploads are kept for 24 hours)', gone: true }

function inlineError(
  ref: MediaRef,
  name: string,
  refusal: Refusal,
  contentType: InlineContentType
): ValidationError {
  const fix = refusal.gone
    ? 'Upload it again.'
    : HAS_ATTACHMENTS.has(contentType)
      ? 'Attach it with attachments: [{ fileId }] instead.'
      : 'Only images up to 5 MB and playable videos up to 100 MB can be shown inline.'
  const kind = ref.video ? 'Video' : 'Image'
  return new ValidationError(
    'VALIDATION_ERROR',
    `${kind} ${name} can't be shown inline: ${refusal.reason}. ${fix}`
  )
}

/** Why a file can't be shown inline by this sender, or null when it can. */
function refusalOf(
  ref: MediaRef,
  row: FileRecord | undefined,
  sender: AttachmentSender
): Refusal | null {
  if (!row || !senderMayUseFile(row, sender)) {
    return { reason: 'it is not an upload of yours that is still kept', gone: true }
  }
  if (!row.storageKey.startsWith(`${PIPELINE_FILES_PREFIX}/`)) {
    return { reason: 'it is attached elsewhere' }
  }
  if (row.deletedAt) return EXPIRED
  if (ref.video) {
    if (!isAllowedVideoType(row.contentType)) return { reason: 'it is not a playable video' }
    if (row.size > MAX_VIDEO_FILE_SIZE) return { reason: 'it is over 100 MB' }
    return null
  }
  if (!isAllowedImageType(row.contentType)) return { reason: 'it is not an image' }
  if (row.size > MAX_FILE_SIZE) return { reason: 'it is over 5 MB' }
  return null
}

interface Plan {
  /** Keys the stored document already had: passed through untouched. */
  known: Set<string>
  rows: Map<string, FileRecord>
  /** Keys whose media is dropped rather than shown (strip mode only). */
  dropped: Set<string>
}

/** Every check, reading only. Null when the document names no new pipeline file. */
async function plan(content: unknown, opts: InlineFilesOptions): Promise<Plan | null> {
  const known = previousKeys(opts.previous)
  const refs = collectRefs(content)
  const media = refs.media.filter((m) => !known.has(m.key))
  const links = refs.links.filter((l) => !known.has(l.key))
  if (media.length === 0 && links.length === 0) return null

  const keys = [...new Set([...links.map((l) => l.key), ...media.map((m) => m.key)])]
  const found = await db.select().from(files).where(inArray(files.storageKey, keys))
  const rows = new Map(found.map((r) => [r.storageKey, r]))
  const strip = opts.unusable === 'strip'

  const [link] = links
  if (link && !strip) {
    throw linkError(nameOf(link.key, rows.get(link.key), opts.sender), opts.contentType)
  }
  const dropped = new Set<string>()
  for (const ref of media) {
    const row = rows.get(ref.key)
    const refusal = refusalOf(ref, row, opts.sender)
    if (!refusal) continue
    if (strip) dropped.add(ref.key)
    else throw inlineError(ref, nameOf(ref.key, row, opts.sender), refusal, opts.contentType)
  }
  return { known, rows, dropped }
}

/**
 * Refuse content that names an uploaded file it can't keep, without copying
 * anything. For a caller that must refuse before it writes something else;
 * `promoteInlineFiles` runs the same checks itself.
 */
export async function checkInlineFiles(content: unknown, opts: InlineFilesOptions): Promise<void> {
  await plan(content, opts)
}

/** Whether an earlier write's copy is still there to reuse. */
async function stillStored(key: string): Promise<boolean> {
  try {
    const object = await getS3Object(key, 'bytes=0-0')
    await object.body.cancel().catch(() => undefined)
    return true
  } catch {
    return false
  }
}

/** Drop a link mark naming an upload; a bare pasted URL loses its text too. */
function stripLink(ref: LinkRef): void {
  const text = ref.node.text
  if (typeof text === 'string' && text.trim() === ref.href) {
    const at = ref.siblings.indexOf(ref.node)
    if (at >= 0) ref.siblings.splice(at, 1)
    return
  }
  const marks = ref.node.marks as unknown[]
  ref.node.marks = marks.filter((m) => m !== ref.mark)
  if ((ref.node.marks as unknown[]).length === 0) delete ref.node.marks
}

function settledResult<T>(content: T): PromotedContent<T> {
  return withRun({ content, discard: async () => {}, committed: async () => {} })
}

/**
 * Copy each staged image or video the content shows into its public content
 * prefix and point the content at the copy. Refuses (a ValidationError) any
 * file URL it can't keep, before copying anything. The content comes back as
 * it was when it names no new pipeline file.
 */
export async function promoteInlineFiles<T>(
  content: T,
  opts: InlineFilesOptions
): Promise<PromotedContent<T>> {
  const checked = await plan(content, opts)
  if (!checked) return settledResult(content)

  // Rewrite a copy: walk it again so the refs point into the copy.
  const cloned = structuredClone(content)
  const refs = collectRefs(cloned)
  for (const ref of refs.links) if (!checked.known.has(ref.key)) stripLink(ref)
  const media = refs.media.filter((m) => !checked.known.has(m.key))

  const prefixFor = (ref: MediaRef) =>
    (ref.video && VIDEO_PREFIX[opts.contentType]) || PREFIX_BY_CONTENT_TYPE[opts.contentType]
  /** key -> the copy's key, per prefix: `${prefix}|${key}`. */
  const promoted = new Map<string, string>()
  const made: Array<{ row: FileRecord; prefix: string; key: string }> = []
  try {
    for (const ref of media) {
      if (checked.dropped.has(ref.key)) continue
      const row = checked.rows.get(ref.key)!
      const prefix = prefixFor(ref)
      const slot = `${prefix}|${ref.key}`
      if (promoted.has(slot)) continue
      const earlier = row.meta?.promoted?.[prefix]
      if (earlier && (await stillStored(earlier))) {
        promoted.set(slot, earlier)
        continue
      }
      const toKey = generateStorageKey(prefix, row.name)
      await copyObject(row.storageKey, toKey)
      made.push({ row, prefix, key: toKey })
      promoted.set(slot, toKey)
    }
  } catch (err) {
    await Promise.allSettled(made.map((m) => deleteObject(m.key)))
    if (err instanceof StorageObjectMissingError) {
      const ref = media.find((m) => !promoted.has(`${prefixFor(m)}|${m.key}`))!
      throw inlineError(ref, checked.rows.get(ref.key)!.id, EXPIRED, opts.contentType)
    }
    throw err
  }

  for (const ref of media) {
    if (checked.dropped.has(ref.key)) {
      const at = ref.siblings.indexOf(ref.node)
      if (at >= 0) ref.siblings.splice(at, 1)
      continue
    }
    ref.node.attrs!.src = getPublicUrl(promoted.get(`${prefixFor(ref)}|${ref.key}`)!)
    // A chat image in a post or comment is an ordinary image there, for the
    // markdown it is stored with and the checks that hold images.
    if (ref.node.type === 'chatImage') ref.node.type = 'image'
  }
  if (made.length > 0) {
    log.info(
      { content_type: opts.contentType, count: made.length },
      'uploaded files shown inline copied to content storage'
    )
  }

  let settled = made.length === 0
  return withRun({
    content: cloned,
    async discard() {
      if (settled) return
      settled = true
      const results = await Promise.allSettled(made.map((m) => deleteObject(m.key)))
      const failed = results.filter((r) => r.status === 'rejected').length
      if (failed > 0) log.warn({ failed }, 'inline copies left behind after a failed write')
    },
    async committed() {
      if (settled) return
      settled = true
      // Best effort: a copy no file remembers is only copied again next time.
      await Promise.all(
        made.map((m) =>
          db
            .update(files)
            .set({
              meta: sql`jsonb_set(${files.meta}, '{promoted}', coalesce(${files.meta}->'promoted', '{}'::jsonb) || ${JSON.stringify({ [m.prefix]: m.key })}::jsonb)`,
            })
            .where(eq(files.id, m.row.id))
        )
      ).catch((err) => log.warn({ err }, 'inline copies not noted for reuse'))
    },
  })
}
