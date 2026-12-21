import type { IntermediateComment, IntermediateData } from '../schema/types'

export function normalizeText(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, ' ')
}

function minuteKey(ts: Date | string | null | undefined): string {
  if (!ts) return ''
  const d = ts instanceof Date ? ts : new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 16)
}

export function commentDedupKey(
  content: string,
  createdAt: Date | string | null | undefined,
  isPrivate = false,
  parentId?: string | null
): string | null {
  const min = minuteKey(createdAt)
  if (!min) return null
  return JSON.stringify([isPrivate, parentId ?? '', normalizeText(content), min])
}

// Validate the entire graph before the first network call, including dry runs.
// A missing ID on a standalone comment is valid. Equal timestamps do not
// identify comments, and only an explicit ID can be used as a parent.
export function orderedComments(
  data: IntermediateData,
  incremental = false
): IntermediateComment[] {
  if (incremental) {
    for (const kind of ['posts', 'comments', 'notes'] as const) {
      for (const [i, row] of data[kind].entries())
        if (!row.createdAt)
          throw Error(`--incremental needs created_at in ${kind} at record ${i + 1}.`)
    }
  }
  const posts = new Set<string>()
  for (const [i, post] of data.posts.entries()) {
    if (posts.has(post.id)) throw Error(`Duplicate post ID at record ${i + 1}.`)
    posts.add(post.id)
    if (!post.board) throw Error(`Post ${i + 1} needs a board. Supply a board column or --board.`)
    if (post.moderation && post.moderation !== 'published')
      throw Error(
        `Post ${i + 1} is not published. The REST importer cannot preserve that moderation state.`
      )
  }
  for (const kind of ['comments', 'votes', 'notes'] as const) {
    for (const [i, row] of data[kind].entries()) {
      if (!posts.has(row.postId))
        throw Error(`Unknown post in ${kind} at record ${i + 1}. Include its posts CSV.`)
    }
  }
  if (incremental) {
    const keys = new Set<string>()
    const unique = (post: string, key: string | null) => {
      const id = JSON.stringify([post, key])
      if (keys.has(id))
        throw Error(
          'Ambiguous incremental comment or note. Review repeated bodies at the same time under the same parent.'
        )
      keys.add(id)
    }
    for (const c of data.comments)
      unique(c.postId, commentDedupKey(c.body, c.createdAt, c.isPrivate, c.parentId))
    for (const n of data.notes) unique(n.postId, commentDedupKey(n.body, n.createdAt, true))
  }
  const ids = new Map<string, IntermediateComment>()
  for (const [i, c] of data.comments.entries()) {
    if (!c.id) continue
    if (ids.has(c.id)) throw Error(`Duplicate comment ID at record ${i + 1}.`)
    ids.set(c.id, c)
  }
  const sorted: IntermediateComment[] = []
  const done = new Set<IntermediateComment>()
  for (const [i, row] of data.comments.entries()) {
    const stack: IntermediateComment[] = []
    const visiting = new Set<IntermediateComment>()
    let cursor = row
    while (!done.has(cursor)) {
      if (visiting.has(cursor)) throw Error(`Cyclic comment thread at record ${i + 1}.`)
      visiting.add(cursor)
      stack.push(cursor)
      if (!cursor.parentId) break
      const parent = ids.get(cursor.parentId)
      if (!parent || parent.postId !== row.postId)
        throw Error(`Missing or unrelated parent comment at record ${i + 1}.`)
      if (parent.isPrivate && !cursor.isPrivate)
        throw Error(`A public reply to a private comment needs review at record ${i + 1}.`)
      cursor = parent
    }
    while (stack.length) {
      const current = stack.pop()!
      done.add(current)
      sorted.push(current)
    }
  }
  return sorted
}
