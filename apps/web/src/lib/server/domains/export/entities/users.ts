/**
 * Users exporter — full people directory (users AND leads), same columns as
 * the interactive /api/export/users route.
 *
 * listPortalUsers pages one lifecycle at a time, so this exporter is a
 * stateful factory: it fills each page to the limit, crossing from 'users'
 * into 'leads' mid-page, and only returns a short page when both lifecycles
 * are exhausted (which is what tells the orchestrator to stop).
 */
import { listPortalUsers } from '@/lib/server/domains/users/user.service'
import type { PortalUserListItem } from '@/lib/server/domains/users'
import { escapeCSV } from '@/lib/server/utils/csv'
import { realEmail } from '@/lib/shared/anonymous-email'
import type { EntityExporter } from '../types'

export function createUsersExporter(): EntityExporter<PortalUserListItem> {
  let phase: 'users' | 'leads' | 'done' = 'users'
  // The first leads request can be shorter than the next one. Page numbers
  // would multiply by the *new* limit and skip the remaining leads between.
  let phaseOffset = 0

  async function fetchPage(_offset: number, limit: number): Promise<PortalUserListItem[]> {
    const out: PortalUserListItem[] = []
    while (out.length < limit && phase !== 'done') {
      const res = await listPortalUsers({
        lifecycle: phase,
        offset: phaseOffset,
        limit: limit - out.length,
      })
      out.push(...res.items)
      if (res.hasMore) {
        if (!res.items.length) throw new Error('People export could not advance')
        phaseOffset += res.items.length
      } else if (phase === 'users') {
        phase = 'leads'
        phaseOffset = 0
      } else {
        phase = 'done'
      }
    }
    return out
  }

  return {
    key: 'users',
    fileName: 'users.csv',
    pageSize: 5000,
    header:
      'name,email,verified,lifecycle,segments,joined_at,last_seen_at,post_count,comment_count,vote_count,language,detected_language',
    fetchPage,
    serialize: (u) =>
      [
        escapeCSV(u.name ?? ''),
        escapeCSV(realEmail(u.email) ?? realEmail(u.contactEmail) ?? ''),
        String(u.emailVerified),
        u.isLead ? 'lead' : 'user',
        escapeCSV(u.segments.map((s) => s.name).join(',')),
        u.joinedAt.toISOString(),
        u.lastSeenAt ? u.lastSeenAt.toISOString() : '',
        String(u.postCount),
        String(u.commentCount),
        String(u.voteCount),
        u.language.chosen ?? '',
        u.language.detected ?? '',
      ].join(','),
  }
}
