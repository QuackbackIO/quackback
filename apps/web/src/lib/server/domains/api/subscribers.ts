import type { z } from 'zod'
import type {
  PrincipalId,
  StatusIncidentSubscriptionId,
  StatusSubscriptionRequestId,
} from '@quackback/ids'
import { db, principal, and, eq, ne } from '@/lib/server/db'
import { NotFoundError, ForbiddenError } from '@/lib/shared/errors'
import { recordAuditEvent } from '@/lib/server/audit/log'
import * as updates from '../changelog/changelog-subscription.service'
import * as status from '../status'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import { validatedQuery } from './query'
import { parseTypeId, parseOptionalTypeId } from './validation'
import {
  subscriberFilters,
  subscriberPage,
  type ownChoice,
  type choice,
  type importSubscribers,
  type singleSubscriber,
} from './subscribers-contract'

export function importChangelog(input: z.infer<typeof importSubscribers>) {
  return updates.importChangelogSubscribersFromEmails(input.emails)
}
export function importStatus(input: z.infer<typeof importSubscribers>) {
  return status.importStatusSubscribersFromEmails(input.emails)
}
export function addStatus(input: z.infer<typeof singleSubscriber>) {
  return status.addStatusSubscriberByEmail(input.email)
}

export async function removeStatus(auth: ApiAuthContext, value: string, headers: Headers) {
  const principalId = parseTypeId<PrincipalId>(value, 'principal')
  const { removed } = await status.removeStatusSubscriberByAdmin(principalId)
  if (removed)
    await recordAuditEvent({
      event: 'status.subscriber.removed',
      actor: apiKeyAuditActor(auth),
      headers,
      target: { type: 'principal', id: principalId },
    })
  return { removed }
}
export async function statusCounts() {
  const [counts, pending] = await Promise.all([
    status.getStatusSubscriptionCounts(),
    status.countPendingSubscriptionRequests(),
  ])
  return { ...counts, pending }
}
export async function statusSubscribers(url: URL) {
  const fields = validatedQuery(url, subscriberFilters)
  parseOptionalTypeId(fields.cursor, 'status_sub')
  const page = await status.listStatusSubscriptions(fields)
  return { data: page.items, pagination: { cursor: page.nextCursor, hasMore: page.hasMore } }
}
function windowed<T extends { id: string }>(rows: T[], limit: number) {
  const data = rows.slice(0, limit)
  const hasMore = rows.length > limit
  return { data, pagination: { cursor: hasMore ? data.at(-1)!.id : null, hasMore } }
}
export async function incidentFollows(url: URL) {
  const { limit, cursor } = validatedQuery(url, subscriberPage)
  return windowed(
    await status.listOpenIncidentFollows(
      limit + 1,
      parseOptionalTypeId<StatusIncidentSubscriptionId>(cursor, 'status_inc_sub')
    ),
    limit
  )
}
export async function pendingSubscriptions(url: URL) {
  const { limit, cursor } = validatedQuery(url, subscriberPage)
  return windowed(
    await status.listPendingSubscriptionRequests(
      limit + 1,
      parseOptionalTypeId<StatusSubscriptionRequestId>(cursor, 'status_sub_req')
    ),
    limit
  )
}
export async function removeSubscriptionRequest(id: string) {
  return status.deletePendingSubscriptionRequest(
    parseTypeId<StatusSubscriptionRequestId>(id, 'status_sub_req')
  )
}

async function person(value: string) {
  const id = parseTypeId<PrincipalId>(value, 'principal')
  const [row] = await db
    .select({ id: principal.id })
    .from(principal)
    .where(and(eq(principal.id, id), ne(principal.type, 'service')))
    .limit(1)
  if (!row) throw new NotFoundError('NOT_FOUND', 'Person not found.')
  return row.id
}
function owner(auth: ApiAuthContext) {
  if (!auth.scopePrincipalId) throw new ForbiddenError('FORBIDDEN', 'Use a personal API key.')
  return auth.scopePrincipalId
}
export function myChangelog(auth: ApiAuthContext) {
  return updates.getChangelogSubscriptionStatus(owner(auth))
}
export async function chooseChangelog(auth: ApiAuthContext, input: z.infer<typeof ownChoice>) {
  const id = owner(auth)
  if (input.subscribed) await updates.subscribeSelfServe(id)
  else await updates.unsubscribeChangelog(id)
  return updates.getChangelogSubscriptionStatus(id)
}
export async function changelogStatus(value: string) {
  return updates.getChangelogSubscriptionStatus(await person(value))
}
export async function changeChangelogStatus(value: string, input: z.infer<typeof choice>) {
  const id = await person(value)
  if (input.subscribed) await updates.subscribeAdmin(id)
  else await updates.unsubscribeChangelog(id)
  return updates.getChangelogSubscriptionStatus(id)
}
