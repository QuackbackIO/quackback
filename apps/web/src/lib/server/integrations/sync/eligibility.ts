import {
  db,
  eq,
  integrations,
  posts,
  tickets,
  boards,
  principal,
  postComments,
  changelogEntries,
  userSegments,
  conversations,
  conversationMessages,
  sql,
} from '@/lib/server/db'
import type {
  IntegrationId,
  PostId,
  TicketId,
  PrincipalId,
  PostCommentId,
  ChangelogId,
  UserId,
} from '@quackback/ids'
import { readSyncPayload } from './ledger'
import { installationIdentity, syncHash } from './identity'
import { permissionsForPrincipal } from '@/lib/server/policy/permissions'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { linkedSyncSources, type SyncReference, type SyncSource } from './linked-sources'
import { and } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import type { SyncOperation, SyncOutcome } from './types'
import { isTestEvent } from '@/lib/server/events/test-event'
import { notTestPrincipal, notTestTicket } from '@/lib/server/test-data'
import {
  getCategoriesForEntries,
  categoryGateAllows,
} from '@/lib/server/domains/changelog/changelog-category.service'

/** Manual actions and queued retries share the same test-source boundary. */
async function isTestSyncSource(
  operation: Pick<SyncOperation, 'sourceType' | 'sourceId'>
): Promise<boolean> {
  if (operation.sourceType === 'ticket') {
    const [test] = await db
      .select({ id: tickets.id })
      .from(tickets)
      .where(
        and(eq(tickets.id, operation.sourceId as TicketId), sql`not (${notTestTicket(tickets.id)})`)
      )
      .limit(1)
    return !!test
  }
  if (operation.sourceType === 'user') {
    const [test] = await db
      .select({ id: principal.id })
      .from(principal)
      .where(
        and(
          eq(principal.userId, operation.sourceId as UserId),
          sql`not (${notTestPrincipal(principal.id)})`
        )
      )
      .limit(1)
    return !!test
  }
  return isTestEvent({ entityId: operation.sourceId, payload: {} })
}

export async function currentSyncIntegration(operation: SyncOperation) {
  const integration = await db.query.integrations.findFirst({
    where: eq(integrations.id, operation.integrationId as IntegrationId),
  })
  if (
    !integration ||
    integration.status !== 'active' ||
    installationIdentity(integration) !== operation.installation
  )
    return null
  return integration
}

/** Recheck after credential refresh/network reads, immediately before dispatch. */
export async function canDispatchSync(
  operation: SyncOperation,
  expected: typeof integrations.$inferSelect,
  sourceUpdatedAt?: Date
): Promise<boolean> {
  const current = await currentSyncIntegration(operation)
  if (!current || (await validateSyncSource(operation))) return false
  const stableConfig = (value: unknown) => {
    const { tokenExpiresAt: _expiry, ...rest } = (value ?? {}) as Record<string, unknown>
    return rest
  }
  if (syncHash(stableConfig(current.config)) !== syncHash(stableConfig(expected.config)))
    return false
  if (sourceUpdatedAt && operation.sourceType === 'post') {
    const post = await db.query.posts.findFirst({
      where: eq(posts.id, operation.sourceId as PostId),
    })
    if (!post || post.updatedAt.getTime() !== sourceUpdatedAt.getTime()) return false
  }
  return true
}

export async function syncSourceForActor(
  operation: SyncReference,
  actor: Actor
): Promise<SyncSource | null> {
  const [source] = await syncSourcesForActor([operation], actor)
  return source
}

export async function syncSourcesForActor(
  operations: readonly SyncReference[],
  actor: Actor
): Promise<(SyncSource | null)[]> {
  const linked = await linkedSyncSources(operations, actor)
  const sources: (SyncSource | null)[] = []
  // Preserve bounded concurrency for the remaining source types.
  for (let start = 0; start < operations.length; start += 5) {
    const chunk = operations.slice(start, start + 5)
    const results = await Promise.all(
      chunk.map((op, index) => {
        const source = linked[start + index]
        return source === undefined ? otherSyncSource(op, actor) : source
      })
    )
    sources.push(...results)
  }
  return sources
}

async function otherSyncSource(operation: SyncReference, actor: Actor): Promise<SyncSource | null> {
  if (await isTestSyncSource(operation)) return null
  if (operation.sourceType === 'changelog') {
    const entry = await db.query.changelogEntries.findFirst({
      where: eq(changelogEntries.id, operation.sourceId as ChangelogId),
    })
    if (!entry || entry.deletedAt || !entry.publishedAt || entry.publishedAt > new Date())
      return null
    const categories = (await getCategoriesForEntries([entry.id])).get(entry.id) ?? []
    return categoryGateAllows(categories, actor) ? { id: entry.id, title: entry.title } : null
  }
  // User/event payload details are never included in generic history previews.
  return {
    id: operation.sourceId,
    title: operation.sourceType === 'user' ? 'User data' : 'Integration event',
  }
}

