import { db, eq, posts, type integrations } from '@/lib/server/db'
import { contentJsonToMarkdown, mentionDirectivesToText } from '@/lib/server/markdown-tiptap'
import { getBaseUrl } from '@/lib/server/config'
import type { PostId, TicketId } from '@quackback/ids'
import { getIntegration } from '../index'
import { getIntegrationAuth } from '../token-refresh'
import { syncDestination, syncHash } from './identity'
import { markSyncDispatched } from './ledger'
import { withSyncTransport } from './transport'
import type { SyncClaim, SyncOutcome } from './types'
import { canDispatchSync } from './eligibility'
import { outboundAllowed } from '../connection-destinations'

export async function executeManualCreate(
  claim: SyncClaim,
  integration: typeof integrations.$inferSelect,
  payload: Record<string, unknown>
): Promise<SyncOutcome> {
  const issues = getIntegration(integration.integrationType)?.issues
  if (!issues?.create) return { state: 'cancelled', errorCode: 'installation_changed' }
  const config = (integration.config ?? {}) as Record<string, unknown>
  // The repository chosen at request time; requests queued before targets
  // were recorded went to the connection's own repository.
  const target = (payload.target as { channelId: unknown } | undefined) ?? {
    channelId: config.channelId,
  }
  if (
    syncHash(syncDestination(target, config, getIntegration(integration.integrationType))) !==
    claim.operation.destinationKey
  )
    return { state: 'cancelled', errorCode: 'installation_changed' }
  // A ticket's automatic create asks again against the current ticket, opt-in
  // and destination. One that no longer qualifies is set aside as unavailable,
  // which a later qualifying change or a teammate's create resumes, rather
  // than closing that ticket's create in the destination for good.
  if (claim.operation.sourceType === 'ticket' && typeof payload.eventType === 'string') {
    const { ticketIssueAllowed } = await import('./tickets')
    const allowed = await ticketIssueAllowed(db, {
      integration,
      target,
      ticketId: claim.operation.sourceId,
      eventType: payload.eventType,
    })
    if (!allowed) return { state: 'cancelled', errorCode: 'source_unavailable' }
  } else if (!(await outboundAllowed(integration, target.channelId)))
    return { state: 'cancelled', errorCode: 'installation_changed' }
  let data: { title: string; bodyMarkdown: string }
  let revision: Date | undefined
  if (claim.operation.sourceType === 'post') {
    const sourceId = claim.operation.sourceId as PostId
    const post = await db.query.posts.findFirst({ where: eq(posts.id, sourceId) })
    if (!post || post.deletedAt || !claim.operation.requestedBy)
      return { state: 'cancelled', errorCode: 'source_unavailable' }
    revision = post.updatedAt
    const content = mentionDirectivesToText(contentJsonToMarkdown(post.contentJson, post.content))
    data = {
      title: post.title,
      bodyMarkdown: [
        content.slice(0, 12000),
        `Created from Quackback feedback: ${getBaseUrl()}/admin/feedback?post=${sourceId}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    }
  } else if ('approval' in payload) {
    data = { title: '', bodyMarkdown: '' }
  } else {
    const { buildTicketIssueData } = await import('@/lib/server/domains/tickets/ticket-issue-data')
    const ticket = await buildTicketIssueData(claim.operation.sourceId as TicketId)
    // A provider may render the ticket its own way (see `formatTicketIssue`).
    data = issues.formatTicketIssue?.(ticket.ticket, { integrationId: integration.id }) ?? {
      title: ticket.title,
      bodyMarkdown: ticket.bodyMarkdown,
    }
  }
  if (typeof payload.title === 'string' && payload.title.trim()) data.title = payload.title
  const credentials = await getIntegrationAuth(integration.id)
  if ('approval' in payload) {
    if (claim.operation.sourceType !== 'ticket') return { state: 'cancelled' }
    const { approvedIssueData } = await import('@/lib/server/domains/tickets/issue-review')
    const reviewed = await approvedIssueData(
      claim.operation,
      integration,
      payload.approval as import('@/lib/server/domains/tickets/issue-review').IssueApproval
    )
    if (!reviewed) return { state: 'cancelled', errorCode: 'source_unavailable' }
    data = reviewed
  }
  const auth = {
    ...credentials.config,
    ...credentials.secrets,
    accessToken: credentials.accessToken,
    channelId: target.channelId,
  }
  if (
    credentials.installation !== claim.operation.installation ||
    !(await canDispatchSync(claim.operation, integration, revision)) ||
    !(await markSyncDispatched(claim))
  )
    return { state: 'cancelled' }
  return withSyncTransport(async () => ({
    state: 'succeeded',
    result: { ...(await issues.create!({ auth, ...data })) },
  }))
}
