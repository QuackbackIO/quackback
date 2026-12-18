import type { PostExternalLinkId, PostId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  boards,
  posts,
  principal,
  postExternalLinks,
  type Transaction,
} from '@/lib/server/db'
import { can } from '@/lib/server/policy/authorize'
import { canViewPost } from '@/lib/server/policy/posts'
import { permissionsForPrincipal } from '@/lib/server/policy/permissions'
import type { Actor } from '@/lib/server/policy/types'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import {
  activeTracker,
  checkTracker,
  inspectTrackerItem,
  trackerIdentity,
} from '@/lib/server/integrations/manual-links'
import { syncSourceForActor } from '@/lib/server/integrations/sync/eligibility'
import { syncOperationKey } from '@/lib/server/integrations/sync/identity'
import { queueSyncOperation } from '@/lib/server/integrations/sync/ledger'
import { linkColumns } from '@/lib/server/integrations/tracker-items'
import { isFeaturePaused } from '@/lib/server/domains/plan-limits/plan-limits.service'

function assertEditor(actor: Actor) {
  if (
    !actor.principalId ||
    !can(actor, PERMISSIONS.POST_VIEW_PRIVATE) ||
    !can(actor, PERMISSIONS.POST_SET_STATUS) ||
    !can(actor, PERMISSIONS.INTEGRATION_VIEW)
  )
    throw new ForbiddenError('FORBIDDEN', 'You cannot change this post’s links')
  return actor.principalId
}
export async function assertPostLinkAccess(postId: PostId, actor: Actor) {
  const principalId = assertEditor(actor)
  if (!(await syncSourceForActor({ sourceId: postId, sourceType: 'post' }, actor)))
    throw new NotFoundError('POST_NOT_FOUND', 'Post unavailable')
  if (await isFeaturePaused('integrations'))
    throw new ValidationError('INTEGRATIONS_PAUSED', 'Integrations are paused')
  return principalId
}

/** Network I/O is finished before we lock. Authorize again using current assignments and board. */
async function recheck(tx: Transaction, postId: PostId, actor: Actor) {
  const principalId = assertEditor(actor)
  const [person] = await tx
    .select()
    .from(principal)
    .where(eq(principal.id, principalId))
    .for('share')
  if (!person || person.type !== 'user')
    throw new ForbiddenError('FORBIDDEN', 'Teammate unavailable')
  const role = person.role === 'admin' || person.role === 'member' ? person.role : 'user'
  const fresh = {
    ...actor,
    role,
    permissions: await permissionsForPrincipal(principalId, role, tx),
  } satisfies Actor
  assertEditor(fresh)
  const [source] = await tx
    .select({ post: posts, board: boards })
    .from(posts)
    .innerJoin(boards, eq(boards.id, posts.boardId))
    .where(eq(posts.id, postId))
    .for('share')
  if (
    !source ||
    source.post.deletedAt ||
    source.board.deletedAt ||
    source.post.moderationState !== 'published' ||
    !canViewPost(fresh, source.post, source.board).allowed
  )
    throw new NotFoundError('POST_NOT_FOUND', 'Post unavailable')
  return principalId
}

export async function linkPostToIssue(
  postId: PostId,
  type: string,
  reference: string,
  actor: Actor,
  scope?: string
) {
  await assertPostLinkAccess(postId, actor)
  const row = await activeTracker(type, scope)
  const ref = await inspectTrackerItem(row, reference)
  const { installation, destination, scope: syncScope } = trackerIdentity(row)
  return db.transaction(async (tx) => {
    const requestedBy = await recheck(tx, postId, actor)
    await checkTracker(tx, row)
    const [link] = await tx
      .insert(postExternalLinks)
      .values({
        postId,
        integrationId: row.id,
        integrationType: type,
        syncScope,
        externalId: ref.externalId,
        externalDisplayId: ref.externalDisplayId,
        externalUrl: ref.externalUrl,
        ...linkColumns(ref),
        origin: 'reference',
        createdByPrincipalId: requestedBy,
      })
      .onConflictDoNothing()
      .returning({ id: postExternalLinks.id })
    if (!link) {
      const existing = await tx.query.postExternalLinks.findFirst({
        where: and(
          eq(postExternalLinks.postId, postId),
          eq(postExternalLinks.integrationId, row.id),
          eq(postExternalLinks.externalId, ref.externalId),
          eq(postExternalLinks.syncScope, syncScope),
          eq(postExternalLinks.status, 'active')
        ),
      })
      if (!existing) throw new ValidationError('LINK_FAILED', 'Link unavailable')
      return { id: existing.id, externalDisplayId: ref.externalDisplayId }
    }
    const identity = {
      installation,
      destination,
      kind: 'link',
      sourceType: 'post',
      sourceId: postId,
      remoteId: ref.externalId,
    }
    await queueSyncOperation(
      {
        ...identity,
        operationKey: syncOperationKey(identity),
        integrationId: row.id,
        provider: type,
        direction: 'outbound',
        requestedBy,
        state: 'succeeded',
        result: {
          externalId: ref.externalId,
          externalDisplayId: ref.externalDisplayId,
          externalUrl: ref.externalUrl,
        },
        payload: { executor: 'post-create', data: {} },
      },
      tx
    )
    return { id: link.id, externalDisplayId: ref.externalDisplayId }
  })
}

export async function createIssueForPost(
  postId: PostId,
  type: string,
  title: string,
  actor: Actor,
  scope?: string
) {
  await assertPostLinkAccess(postId, actor)
  const row = await activeTracker(type, scope)
  const { installation, destination, target } = trackerIdentity(row)
  const identity = {
    installation,
    destination,
    kind: 'create',
    sourceType: 'post',
    sourceId: postId,
  }
  return db.transaction(async (tx) => {
    const requestedBy = await recheck(tx, postId, actor)
    await checkTracker(tx, row)
    // This is the automatic post.created key. Re-submission looks up the same operation;
    // uncertain deliveries can only be reconciled or verified through Sync history.
    const op = await queueSyncOperation(
      {
        ...identity,
        operationKey: syncOperationKey(identity),
        integrationId: row.id,
        provider: type,
        direction: 'outbound',
        requestedBy,
        payload: { executor: 'post-create', data: { title, target } },
      },
      tx
    )
    if (!op) throw new ValidationError('SYNC_NOT_STARTED', 'Post predates integration sync')
    return { operationId: op.id, state: op.state }
  })
}

export async function unlinkPostIssue(postId: PostId, linkId: PostExternalLinkId, actor: Actor) {
  assertEditor(actor)
  if (!(await syncSourceForActor({ sourceId: postId, sourceType: 'post' }, actor)))
    throw new NotFoundError('POST_NOT_FOUND', 'Post unavailable')
  return db.transaction(async (tx) => {
    await recheck(tx, postId, actor)
    await tx
      .delete(postExternalLinks)
      .where(and(eq(postExternalLinks.id, linkId), eq(postExternalLinks.postId, postId)))
    return { success: true }
  })
}