export async function validateSyncSource(operation: SyncOperation): Promise<SyncOutcome | null> {
  if (await isTestSyncSource(operation))
    return { state: 'cancelled', errorCode: 'source_unavailable' }
  if (operation.requestedBy) {
    const person = await db.query.principal.findFirst({
      where: eq(principal.id, operation.requestedBy as PrincipalId),
    })
    if (!person) return { state: 'cancelled', errorCode: 'source_unavailable' }
    const role = person.role === 'admin' || person.role === 'member' ? person.role : 'user'
    const permissions = await permissionsForPrincipal(person.id, role)
    const manualPost =
      operation.sourceType === 'post' &&
      operation.kind === 'create' &&
      operation.payload &&
      readSyncPayload(operation).executor === 'post-create'
    if (
      manualPost
        ? !(
            permissions.has(PERMISSIONS.POST_VIEW_PRIVATE) &&
            permissions.has(PERMISSIONS.POST_SET_STATUS) &&
            permissions.has(PERMISSIONS.INTEGRATION_VIEW)
          )
        : !permissions.has(PERMISSIONS.INTEGRATION_MANAGE) &&
          !(operation.kind === 'archive' && permissions.has(PERMISSIONS.POST_DELETE)) &&
          !(
            operation.kind === 'create' &&
            operation.sourceType === 'ticket' &&
            permissions.has(PERMISSIONS.TICKET_ASSIGN)
          )
    ) {
      return { state: 'cancelled', errorCode: 'source_unavailable' }
    }
    const actor: Actor = {
      principalId: person.id,
      role,
      principalType: 'user',
      segmentIds: new Set(
        (
          await db
            .select({ id: userSegments.segmentId })
            .from(userSegments)
            .where(eq(userSegments.principalId, person.id))
        ).map((s) => s.id)
      ),
      permissions,
    }
    if (!(await syncSourceForActor(operation, actor)))
      return { state: 'cancelled', errorCode: 'source_unavailable' }
  }
  if (operation.kind === 'archive') return null // Explicitly captured before source deletion.
  if (operation.sourceType === 'message') {
    const message = await db.query.conversationMessages.findFirst({
      where: eq(conversationMessages.id, operation.sourceId as never),
    })
    if (
      !message ||
      message.deletedAt ||
      message.isInternal ||
      (!message.conversationId && !message.ticketId)
    )
      return { state: 'cancelled', errorCode: 'source_unavailable' }
    return validateSyncSource({
      ...operation,
      requestedBy: null,
      ...(message.ticketId
        ? { sourceType: 'ticket', sourceId: message.ticketId }
        : { sourceType: 'conversation', sourceId: message.conversationId! }),
    })
  }
  if (operation.sourceType === 'conversation') {
    const conversation = await db.query.conversations.findFirst({
      where: eq(conversations.id, operation.sourceId as never),
    })
    if (!conversation) return { state: 'cancelled', errorCode: 'source_unavailable' }
  }
  if (operation.sourceType === 'comment') {
    const comment = await db.query.postComments.findFirst({
      where: eq(postComments.id, operation.sourceId as PostCommentId),
    })
    if (
      !comment ||
      comment.deletedAt ||
      comment.isPrivate ||
      comment.moderationState !== 'published'
    )
      return { state: 'cancelled', errorCode: 'source_unavailable' }
    return validateSyncSource({
      ...operation,
      requestedBy: null,
      sourceType: 'post',
      sourceId: comment.postId,
    })
  }
  if (operation.sourceType === 'changelog') {
    const entry = await db.query.changelogEntries.findFirst({
      where: eq(changelogEntries.id, operation.sourceId as ChangelogId),
    })
    if (!entry || entry.deletedAt || !entry.publishedAt || entry.publishedAt > new Date())
      return { state: 'cancelled', errorCode: 'source_unavailable' }
  }
  if (operation.sourceType === 'post') {
    const post = await db.query.posts.findFirst({
      where: eq(posts.id, operation.sourceId as PostId),
    })
    if (!post || post.deletedAt || post.moderationState !== 'published')
      return { state: 'cancelled', errorCode: 'source_unavailable' }
    const board = await db.query.boards.findFirst({ where: eq(boards.id, post.boardId) })
    if (!board || board.deletedAt) return { state: 'cancelled', errorCode: 'source_unavailable' }
  }
  if (operation.sourceType === 'ticket') {
    const ticket = await db.query.tickets.findFirst({
      where: eq(tickets.id, operation.sourceId as TicketId),
    })
    if (!ticket || ticket.deletedAt) return { state: 'cancelled', errorCode: 'source_unavailable' }
  }
  return null
}
