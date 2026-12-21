import type { Scan, Location } from './report'
import type { Table } from './tables'
import { basename } from 'node:path'

export const emailOk = (s: string) => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)
export function validDate(value: string) {
  const match =
    /^(\d{4})-(\d\d)-(\d\d)(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d))?$/.exec(value)
  if (
    !match ||
    (value.length > 10 && Number(value.slice(11, 13)) > 23) ||
    !Number.isFinite(Date.parse(value))
  )
    return false
  return new Date(value.slice(0, 10) + 'T00:00:00Z').toISOString().startsWith(value.slice(0, 10))
}

export function family(t: Table) {
  const file = basename(t.file)
    .toLowerCase()
    .replace(/\.[^.]+$/, '')
    .replace(/[\s-]+/g, '_')
  if (
    /(^|_)(?:comments?|replies)$/.test(file) ||
    (t.keys.includes('parent_id') && t.keys.includes('post_id') && !t.keys.includes('title'))
  )
    return 'comments'
  if (/(^|_)notes?$/.test(file) && !t.keys.includes('note_title')) return 'notes'
  if (/(^|_)(votes?|voters?|requesters?)$/.test(file) && !t.keys.includes('idea_title'))
    return 'votes'
  if (/(^|_)(?:users|authors|contacts|members)$/.test(file)) return 'users'
  if (/(^|_)(companies|accounts)$/.test(file)) return 'companies'
  if (/(^|_)(boards|tags|statuses|categories)$/.test(file)) return file.split('_').pop()!
  return 'posts'
}

export function relations(scan: Scan, tables: Table[], posts: Set<string>) {
  const comments = new Map<string, { parent: string; post: string; loc: Location }>()
  const votes = new Set<string>()
  const emails = new Set<string>()
  for (const t of tables) {
    const kind = family(t)
    if (kind === 'posts') continue
    scan.relatedTables++
    scan.relatedRecords += t.rows.length
    scan.count(kind, t.rows.length)
    for (const { cells: c, n, line, malformed } of t.rows) {
      const loc = { file: t.file, row: n, line }
      if (malformed)
        scan.issue('error', 'malformed_row', 'Column count or value structure is invalid.', loc)
      if (kind === 'users') {
        const email = (c.email || c.user_email || '').toLowerCase()
        if (email && emails.has(email))
          scan.issue(
            'warning',
            'duplicate_email',
            'Several source identities share an email address. Review them separately.',
            loc
          )
        if (email) emails.add(email)
        continue
      }
      if (!['votes', 'notes', 'comments'].includes(kind)) continue
      const post = c.post_id || c.idea_id || c.suggestion_id || c.request_id || c.post_url || ''
      if (!post || !posts.has(post))
        scan.issue(
          'error',
          'orphan_' + kind.slice(0, -1),
          'No matching source post was supplied.',
          loc
        )
      if (c.created_at && !validDate(c.created_at))
        scan.issue(
          'error',
          'invalid_date',
          'Use an ISO date with an explicit timezone for timestamps.',
          loc
        )
      if (kind === 'votes') {
        const email = c.voter_email || c.user_email || c.email
        const voter = c.voter_id || c.user_id || c.requester_id || email?.toLowerCase()
        if (!voter || (email && !emailOk(email)))
          scan.issue('error', 'invalid_voter', 'Supply a valid voter ID or email address.', loc)
        else {
          const k = JSON.stringify([post, voter])
          if (votes.has(k))
            scan.issue(
              'warning',
              'duplicate_vote',
              'This voter is already counted for the post.',
              loc
            )
          votes.add(k)
        }
        continue
      }
      if (!c.content && !c.body && !c.comment && !c.comment_text && !c.text && !c.note)
        scan.issue('error', 'missing_body', 'Supply the original message text.', loc)
      if (kind === 'notes') continue
      const id = c.id || c.comment_id || c.source_id
      const parent = c.parent_id || c.parent_comment_id || ''
      if (id && comments.has(id))
        scan.issue('error', 'duplicate_comment', 'Duplicate comment ID.', loc)
      else if (id) comments.set(id, { parent, post, loc })
      else if (parent)
        scan.issue('error', 'missing_comment_id', 'A linked reply needs its own stable ID.', loc)
      if (parent) scan.count('replies')
    }
  }
  // Walk each edge at most once, independent of the order in the export.
  const seen = new Set<string>()
  for (const [start, record] of comments) {
    if (seen.has(start)) continue
    let id = start
    const path = new Set<string>()
    while (id && !seen.has(id)) {
      const reply = comments.get(id)
      if (!reply) break
      if (path.has(id)) {
        scan.issue('error', 'reply_cycle', 'The reply chain contains a cycle.', record.loc)
        break
      }
      path.add(id)
      if (reply.parent && comments.get(reply.parent)?.post !== reply.post) {
        scan.issue(
          'error',
          'orphan_reply',
          'The parent comment is missing or belongs to another post.',
          reply.loc
        )
        break
      }
      id = reply.parent
    }
    path.forEach((x) => seen.add(x))
  }
  if (votes.size) {
    scan.coverage.namedVotes = votes.size
    scan.coverage.votes = 'individuals supplied'
  }
}
