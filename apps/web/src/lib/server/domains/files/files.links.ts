/**
 * How a file on a post or a comment is read.
 *
 * A post's file is read by people its uploader never met, for as long as the
 * post exists. So nothing a client is given names the stored object or carries
 * a storage link: a client gets a stable link that names the owner and the
 * file,
 *
 *   /api/files/post/<postId>/<fileId>
 *   /api/files/comment/<commentId>/<fileId>   (?v=thumb | ?v=rendition)
 *
 * and each request for it is checked against the reader's right to see the
 * owner before it is redirected to a storage link that lasts minutes
 * (`files.owner-route.ts`). The file viewer asks for its links the same way,
 * when it opens (`freshOwnerAttachments`).
 */
import { isValidTypeId, type FileId } from '@quackback/ids'
import { db, files, posts, postComments, eq, and, isNull } from '@/lib/server/db'
import type { ConversationAttachment as StoredAttachment } from '@/lib/server/db'
import type { ConversationAttachment as ClientAttachment } from '@/lib/shared/conversation/types'
import { familyFor, type FileFamily } from '@/lib/shared/files/file-types'
import { getPublicUrlOrNull } from '@/lib/server/storage/s3'
import { toUserContentUrl } from '@/lib/server/storage/asset-url'
import { NotFoundError } from '@/lib/shared/errors'
import { isTeamActor, type Actor } from '@/lib/server/policy/types'
import type { AttachmentOwner } from './files.attach'

export type { AttachmentOwner }

/** A derived object of a file: its thumbnail, or a copy a browser can draw. */
export type FileVariant = 'thumb' | 'rendition'

/** How long the storage link behind a stable link lasts. */
export const REDIRECT_LINK_SECONDS = 5 * 60

/**
 * How long the links handed to the file viewer last: long enough to read a
 * document or scrub through a video without the link dying part way.
 */
export const VIEWER_LINK_SECONDS = 60 * 60

/** The stable link for one of an owner's files, relative to the workspace's own address. */
export function ownerFileUrl(
  owner: AttachmentOwner,
  fileId: string,
  variant?: FileVariant
): string {
  const base =
    'postId' in owner
      ? `/api/files/post/${owner.postId}/${fileId}`
      : `/api/files/comment/${owner.commentId}/${fileId}`
  return variant ? `${base}?v=${variant}` : base
}

type OwnedAttachment = StoredAttachment & { fileId: string }

function isOwned(a: StoredAttachment): a is OwnedAttachment {
  return typeof a?.fileId === 'string' && a.fileId.length > 0
}

/**
 * A stored attachment as a client may hold it. `linkFor` says where the file
 * and its derived objects are read from; the stored object keys never leave.
 */
function forClient(
  a: OwnedAttachment,
  linkFor: (variant?: FileVariant) => string | null
): ClientAttachment {
  const out: ClientAttachment = {
    fileId: a.fileId,
    url: linkFor() ?? '',
    name: a.name,
    contentType: a.contentType,
    size: a.size,
    family: (a.family as FileFamily | undefined) ?? familyFor(a.name, a.contentType),
  }
  if (!a.preview) return out
  const { thumbKey, renditionKey, ...rest } = a.preview
  const thumbUrl = thumbKey ? linkFor('thumb') : null
  const renditionUrl = renditionKey ? linkFor('rendition') : null
  return {
    ...out,
    preview: {
      ...rest,
      ...(thumbUrl ? { thumbUrl } : {}),
      ...(renditionUrl ? { renditionUrl } : {}),
    },
  }
}

/**
 * An owner's stored attachments for a page, a loader or the widget: every
 * link is the stable one. Safe to cache, to render into HTML and to share.
 */
export function ownerAttachmentsForClient(
  owner: AttachmentOwner,
  stored: readonly StoredAttachment[] | null | undefined
): ClientAttachment[] {
  return (stored ?? [])
    .filter(isOwned)
    .map((a) => forClient(a, (variant) => ownerFileUrl(owner, a.fileId, variant)))
}

/** An attachment as the public API returns it. */
export interface ApiAttachment {
  fileId: string
  name: string
  contentType: string
  size: number
  family: string
  /** The stable link. */
  url: string
}

/** An owner's stored attachments for a public API response. */
export function ownerAttachmentsForApi(
  owner: AttachmentOwner,
  stored: readonly StoredAttachment[] | null | undefined
): ApiAttachment[] {
  return (stored ?? []).filter(isOwned).map((a) => ({
    fileId: a.fileId,
    name: a.name,
    contentType: a.contentType,
    size: a.size,
    family: a.family ?? familyFor(a.name, a.contentType),
    url: ownerFileUrl(owner, a.fileId),
  }))
}

/**
 * The files a post or a comment names in an update event: none while it is
 * held for review, as its created event waits for approval too.
 */
export function publishedAttachments(
  owner: AttachmentOwner,
  row: { attachments: readonly StoredAttachment[] | null; moderationState: string }
): { attachments?: ApiAttachment[] } {
  return row.moderationState === 'published'
    ? { attachments: ownerAttachmentsForApi(owner, row.attachments) }
    : {}
}

