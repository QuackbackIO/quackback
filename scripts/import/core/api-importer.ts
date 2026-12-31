/**
 * API-based importer
 *
 * Imports IntermediateData into Quackback purely via the REST API.
 * No database access needed — requires only a Quackback URL and API key.
 */

import { orderedComments, normalizeText, commentDedupKey } from './validate-batch'
import { QuackbackClient, StopImportError } from './quackback-client'
import type { IntermediateData, ImportResult, ImportError } from '../schema/types'
import { Progress } from './progress'

export interface ApiImportOptions {
  /** Quackback API base URL (e.g., https://app.quackback.io) */
  quackbackUrl: string
  /** Quackback admin API key */
  quackbackKey: string
  /** Pre-converted intermediate data to import */
  data: IntermediateData
  /** Validate only, don't insert */
  dryRun?: boolean
  /** Verbose output */
  verbose?: boolean
  /**
   * Top-up an instance that has been imported before. Skip rows already
   * present on the server: posts dedup by board, normalised title and UTC day,
   * comments dedup by parent, privacy, normalised content and UTC minute on a per-post
   * cache. Votes and user identify are already idempotent server-side.
   */
  incremental?: boolean
}

function dayKey(ts: Date | string | null | undefined): string {
  if (!ts) return ''
  const d = ts instanceof Date ? ts : new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 10)
}

function postDedupKey(
  boardId: string,
  title: string,
  createdAt: Date | string | null | undefined
): string | null {
  const day = dayKey(createdAt)
  if (!day) return null
  return `${boardId}|${normalizeText(title)}|${day}`
}

interface CreatedRecord {
  id: string
  createdAt?: string
  principalId?: string
  isPrivate?: boolean
}

// Older servers can ignore an import-mode request and credit the key owner.
// Verify before recording the ID or writing anything that depends on it.
async function verifyCreated(
  client: QuackbackClient,
  record: CreatedRecord,
  source: { createdAt?: string; authorEmail?: string; isPrivate?: boolean },
  authorPrincipalId: string | undefined,
  kind: 'post' | 'comment' | 'note',
  row: number
) {
  const stop = new StopImportError(
    'Cannot confirm the imported ' +
      kind +
      ' at record ' +
      row +
      '. The server may have ignored an override. Check admin access and the last write before retrying.'
  )
  if (!record?.id) throw stop
  if (source.createdAt && Date.parse(record.createdAt ?? '') !== Date.parse(source.createdAt))
    throw stop
  if ((kind === 'note' || source.isPrivate) && record.isPrivate !== true) throw stop
  if (!authorPrincipalId) return
  if (kind !== 'post' || record.principalId !== undefined) {
    if (record.principalId !== authorPrincipalId) throw stop
    return
  }
  // The post create receipt may not include a principal ID. Compare the
  // email on the resulting post, without copying it to a diagnostic.
  const result = await client
    .get<{ data: { authorEmail?: string | null } }>(
      '/api/v1/posts/' + encodeURIComponent(record.id)
    )
    .catch(() => {
      throw stop
    })
  if (
    !source.authorEmail ||
    result.data?.authorEmail?.toLowerCase() !== source.authorEmail.toLowerCase()
  )
    throw stop
}

interface ExistingComment {
  id: string
  content: string
  createdAt: string
  isPrivate?: boolean
  parentId?: string | null
  replies?: ExistingComment[]
}

function flattenComments(cs: ExistingComment[]): ExistingComment[] {
  return cs.flatMap((c) => [c, ...flattenComments(c.replies ?? [])])
}

interface IdMap {
  /** External source ID → Quackback post ID */
  posts: Map<string, string>
  /** External source comment ID → Quackback comment ID */
  comments: Map<string, string>
  /** Email → Quackback principal ID */
  users: Map<string, string>
}

/**
 * Run a full import via the Quackback REST API
 */
