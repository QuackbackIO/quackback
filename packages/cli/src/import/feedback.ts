import { Problem } from '../result'
import { type Mapping, type Post, Scan } from './report'
import type { Cells, Table } from './tables'
import { emailOk, family, relations, validDate } from './relationships'
import { columns } from './feedback-columns'
import { labelKey } from './mapping'

function nonnegative(value: string) {
  return /^\d+$/.test(value) && Number(value) <= 2147483647
}

// Evaluate the original fields even when the mapping omits them. A second
// column can narrow the audience, so a public flag cannot cancel a restriction.
const negativeFlags = [
  'private',
  'is_private',
  'hidden',
  'is_hidden',
  'spam',
  'is_spam',
  'archived',
  'is_archived',
  'archived_at',
  'internal',
  'is_internal',
  'internal_only',
  'staff_only',
  'deleted',
  'is_deleted',
  'deleted_at',
  'draft',
  'is_draft',
  'pending_approval',
  'is_pending_approval',
]
const positiveFlags = [
  'public',
  'is_public',
  'published',
  'is_published',
  'visible',
  'is_visible',
  'publicly_visible',
  'is_publicly_visible',
]

function restrictedField(row: Cells, type: string) {
  if (type === 'productboard' && row.state?.toLowerCase() === 'archived') return 'state'
  return (
    negativeFlags.find((key) => row[key] && !/^(?:false|no|0)$/i.test(row[key]!)) ??
    positiveFlags.find((key) => Object.hasOwn(row, key) && !/^(?:true|yes|1)$/i.test(row[key]!))
  )
}
export function feedback(scan: Scan, tables: Table[], map?: Mapping) {
  scan.unit = 'posts'
  scan.count('tables', tables.length)
  const primary = tables.filter((t) => family(t) === 'posts')
  if (!primary.length)
    throw new Problem(
      'missing_posts',
      'No parent posts were found. Select the folder with posts and related records.'
    )
  const used = new Set<string>(),
    ids = new Set<string>(),
    titles = new Set<string>(),
    supporters = new Set<string>()
  const userIdeas = new Map<string, string>()
  let noId = 0
  let countColumn = false
  for (const t of primary) {
    const get = columns(scan, t, map, used)
    if (!t.rows.length)
      scan.issue('error', 'empty_table', 'The table contains no data rows.', { file: t.file })
    for (const { cells: row, n, line, malformed } of t.rows) {
      const loc = { file: t.file, row: n, line }
      const id = get(row, 'source_id')
      const title = get(row, 'title'),
        content = get(row, 'content')
      const item = JSON.stringify([t.file, n])
      const fail = (code: string, message: string, field?: string) =>
        scan.issue('error', code, message, { ...loc, field }, item)
      const author = get(row, 'author_name'),
        email = get(row, 'author_email')
      const votes = get(row, 'vote_count'),
        created = get(row, 'created_at')
      const status = get(row, 'status'),
        board = get(row, 'board'),
        tags = get(row, 'tags')
      const moderation = [row.moderation, row.moderation_state, row.moderation_status]
      const audience = [row.visibility, row.audience, row.post_visibility, row.board_visibility]
      const restricted = restrictedField(row, scan.type)
      if (scan.type === 'uservoice' && id && row.user_id) {
        const pair = JSON.stringify([id, row.user_id])
        if (supporters.has(pair)) scan.count('repeatedAccountRows')
        supporters.add(pair)
        const signature = JSON.stringify([
          title,
          content,
          author,
          email,
          votes,
          created,
          status,
          board,
          tags,
          moderation,
          audience,
          restricted,
        ])
        if (userIdeas.has(id)) {
          if (malformed || userIdeas.get(id) !== signature)
            scan.issue(
              'error',
              'conflicting_idea',
              'The same idea ID has inconsistent fields. Resolve the differences before importing.',
              loc
            )
          continue
        }
        userIdeas.set(id, signature)
      }
      scan.count('posts')
      scan.item(item)
      if (malformed) fail('malformed_row', 'Check the number of columns, quoting and value types.')
      if (!title) fail('missing_title', 'Add a title.', 'title')
      if (title.length > 200)
        fail('title_too_long', 'Shorten the title to 200 characters or fewer.', 'title')
      if (content.length > 10000)
        fail('content_too_long', 'Shorten the post to 10,000 characters or fewer.', 'content')
      if (!author && !email)
        fail('missing_author', 'Add the author’s name or email address.', 'author')
      if (email && !emailOk(email))
        fail('invalid_email', 'Use a valid author email.', 'author_email')
      if (created && !validDate(created))
        fail(
          'invalid_date',
          'Use an ISO date such as 2026-05-01. If you include a time, include the time zone.',
          'created_at'
        )
      if (!id) {
        noId++
        scan.issue(
          'warning',
          'missing_source_ids',
          'Map a stable source ID or canonical URL. This row cannot be identified on a rerun.',
          { ...loc, field: 'source_id' },
          item
        )
      } else if (ids.has(id))
        fail('duplicate_source_id', 'This source ID has already appeared.', 'source_id')
      else ids.add(id)
      if (id && id.length > 256)
        fail('invalid_source_id', 'Source ID exceeds 256 characters.', 'source_id')
      if (votes) {
        countColumn = true
        if (nonnegative(votes)) scan.count('historicalVotes', Number(votes))
        else fail('invalid_votes', 'A vote count must be a nonnegative integer.', 'vote_count')
      }
      let mappedStatus = status
      if (status) {
        scan.statuses.add(status)
        if (map?.statuses) {
          const key = labelKey('status', status)
          if (Object.hasOwn(map.statuses, key)) mappedStatus = map.statuses[key] || status
        }
        if (mappedStatus.length > 160)
          fail('invalid_status', 'A mapped status can have up to 160 characters.', 'status')
      }
      if (author && !author.includes('@') && author.length > 200)
        fail('author_too_long', 'Use a display name of up to 200 characters.', 'author_name')
      if (tags) {
        const labels = tags
          .split(',')
          .map((v) => v.trim().toLowerCase())
          .filter(Boolean)
        if (
          labels.length > 20 ||
          labels.some((v) => v.length > 50) ||
          new Set(labels).size !== labels.length
        )
          fail(
            'invalid_tags',
            'Choose up to 20 distinct tags of at most 50 characters each.',
            'tags'
          )
      }
      if (board) scan.boards.add(board)
      const titleKey = JSON.stringify([board, title.toLowerCase()])
      if (title && titles.has(titleKey))
        scan.issue(
          'warning',
          'repeated_title',
          'Review similar titles. They are never used as an identity.',
          loc,
          item
        )
      titles.add(titleKey)
      if (
        moderation.some(
          (value, index) =>
            value &&
            !/^published$/i.test(value) &&
            !(scan.type === 'uservoice' && index === 1 && /^approved$/i.test(value))
        ) ||
        restricted ||
        audience.some((value) => value && !/^(?:public|everyone|anonymous)$/i.test(value))
      )
        scan.issue(
          'warning',
          'restricted_record',
          'Separate this record and review its visibility or moderation in the original system.',
          { ...loc, field: restricted },
          item
        )
      if (
        row.image_urls ||
        row.attachments ||
        row.attachment_urls ||
        row.image_url ||
        /!\[[^\]\n]*\]\s*\(|<\s*(?:img|video|audio|iframe|embed|object)\b/i.test(content)
      ) {
        scan.count('postsWithAttachmentReferences')
        scan.issue(
          'warning',
          'attachment_reference',
          'Attachments need a separate transfer. Review the original files.',
          loc,
          item
        )
      }
      if (
        /<\s*(?:script|style|iframe|object|embed)\b/i.test(content) ||
        /\]\(\s*(?:javascript|data|file):/i.test(content)
      )
        fail(
          'unsupported_content',
          'Remove active markup and unsupported link protocols.',
          'content'
        )
      if (scan.type === 'featurebase' || scan.type === 'canny-ideas') {
        const metrics = {
          requesters: row.requester_count || row.upvote_count,
          insights: row.insight_count,
          companiesReported: row.company_count,
          usersReported: row.user_count,
        }
        for (const [key, v] of Object.entries(metrics))
          if (v && nonnegative(v)) scan.count(key, Number(v))
      }
      const post: Post = { title, content }
      if (id) post.source_id = id
      if (email) post.author_email = email
      if (author) post.author_name = author
      if (created) post.created_at = created
      if (mappedStatus) post.status = mappedStatus
      if (board) post.board = board
      if (tags) post.tags = tags
      // Keep the original number locally to count omitted votes per batch.
      if (votes && nonnegative(votes)) post.vote_count = Number(votes)
      scan.posts.push(post)
    }
  }
  if (map && Object.keys(map.columns).some((k) => !used.has(k)))
    scan.issue(
      'error',
      'unknown_column',
      'A mapped column was not found. If a heading changed or moved, generate a new template with --write-map and review your choices.'
    )
  scan.count('boards', scan.boards.size)
  scan.count('statuses', scan.statuses.size)
  scan.coverage.votes = countColumn ? 'counts only' : 'not supplied'
  scan.coverage.sourceIds = ids.size
  if (noId) scan.coverage.withoutSourceId = noId
  if (supporters.size) scan.coverage.uniqueIdeaUserPairs = supporters.size
  if (scan.type === 'canny' || scan.type === 'canny-ideas')
    scan.coverage.selection = 'confirm filters and visible columns'
  if (scan.type === 'featurebase') scan.coverage.requesterCounts = 'separate from votes'
  relations(scan, tables, ids)
  if (map?.votes === 'none' && scan.inventory.historicalVotes)
    scan.issue(
      'warning',
      'excluded_vote_totals',
      'The mapping excludes post vote totals. To include them, set votes to counts_only and check the source again.'
    )
  if (scan.inventory.votes && countColumn)
    scan.issue(
      'warning',
      'mixed_vote_sources',
      'Named votes and totals are both present. Never add them together. Only the post totals can transfer. To exclude related tables, use --map with --posts-only.'
    )
  else if (scan.inventory.votes)
    scan.issue(
      'warning',
      'named_votes',
      'Named votes cannot transfer. The CLI does not turn voter rows into totals. To exclude related tables, use --map with --posts-only.'
    )
  if (map?.votes === 'individual' && !scan.inventory.votes)
    scan.issue(
      'error',
      'missing_voter_data',
      'The map requires individual votes but no voter rows were supplied.'
    )
}
