import { createId, type BoardId, type PostId, type PrincipalId } from '@quackback/ids'
import {
  eq,
  and,
  inArray,
  isNull,
  boards,
  posts,
  postStatuses,
  postTags,
  postTagAssignments,
  principal,
  type Transaction,
} from '@/lib/server/db'
import { ValidationError, ConflictError, NotFoundError } from '@/lib/shared/errors'
import { createPrincipals } from '@/lib/server/domains/principals/principal.factory'
import { BoardReadOnlyError } from '@/lib/server/domains/plan-limits/plan-limits.board-guard'
import { countPostsForImport } from './import-plan-limits'
import { csvRowSchema, matchExistingSlug } from './import-row-resolver'
import { digest, type FeedbackInput, type ReviewTarget } from '../api/review-contract'

export async function postDigests(tx: Transaction, ids: string[]) {
  const values = new Map<string, string>()
  if (!ids.length) return values
  const rows = await tx
    .select({
      id: posts.id,
      boardId: posts.boardId,
      title: posts.title,
      content: posts.content,
      contentJson: posts.contentJson,
      attachments: posts.attachments,
      authorId: posts.principalId,
      author: principal.displayName,
      authorType: principal.type,
      authorAccount: principal.userId,
      statusId: posts.statusId,
      voteCount: posts.voteCount,
      boardAccess: boards.access,
      boardReadOnly: boards.readOnly,
      createdAt: posts.createdAt,
      moderation: posts.moderationState,
      merged: posts.canonicalPostId,
    })
    .from(posts)
    .innerJoin(boards, eq(boards.id, posts.boardId))
    .innerJoin(principal, eq(principal.id, posts.principalId))
    .where(
      and(inArray(posts.id, ids as PostId[]), isNull(posts.deletedAt), isNull(boards.deletedAt))
    )
    .for('share')
  const tags = await tx
    .select({ id: postTagAssignments.postId, tag: postTagAssignments.tagId })
    .from(postTagAssignments)
    .where(inArray(postTagAssignments.postId, ids as PostId[]))
    .for('share')
  const byId = new Map<string, string[]>()
  for (const tag of tags) {
    const list = byId.get(tag.id) ?? []
    list.push(tag.tag)
    byId.set(tag.id, list)
  }
  for (const row of rows) values.set(row.id, digest([row, byId.get(row.id)?.sort() ?? []]))
  return values
}

export async function reviewFeedback(
  tx: Transaction,
  input: FeedbackInput,
  adding: number,
  limits: { maxPosts: number | null; open: string[] | null }
) {
  const boardId = input.boardId as BoardId
  const [board] = await tx
    .select()
    .from(boards)
    .where(and(eq(boards.id, boardId), isNull(boards.deletedAt)))
    .for('share')
  if (!board) throw new NotFoundError('IMPORT_BOARD_NOT_FOUND', 'Select an existing board.')
  if (board.readOnly || (limits.open && !limits.open.includes(boardId)))
    throw new BoardReadOnlyError()
  if (board.access.view !== (input.visibility === 'private' ? 'team' : 'anonymous'))
    throw new ConflictError(
      'IMPORT_VISIBILITY',
      'The requested visibility does not match the destination board.'
    )
  if (
    limits.maxPosts !== null &&
    adding > 0 &&
    (await countPostsForImport(tx)) + adding > limits.maxPosts
  )
    throw new ConflictError('IMPORT_QUOTA', 'The import would exceed the workspace post limit.')

  // Never create taxonomy, select a fallback board or silently drop a tag.
  const statuses = await tx
    .select()
    .from(postStatuses)
    .where(isNull(postStatuses.deletedAt))
    .for('share')
  const tags = await tx.select().from(postTags).where(isNull(postTags.deletedAt)).for('share')
  const statusBySlug = new Map(statuses.map((s) => [s.slug, s]))
  const statusNames = new Map(statuses.map((s) => [s.name.toLowerCase(), s.slug]))
  const defaultStatus = statuses.find((s) => s.isDefault)
  const tagsByName = new Map(tags.map((t) => [t.name.toLowerCase(), t]))
  const resolved = input.records.map((row, index) => {
    const parsed = csvRowSchema.safeParse({
      title: row.title,
      content: row.content,
      author_name: row.authorName,
      source_id: row.id,
      email_verified: 'false',
      vote_count: String(row.voteCount),
      created_at: row.createdAt,
    })
    if (!parsed.success || (row.createdAt && parsed.data.created_at.getTime() > Date.now()))
      throw new ValidationError('INVALID_IMPORT_ROW', `Invalid post at record ${index + 1}.`, {
        record: index + 1,
      })
    const slug = row.status && matchExistingSlug(row.status, statusBySlug, statusNames)
    const status = row.status ? (slug ? statusBySlug.get(slug) : undefined) : defaultStatus
    if (!status)
      throw new ValidationError(
        'IMPORT_STATUS',
        `Map the status of record ${index + 1} to an existing status.`,
        { record: index + 1 }
      )
    const selected = row.tags.map((name) => {
      const tag = tagsByName.get(name.trim().toLowerCase())
      if (!tag)
        throw new ValidationError(
          'IMPORT_TAG',
          `Map the tags of record ${index + 1} to existing tags.`,
          { record: index + 1 }
        )
      return tag
    })
    if (new Set(selected.map((t) => t.id)).size !== selected.length)
      throw new ValidationError('IMPORT_TAG', 'Repeated tag in one post.', { record: index + 1 })
    return { status, selected }
  })
  const destination: ReviewTarget = {
    id: boardId,
    name: board.name,
    visibility: input.visibility,
    revision: digest([
      board.id,
      board.updatedAt,
      board.access,
      board.settings,
      resolved.map((r) => [
        r.status.id,
        r.status.name,
        r.status.slug,
        r.selected.map((tag) => [tag.id, tag.name, tag.isPublic]),
      ]),
    ]),
  }

  async function create(indexes: number[], stagedAt: Date) {
    const authors = new Map<string, { id: PrincipalId; displayName: string }>()
    // Scope historical identities to this selection. Matching an email or
    // name never attaches a post to a real user's login or grants access.
    const rows = indexes.map((i) => {
      const row = input.records[i]!
      const authorKey = digest([row.authorKey, row.authorName])
      let author = authors.get(authorKey)
      if (!author) {
        author = { id: createId('principal'), displayName: row.authorName }
        authors.set(authorKey, author)
      }
      const time = row.createdAt ? new Date(row.createdAt) : stagedAt
      return {
        id: createId('post'),
        boardId,
        title: row.title,
        content: row.content,
        statusId: resolved[i]!.status.id,
        principalId: author.id,
        voteCount: row.voteCount,
        moderationState: 'published' as const,
        createdAt: time,
        updatedAt: time,
      }
    })
    if (!rows.length) return []
    await createPrincipals(
      [...authors.values()].map((a) => ({ ...a, type: 'anonymous', role: 'user' })),
      tx
    )
    await tx.insert(posts).values(rows)
    const assignments = rows.flatMap((row, j) =>
      resolved[indexes[j]!]!.selected.map((tag) => ({ postId: row.id, tagId: tag.id }))
    )
    if (assignments.length) await tx.insert(postTagAssignments).values(assignments)
    return rows.map((r) => r.id)
  }
  return { destination, create }
}