export async function runApiImport(options: ApiImportOptions): Promise<ImportResult> {
  const progress = new Progress(options.verbose ?? false)
  const startTime = Date.now()
  const errors: ImportError[] = []

  const result: ImportResult = {
    posts: { imported: 0, skipped: 0, errors: 0 },
    comments: { imported: 0, skipped: 0, errors: 0 },
    votes: { imported: 0, skipped: 0, errors: 0 },
    notes: { imported: 0, skipped: 0, errors: 0 },
    changelogs: { imported: 0, skipped: 0, errors: 0 },
    duration: 0,
    errors: [],
  }

  const { data } = options
  const sortedComments = orderedComments(data, options.incremental)

  const unattributed = [...data.posts, ...data.comments].filter((row) => !row.authorEmail).length
  if (unattributed)
    progress.warn(
      `${unattributed} posts or comments without author_email will be attributed to the importing account.`
    )
  if (data.posts.some((row) => row.voteCount))
    progress.warn('vote_count is ignored. Only individual rows in --votes create proxy votes.')
  if (data.posts.some((row) => row.roadmap || row.response || row.responseBy || row.responseAt))
    progress.warn('Roadmap and official response fields are not transferred by this importer.')
  if (data.comments.some((row) => row.isStaff))
    progress.warn(
      'is_staff does not change team membership or comment visibility. Check is_private.'
    )
  if (options.dryRun) {
    progress.info('[DRY RUN] Skipping Quackback API calls')
    logDryRunSummary(data, progress)
    result.duration = Date.now() - startTime
    progress.summary(result)
    return result
  }

  // Create Quackback client
  const qb = new QuackbackClient({
    baseUrl: options.quackbackUrl,
    apiKey: options.quackbackKey,
    importMode: true,
  })

  const idMap: IdMap = {
    posts: new Map(),
    comments: new Map(),
    users: new Map(),
  }

  // Dedup state, only populated when options.incremental is set
  const existingPostByKey = new Map<string, string>()
  const deletedPostKeys = new Set<string>()
  const ambiguousPostKeys = new Set<string>()
  const preExistingPostIds = new Set<string>()
  // Per-post: dedupKey -> Quackback comment id. Stored as a map (not a set) so
  // that when a UV comment is matched against an existing one, we can register
  // idMap.comments for it and let new replies under that parent attach.
  const existingCommentsByPost = new Map<string, Map<string, string>>()

  async function getExistingComments(postId: string): Promise<Map<string, string>> {
    const cached = existingCommentsByPost.get(postId)
    if (cached) return cached
    const resp = await qb.get<{ data: ExistingComment[] }>(`/api/v1/posts/${postId}/comments`)
    const flat = flattenComments(resp.data ?? [])
    const byKey = new Map<string, string>()
    for (const c of flat) {
      const k = commentDedupKey(c.content, c.createdAt, c.isPrivate, c.parentId)
      // A second match means the caller cannot identify the parent.
      if (k) byKey.set(k, byKey.has(k) ? '' : c.id)
    }
    existingCommentsByPost.set(postId, byKey)
    return byKey
  }

  async function resolveAuthorPrincipal(email: string | undefined): Promise<string | undefined> {
    if (!email) return undefined
    const key = email.toLowerCase()
    const cached = idMap.users.get(key)
    if (cached) return cached
    const resp = await qb.post<{ data: { principalId: string } }>('/api/v1/users/identify', {
      email,
      // Omitting the name preserves an existing customer's profile. The
      // identify endpoint chooses a default only when it creates a user.
    })
    // Omitting the author on a failed lookup would credit the API key owner.
    if (!resp.data?.principalId) throw Error('User identification returned no principal ID.')
    idMap.users.set(key, resp.data.principalId)
    return resp.data.principalId
  }

  if (options.incremental) {
    progress.start('Pre-fetching existing posts for dedup')
    // The REST API returns *only* restorable rows for showDeleted=true.
    // Read both lists. Do not attach votes or replies to deleted targets.
    type Snapshot = {
      id: string
      boardId: string
      title: string
      createdAt: string
    }
    for (const p of await qb.listAll<Snapshot>('/api/v1/posts', { showDeleted: 'true' })) {
      const key = postDedupKey(p.boardId, p.title, p.createdAt)
      if (key) deletedPostKeys.add(key)
    }
    const existing = await qb.listAll<Snapshot>('/api/v1/posts')
    for (const p of existing) {
      const key = postDedupKey(p.boardId, p.title, p.createdAt)
      if (!key) continue
      if (existingPostByKey.has(key) || deletedPostKeys.has(key)) ambiguousPostKeys.add(key)
      existingPostByKey.set(key, p.id)
    }
    progress.success(`Loaded ${existing.length} existing posts (${existingPostByKey.size} keyed)`)
  }

  // Used to gate authorPrincipalId on note imports: createComment rejects
  // private comments from non-team principals (PRIVATE_COMMENT_FORBIDDEN), so
  // we only attribute notes when the author email is a known team member.
  const teamMemberEmails = new Set<string>()
  if (
    data.notes.some((n) => n.authorEmail) ||
    data.comments.some((c) => c.isPrivate && c.authorEmail)
  ) {
    const members = await qb.listAll<{ id: string; email: string | null }>('/api/v1/members')
    for (const m of members) {
      if (m.email) teamMemberEmails.add(m.email.toLowerCase())
    }
    if (
      data.comments.some(
        (c) => c.isPrivate && c.authorEmail && !teamMemberEmails.has(c.authorEmail.toLowerCase())
      )
    )
      throw Error(
        'A private comment author is not a known team member. Review author_email before importing.'
      )
  }
  const notesByImporter = data.notes.filter(
    (n) => !n.authorEmail || !teamMemberEmails.has(n.authorEmail.toLowerCase())
  ).length
  if (notesByImporter)
    progress.warn(
      `${notesByImporter} notes without a matching team member will be attributed to the importing account.`
    )

  // Resolve every destination before the first write, including user identification.
  progress.start('Resolving boards and statuses')
  const existingBoards = await qb.listAll<{ id: string; slug: string; name: string }>(
    '/api/v1/boards'
  )
  const boardMap = destinationIndex(existingBoards)

  const existingStatuses = await qb.listAll<{ id: string; slug: string; name: string }>(
    '/api/v1/statuses'
  )
  const statusMap = destinationIndex(existingStatuses)

  // Resolve tags
  const existingTags = await qb.listAll<{ id: string; name: string }>('/api/v1/tags')
  const tagMap = destinationIndex(existingTags)
  progress.success(
    `Boards: ${existingBoards.length}, Statuses: ${existingStatuses.length}, Tags: ${existingTags.length}`
  )

  const incoming = new Set<string>()
  const mappings = data.posts.map((post, i) => {
    const board = post.board?.toLowerCase() ?? ''
    const boardId = boardMap.has(board) ? boardMap.get(board) : boardMap.get(toSlug(board))
    if (!boardId)
      throw Error(`Unknown or ambiguous board at post ${i + 1}. Supply an existing board slug.`)
    const statusId = post.status ? statusMap.get(post.status.toLowerCase()) : undefined
    if (post.status && !statusId)
      throw Error(`Unknown or ambiguous status at post ${i + 1}. Use a destination status slug.`)
    const tagIds = new Set<string>()
    for (const label of post.tags?.split(',') ?? []) {
      if (!label.trim()) continue
      const id = tagMap.get(label.trim().toLowerCase())
      if (!id)
        throw Error(
          `Unknown or ambiguous tag at post ${i + 1}. Create or map the tag before importing.`
        )
      tagIds.add(id)
    }
    const key = options.incremental ? postDedupKey(boardId, post.title, post.createdAt) : null
    if (key) {
      if (ambiguousPostKeys.has(key) || incoming.has(key))
        throw Error(
          `Ambiguous incremental match at post ${i + 1}. The board, title and creation day must identify one post.`
        )
      incoming.add(key)
    }
    return { boardId, statusId, tagIds: [...tagIds], key }
  })

  // Identify users
  if (data.users.length > 0) {
    progress.start(`Identifying ${data.users.length} users`)
    let identified = 0
    for (const user of data.users) {
      try {
        const resp = await qb.post<{ data: { principalId: string } }>('/api/v1/users/identify', {
          email: user.email,
          ...(user.name && { name: user.name }),
        })
        idMap.users.set(user.email.toLowerCase(), resp.data.principalId)
        identified++
      } catch (err) {
        if (err instanceof StopImportError) throw err
        if (options.verbose) {
          progress.warn(`Failed to identify user: ${err}`)
        }
      }
    }
    progress.success(`${identified} users identified`)
  }

  // Step 3: Import posts
  if (data.posts.length > 0) {
    progress.start(`Importing ${data.posts.length} posts`)

    for (let i = 0; i < data.posts.length; i++) {
      const post = data.posts[i]
      try {
        const { boardId, statusId, tagIds, key } = mappings[i]
        if (key) {
          const existingId = existingPostByKey.get(key)
          if (!existingId && deletedPostKeys.has(key)) {
            result.posts.skipped++
            continue
          }
          if (existingId) {
            idMap.posts.set(post.id, existingId)
            preExistingPostIds.add(existingId)
            result.posts.skipped++
            continue
          }
        }

        const authorPrincipalId = await resolveAuthorPrincipal(post.authorEmail)

        const resp = await qb.post<{ data: CreatedRecord }>('/api/v1/posts', {
          boardId,
          title: post.title,
          content: post.body,
          ...(statusId && { statusId }),
          ...(tagIds.length > 0 && { tagIds }),
          ...(post.createdAt && { createdAt: new Date(post.createdAt).toISOString() }),
          ...(authorPrincipalId && { authorPrincipalId }),
        })

        await verifyCreated(qb, resp.data, post, authorPrincipalId, 'post', i + 1)
        idMap.posts.set(post.id, resp.data.id)
        result.posts.imported++

        if (options.verbose && (i + 1) % 100 === 0) {
          progress.progress(i + 1, data.posts.length, 'Posts')
        }
      } catch (err) {
        if (err instanceof StopImportError) throw err
        result.posts.errors++
        errors.push({
          type: 'post',
          externalId: post.id,
          message: err instanceof Error ? err.message : String(err),
        })
        if (options.verbose) {
          progress.warn(`Failed to import post at record ${i + 1}: ${err}`)
        }
      }
    }
    progress.success(
      `Posts: ${result.posts.imported} imported, ${result.posts.skipped} skipped, ${result.posts.errors} errors`
    )
  }

  // Step 4: Import comments (root comments first, then replies)
  if (data.comments.length > 0) {
    progress.start(`Importing ${data.comments.length} comments`)

    for (let i = 0; i < sortedComments.length; i++) {
      const comment = sortedComments[i]
      try {
        const postId = idMap.posts.get(comment.postId)
        if (!postId) {
          result.comments.skipped++
          continue
        }

        // Resolve parent comment - skip reply if parent wasn't imported
        let parentId: string | undefined
        if (comment.parentId) {
          parentId = idMap.comments.get(comment.parentId)
          if (!parentId) {
            result.comments.skipped++
            continue
          }
        }

        // Incremental dedup: only check pre-existing posts (newly created
        // posts in this run have no comments yet, so the GET would be wasted)
        if (options.incremental && preExistingPostIds.has(postId)) {
          const dedupKey = commentDedupKey(
            comment.body,
            comment.createdAt,
            comment.isPrivate,
            parentId
          )
          if (dedupKey) {
            const existingByKey = await getExistingComments(postId)
            const existingCommentId = existingByKey.get(dedupKey)
            if (existingCommentId === '')
              throw Error(
                'Ambiguous existing comment. Review repeated parent or reply matches before importing.'
              )
            if (existingCommentId) {
              // Register the mapping so new replies under this parent in the
              // current run can still resolve their parentId.
              if (comment.id) idMap.comments.set(comment.id, existingCommentId)
              result.comments.skipped++
              continue
            }
          }
        }

        const authorPrincipalId = await resolveAuthorPrincipal(comment.authorEmail)

        const resp = await qb.post<{ data: CreatedRecord }>(`/api/v1/posts/${postId}/comments`, {
          content: comment.body,
          ...(parentId && { parentId }),
          ...(comment.isPrivate && { isPrivate: true }),
          ...(comment.createdAt && { createdAt: new Date(comment.createdAt).toISOString() }),
          ...(authorPrincipalId && { authorPrincipalId }),
        })

        await verifyCreated(qb, resp.data, comment, authorPrincipalId, 'comment', i + 1)
        // Track comment ID for threading
        if (comment.id) {
          idMap.comments.set(comment.id, resp.data.id)
        }
        // Record in the per-post dedup cache so repeated rows in the same run
        // are also caught
        if (options.incremental && preExistingPostIds.has(postId)) {
          const dedupKey = commentDedupKey(
            comment.body,
            comment.createdAt,
            comment.isPrivate,
            parentId
          )
          if (dedupKey) (await getExistingComments(postId)).set(dedupKey, resp.data.id)
        }

        result.comments.imported++

        if (options.verbose && (i + 1) % 100 === 0) {
          progress.progress(i + 1, sortedComments.length, 'Comments')
        }
      } catch (err) {
        if (err instanceof StopImportError) throw err
        result.comments.errors++
        errors.push({
          type: 'comment',
          externalId: comment.postId,
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }
    progress.success(
      `Comments: ${result.comments.imported} imported, ${result.comments.skipped} skipped, ${result.comments.errors} errors`
    )
  }

  // Step 5: Import votes
  if (data.votes.length > 0) {
    progress.start(`Importing ${data.votes.length} votes`)

    for (let i = 0; i < data.votes.length; i++) {
      const vote = data.votes[i]
      try {
        const postId = idMap.posts.get(vote.postId)
        if (!postId) {
          result.votes.skipped++
          continue
        }

        const principalId = await resolveAuthorPrincipal(vote.voterEmail)
        if (!principalId) {
          result.votes.skipped++
          continue
        }

        await qb.post(`/api/v1/posts/${postId}/vote/proxy`, {
          voterPrincipalId: principalId,
          ...(vote.createdAt && { createdAt: new Date(vote.createdAt).toISOString() }),
        })

        result.votes.imported++

        if (options.verbose && (i + 1) % 500 === 0) {
          progress.progress(i + 1, data.votes.length, 'Votes')
        }
      } catch (err) {
        if (err instanceof StopImportError) throw err
        result.votes.errors++
        errors.push({
          type: 'vote',
          externalId: vote.postId,
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }
    progress.success(
      `Votes: ${result.votes.imported} imported, ${result.votes.skipped} skipped, ${result.votes.errors} errors`
    )
  }

  // Step 6: Import notes as private comments
  if (data.notes.length > 0) {
    progress.start(`Importing ${data.notes.length} notes as private comments`)

    for (let i = 0; i < data.notes.length; i++) {
      const note = data.notes[i]
      try {
        const postId = idMap.posts.get(note.postId)
        if (!postId) {
          result.notes.skipped++
          continue
        }

        if (options.incremental && preExistingPostIds.has(postId)) {
          const dedupKey = commentDedupKey(note.body, note.createdAt, true)
          if (dedupKey) {
            const existingByKey = await getExistingComments(postId)
            if (existingByKey.get(dedupKey) === '')
              throw Error(
                'Ambiguous existing private note. Check repeated matches before importing.'
              )
            if (existingByKey.has(dedupKey)) {
              result.notes.skipped++
              continue
            }
          }
        }

        // Only attribute the note to the UV author when their email is a
        // known team member. Otherwise omit authorPrincipalId so the server
        // falls back to the API-key holder (admin) — createComment rejects
        // private comments from non-team principals with PRIVATE_COMMENT_FORBIDDEN.
        const noteAuthorEmail = note.authorEmail?.toLowerCase()
        const authorPrincipalId =
          noteAuthorEmail && teamMemberEmails.has(noteAuthorEmail)
            ? await resolveAuthorPrincipal(note.authorEmail)
            : undefined

        const resp = await qb.post<{ data: CreatedRecord }>(`/api/v1/posts/${postId}/comments`, {
          content: note.body,
          isPrivate: true,
          ...(note.createdAt && { createdAt: new Date(note.createdAt).toISOString() }),
          ...(authorPrincipalId && { authorPrincipalId }),
        })

        await verifyCreated(qb, resp.data, note, authorPrincipalId, 'note', i + 1)
        if (options.incremental && preExistingPostIds.has(postId)) {
          const dedupKey = commentDedupKey(note.body, note.createdAt, true)
          if (dedupKey) (await getExistingComments(postId)).set(dedupKey, resp.data.id)
        }

        result.notes.imported++
      } catch (err) {
        if (err instanceof StopImportError) throw err
        result.notes.errors++
        errors.push({
          type: 'note',
          externalId: note.postId,
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }
    progress.success(
      `Notes: ${result.notes.imported} imported, ${result.notes.skipped} skipped, ${result.notes.errors} errors`
    )
  }

  // Step 7: Merge posts
  const mergedPosts = data.posts.filter((p) => p.mergedIntoId)
  if (mergedPosts.length > 0) {
    progress.start(`Merging ${mergedPosts.length} posts`)
    let mergeCount = 0

    for (const post of mergedPosts) {
      const duplicateId = idMap.posts.get(post.id)
      const canonicalId = idMap.posts.get(post.mergedIntoId!)
      if (!duplicateId || !canonicalId) continue

      try {
        await qb.post(`/api/v1/posts/${duplicateId}/merge`, {
          canonicalPostId: canonicalId,
        })
        mergeCount++
      } catch (err) {
        if (err instanceof StopImportError) throw err
        if (options.verbose) {
          progress.warn(`Failed to merge post ${post.id}: ${err}`)
        }
      }
    }
    progress.success(`${mergeCount} posts merged`)
  }

  // Step 8: Import changelog entries
  if (data.changelogs.length > 0) {
    progress.start(`Importing ${data.changelogs.length} changelog entries`)

    for (const entry of data.changelogs) {
      try {
        // Resolve linked post IDs
        const linkedPostIds: string[] = []
        for (const externalPostId of entry.linkedPostIds) {
          const postId = idMap.posts.get(externalPostId)
          if (postId) linkedPostIds.push(postId)
        }

        await qb.post('/api/v1/changelog', {
          title: entry.title,
          content: entry.body,
          ...(entry.publishedAt && { publishedAt: new Date(entry.publishedAt).toISOString() }),
          ...(linkedPostIds.length > 0 && { linkedPostIds }),
        })

        result.changelogs.imported++
      } catch (err) {
        if (err instanceof StopImportError) throw err
        result.changelogs.errors++
        errors.push({
          type: 'changelog',
          externalId: entry.id,
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }
    progress.success(
      `Changelog: ${result.changelogs.imported} imported, ${result.changelogs.errors} errors`
    )
  }

  result.duration = Date.now() - startTime
  result.errors = errors
  progress.summary(result)
  if (errors.length) {
    progress.warn('Check the destination before retrying. Earlier writes may have succeeded.')
    if (options.verbose)
      for (const error of errors.slice(0, 5)) progress.warn(`${error.type}: ${error.message}`)
  }

  return result
}

// A display name can shadow another record's slug. Require an unambiguous
// match instead of picking whichever destination the API returned last.
function destinationIndex(rows: { id: string; name: string; slug?: string }[]) {
  const ids = new Map<string, string | null>()
  for (const row of rows) {
    for (const label of [row.slug, row.name]) {
      if (!label) continue
      const key = label.toLowerCase()
      ids.set(key, ids.has(key) && ids.get(key) !== row.id ? null : row.id)
    }
  }
  return ids
}

function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

function logDryRunSummary(data: IntermediateData, progress: Progress): void {
  progress.info(`[DRY RUN] Would import:`)
  progress.info(`  ${data.posts.length} posts`)
  progress.info(`  ${data.comments.length} comments`)
  progress.info(`  ${data.votes.length} votes`)
  progress.info(`  ${data.notes.length} notes`)
  progress.info(`  ${data.changelogs.length} changelog entries`)
  progress.info(`  ${data.users.length} users`)

  const mergedCount = data.posts.filter((p) => p.mergedIntoId).length
  if (mergedCount > 0) {
    progress.info(`  ${mergedCount} merge relationships`)
  }
}
