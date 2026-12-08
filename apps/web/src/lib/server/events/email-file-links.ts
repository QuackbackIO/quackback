/**
 * The files an email about a post or a comment lists: each one's name, size
 * and stable link, made absolute on the feedback section's address, where the
 * email's own link to the post goes too.
 *
 * A stable link is checked against the reader's right to see the post or
 * comment on every request (`domains/files/files.owner-route.ts`): a reader
 * signed out on that host is asked to sign in, and one signed in without
 * access gets a 404. Nothing here ever carries a
 * storage link or a read token: only links in the stable link's own shape are
 * kept.
 */
import type { EmailFileLink } from '@quackback/email'
import type { PostCommentId, PostId } from '@quackback/ids'
import { db, eq, postComments, posts } from '@/lib/server/db'
import { ownerAttachmentsForApi } from '@/lib/server/domains/files/files.links'
import { formatBytes } from '@/lib/shared/files/file-types'
import { sectionUrl, type SectionOrigins } from '@/lib/shared/section-links'

/**
 * The most files one email lists: a post or a comment carries no more. The
 * email package's template caps at its own MAX_EMAIL_FILE_LINKS too; this module
 * takes only types from that package, so suites that replace it with a bare
 * double can still load the target builders.
 */
const MAX_FILES_LISTED = 10

/** A stable link, relative to the workspace's address: `/api/files/<post|comment>/<owner>/<file>`. */
const STABLE_LINK = /^\/api\/files\/(post|comment)\/[\w-]+\/[\w-]+$/

/** The fields of an attachment an email reads (an event's or the API's shape). */
interface LinkedFile {
  name: string
  size: number
  url: string
}

/** At most {@link MAX_FILES_LISTED} files, each by its stable link made absolute. */
export function emailFileLinks(
  files: readonly LinkedFile[] | null | undefined,
  origins: SectionOrigins
): EmailFileLink[] {
  return (files ?? [])
    .filter((f) => STABLE_LINK.test(f.url))
    .slice(0, MAX_FILES_LISTED)
    .map((f) => ({
      name: f.name,
      sizeLabel: formatBytes(f.size),
      url: sectionUrl('feedback', f.url, origins),
    }))
}

/** `{ attachments }` for an email's config when there are any; nothing otherwise. */
export function fileLinksConfig(links: EmailFileLink[]): { attachments?: EmailFileLink[] } {
  return links.length > 0 ? { attachments: links } : {}
}

/**
 * A comment's files, as its body is shown: only while it is published and not
 * deleted. A private (team-only) comment's files are listed only when the
 * caller has already kept the email to teammates (`includePrivate`).
 */
export async function commentFileLinksForEmail(
  commentId: PostCommentId,
  origins: SectionOrigins,
  { includePrivate = false }: { includePrivate?: boolean } = {}
): Promise<EmailFileLink[]> {
  const [row] = await db
    .select({
      attachments: postComments.attachments,
      moderationState: postComments.moderationState,
      deletedAt: postComments.deletedAt,
      isPrivate: postComments.isPrivate,
    })
    .from(postComments)
    .where(eq(postComments.id, commentId))
    .limit(1)
  if (!row || row.deletedAt || row.moderationState !== 'published') return []
  if (row.isPrivate && !includePrivate) return []
  return emailFileLinks(ownerAttachmentsForApi({ commentId }, row.attachments), origins)
}

/** A post's files, only while it is published and not deleted. */
export async function postFileLinksForEmail(
  postId: PostId,
  origins: SectionOrigins
): Promise<EmailFileLink[]> {
  const [row] = await db
    .select({
      attachments: posts.attachments,
      moderationState: posts.moderationState,
      deletedAt: posts.deletedAt,
    })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1)
  if (!row || row.deletedAt || row.moderationState !== 'published') return []
  return emailFileLinks(ownerAttachmentsForApi({ postId }, row.attachments), origins)
}
