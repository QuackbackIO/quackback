import type { z } from 'zod'
import type { TicketId, PostId, TicketExternalLinkId } from '@quackback/ids'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { db, and, eq, integrationSyncOperations as operations } from '@/lib/server/db'
import { getIntegration } from '@/lib/server/integrations'
import { externalStatuses } from '@/lib/server/integrations/remote-lookup'
import { publicSyncResult, SyncRequestError } from '@/lib/server/integrations/sync/errors'
import { syncSourceForActor } from '@/lib/server/integrations/sync/eligibility'
import { assertPostViewable } from '../posts/post.access'
import { getPostExternalLinks } from '../posts/post.cascade-delete'
import { assertTicketVisible } from '../tickets/ticket.service'
import { reviewIssue } from '../tickets/issue-review'
import * as issues from '../tickets/ticket-external-links.service'
import { keyInitiator } from '../api-keys/continued-authority'
import { parseTypeId } from './validation'
import { validatedQuery } from './query'
import type { ApiAuthContext } from './auth'
import { serviceActorFromApiAuth as actor } from './service-actor'
import {
  issuePreview,
  issueProvider,
  issueSearch,
  type issueCreate,
  type issueReference,
} from './issues-contract'
import { syncId } from './integration-sync-contract'

const ticket = (raw: string) => parseTypeId<TicketId>(raw, 'ticket', 'ticket ID')
function ticketLink(row: issues.TicketExternalLinkDTO) {
  const { externalUrl: _url, ...details } = row
  return { ...details, createdAt: row.createdAt.toISOString() }
}

export async function listTicketIssues(auth: ApiAuthContext, raw: string) {
  const id = ticket(raw)
  await assertTicketVisible(id, actor(auth))
  const [links, trackers] = await Promise.all([
    issues.listTicketExternalLinks(id),
    (await import('../../integrations/manual-links')).listLinkableTrackers(),
  ])
  return { links: links.map(ticketLink), trackers }
}
export async function linkIssue(
  auth: ApiAuthContext,
  raw: string,
  input: z.infer<typeof issueReference>
) {
  return ticketLink(
    await issues.linkTicketToIssue(ticket(raw), input.reference, actor(auth), input.provider)
  )
}
export async function removeIssue(auth: ApiAuthContext, raw: string, linkId: string) {
  const id = parseTypeId<TicketExternalLinkId>(
    linkId,
    'ticket_external_link',
    'ticket issue link ID'
  )
  await issues.unlinkTicketIssue(ticket(raw), id, actor(auth))
  return { id }
}
export async function previewIssue(auth: ApiAuthContext, raw: string, url: URL) {
  const { provider, message } = validatedQuery(url, issuePreview)
  const id = ticket(raw),
    who = actor(auth)
  if (!(await syncSourceForActor({ sourceType: 'ticket', sourceId: id }, who)))
    throw new NotFoundError('TICKET_NOT_FOUND', 'Ticket unavailable')
  const integration = await issues.getActiveTrackerIntegration(provider)
  if (!integration) throw new ValidationError('NOT_CONFIGURED', 'Connect the tracker first.')
  return reviewIssue(id, integration, message, who)
}
export async function sendIssue(
  auth: ApiAuthContext,
  raw: string,
  input: z.infer<typeof issueCreate>
) {
  const { provider, ...review } = input
  return issues.createIssueForTicket(ticket(raw), provider, actor(auth), {
    who: keyInitiator(auth.apiKey),
    ...review,
  })
}
export async function issueStatus(auth: ApiAuthContext, raw: string, operationId: string) {
  const id = ticket(raw)
  if (!syncId.safeParse(operationId).success)
    throw new ValidationError('INVALID_ID', 'Supply an operation UUID.')
  await assertTicketVisible(id, actor(auth))
  const item = await db.query.integrationSyncOperations.findFirst({
    where: and(
      eq(operations.id, operationId),
      eq(operations.sourceType, 'ticket'),
      eq(operations.sourceId, id),
      eq(operations.kind, 'create'),
      eq(operations.direction, 'outbound')
    ),
    columns: { id: true, state: true, provider: true, updatedAt: true },
  })
  if (!item) throw new NotFoundError('NOT_FOUND', 'Issue operation unavailable')
  return {
    operationId: item.id,
    state: item.state,
    provider: item.provider,
    updatedAt: item.updatedAt.toISOString(),
  }
}
export async function listPostIssues(auth: ApiAuthContext, raw: string) {
  const id = parseTypeId<PostId>(raw, 'post', 'post ID')
  await assertPostViewable(id, actor(auth))
  return (await getPostExternalLinks(id, [...auth.permissions])).links.map(
    ({ externalUrl: _url, ...link }) => link
  )
}

export async function statuses(url: URL) {
  const { provider } = validatedQuery(url, issueProvider)
  if (!getIntegration(provider)?.listExternalStatuses)
    throw new ValidationError('NOT_SUPPORTED', 'This provider does not list statuses.')
  return (await publicSyncResult(() => externalStatuses(provider))).map(({ id, name }) => ({
    id,
    name,
  }))
}
export async function search(url: URL) {
  const { provider, query } = validatedQuery(url, issueSearch)
  if (!getIntegration(provider)?.externalLinks?.search)
    throw new ValidationError(
      'NOT_SUPPORTED',
      'Search is unavailable. Use an issue reference to link an existing issue.'
    )
  const { searchTracker } = await import('../../integrations/manual-links')
  const matches = await publicSyncResult(async () => {
    try {
      return await searchTracker(provider, query)
    } catch (error) {
      if (error instanceof ValidationError && error.code === 'NOT_CONFIGURED')
        throw new SyncRequestError(
          'SYNC_CONNECTION_UNAVAILABLE',
          'Connect the tracker and choose a destination first.'
        )
      if (error instanceof ValidationError && error.code === 'CONNECTION_CHANGED')
        throw new SyncRequestError(
          'SYNC_CONNECTION_CHANGED',
          'Check the tracker connection and try again.'
        )
      throw error
    }
  })
  return matches.map(({ externalId, displayId, title }) => ({
    externalId,
    displayId: displayId ?? null,
    title,
  }))
}