function notFound(): NotFoundError {
  return new NotFoundError('FILE_NOT_FOUND', 'File not found')
}

/**
 * The attachments an owner stores, for a reader who may see the owner. Throws
 * NotFoundError for every refusal, so a reader who may not see a post learns
 * nothing about it.
 */
async function storedAttachmentsFor(
  owner: AttachmentOwner,
  actor: Actor
): Promise<OwnedAttachment[]> {
  const { assertPostViewable, assertCommentViewable } =
    await import('@/lib/server/domains/posts/post.access')
  if ('postId' in owner) {
    if (!isValidTypeId(owner.postId, 'post')) throw notFound()
    await assertPostViewable(owner.postId, actor)
    const [row] = await db
      .select({ attachments: posts.attachments })
      .from(posts)
      .where(eq(posts.id, owner.postId))
      .limit(1)
    return (row?.attachments ?? []).filter(isOwned)
  }
  if (!isValidTypeId(owner.commentId, 'post_comment')) throw notFound()
  await assertCommentViewable(owner.commentId, actor)
  const [row] = await db
    .select({
      attachments: postComments.attachments,
      moderationState: postComments.moderationState,
      principalId: postComments.principalId,
    })
    .from(postComments)
    .where(eq(postComments.id, owner.commentId))
    .limit(1)
  // The comment list's rule (post.public.detail.ts): the team reads every
  // comment, everyone else the published ones and their own held ones.
  const readable =
    !!row &&
    (isTeamActor(actor) ||
      row.moderationState === 'published' ||
      (row.moderationState === 'pending' &&
        !!actor.principalId &&
        row.principalId === actor.principalId))
  if (!readable) throw notFound()
  return (row.attachments ?? []).filter(isOwned)
}

/** The file rows an owner holds, by id. The row says where each object is now. */
async function ownedFileRows(owner: AttachmentOwner, onlyId?: FileId) {
  const rows = await db
    .select({ id: files.id, storageKey: files.storageKey, meta: files.meta })
    .from(files)
    .where(
      and(
        'postId' in owner ? eq(files.postId, owner.postId) : eq(files.commentId, owner.commentId),
        isNull(files.deletedAt),
        onlyId ? eq(files.id, onlyId) : undefined
      )
    )
  return new Map(rows.map((r) => [r.id as string, r]))
}

function keyOf(
  row: { storageKey: string; meta: { thumbKey?: string; renditionKey?: string } | null },
  variant?: FileVariant
): string | null {
  if (!variant) return row.storageKey
  return (variant === 'thumb' ? row.meta?.thumbKey : row.meta?.renditionKey) ?? null
}

function mint(key: string | null, ttlSeconds: number): string | null {
  const link = getPublicUrlOrNull(key, { ttlSeconds })
  return link ? toUserContentUrl(link) : null
}

/** A file an owner carries, as the reader was let through to it. */
export interface OwnerFileLink {
  /** A storage link that lasts `ttlSeconds`. */
  url: string
  /** The file's own name. */
  name: string
}

/**
 * Check `actor` may see the owner and that the owner carries `fileId`, then
 * mint a short storage link for it. Throws NotFoundError for a missing owner,
 * a reader who may not see it, a file it does not carry, or a variant the file
 * does not have.
 */
export async function resolveOwnerFileLink(
  owner: AttachmentOwner,
  fileId: string,
  actor: Actor,
  options: { variant?: FileVariant; ttlSeconds?: number } = {}
): Promise<OwnerFileLink> {
  if (!isValidTypeId(fileId, 'file')) throw notFound()
  const stored = await storedAttachmentsFor(owner, actor)
  const snapshot = stored.find((a) => a.fileId === fileId)
  if (!snapshot) throw notFound()
  const row = (await ownedFileRows(owner, fileId as FileId)).get(fileId)
  if (!row) throw notFound()
  const url = mint(keyOf(row, options.variant), options.ttlSeconds ?? REDIRECT_LINK_SECONDS)
  if (!url) throw notFound()
  return { url, name: snapshot.name }
}

/**
 * An owner's attachments with storage links the file viewer can read from
 * (ranges, and through this origin), for a reader who may see the owner.
 * Never for a loader or a cache: the links last `VIEWER_LINK_SECONDS`.
 */
export async function freshOwnerAttachments(
  owner: AttachmentOwner,
  actor: Actor,
  ttlSeconds: number = VIEWER_LINK_SECONDS
): Promise<ClientAttachment[]> {
  const stored = await storedAttachmentsFor(owner, actor)
  if (stored.length === 0) return []
  const rows = await ownedFileRows(owner)
  return stored.flatMap((a) => {
    const row = rows.get(a.fileId)
    if (!row) return []
    const out = forClient(a, (variant) => mint(keyOf(row, variant), ttlSeconds))
    return out.url ? [out] : []
  })
}
