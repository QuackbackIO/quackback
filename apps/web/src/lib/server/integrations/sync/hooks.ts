import {
  db,
  eq,
  and,
  sql,
  integrations,
  integrationEventMappings,
  postExternalLinks,
  posts,
  postComments,
  changelogEntries,
  boards,
  tickets,
  ticketExternalLinks,
  workflowRuns,
} from '@/lib/server/db'
import type {
  IntegrationId,
  PostId,
  TicketId,
  PostCommentId,
  ChangelogId,
  WorkflowId,
  WorkflowRunId,
} from '@quackback/ids'
import { monitorRecovered } from '@/lib/server/domains/status/status.monitor-recovery'
import { logRunEvent } from '@/lib/server/domains/workflows/workflow-run-events'
import { incidentChangeKey } from '@/lib/server/events/status-change'
import type { HookJobData } from '@/lib/server/events/hook-job'
import { getIntegration } from '../index'
import { outboundAllowed } from '../connection-destinations'
import { isTicketIssueEvent } from '../ticket-issues'
import {
  TICKET_COMMENT_HOOK,
  TICKET_REPLY_EVENTS,
  isTicketCommentKind,
  persistTicketComment,
  queueTicketCommentSync,
} from './comments'
import {
  ISSUE_UPDATE_HOOK,
  isIssueUpdateKind,
  persistIssueUpdate,
  queueIssueUpdateSync,
} from './issue-updates'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import type { JobSqlExecutor } from '@/lib/server/jobs/job-queue'
import { getBaseUrl } from '@/lib/server/config'
import { contentJsonToMarkdown } from '@/lib/server/markdown-tiptap'
import { getIntegrationAuth } from '../token-refresh'
import { installationIdentity, syncDestination, syncHash, syncOperationKey } from './identity'
import { linkColumns } from '../tracker-items'
import type { RemotePresentation } from '../types'
import {
  queueSyncOperation,
  markSyncDispatched,
  readSyncPayload,
  type SyncTransaction,
} from './ledger'
import type { SyncClaim, SyncOutcome } from './types'
import { withSyncTransport } from './transport'
import { canDispatchSync } from './eligibility'
import { refreshSyncActor } from './sources'
import { realEmail } from '@/lib/shared/anonymous-email'
import { isBoardScopedEvent } from '@/lib/shared/board-scoped-events'
import { getSectionOrigins } from '@/lib/server/domains/settings/section-links'
import { monitorAlertRoutingType } from '@/lib/shared/status-monitor-alert'

export function hookSource(data: HookJobData) {
  const content = data.event.data as {
    post?: { id: string }
    postId?: string
    ticket?: { id: string }
    comment?: { id: string }
    changelog?: { id: string }
    conversation?: { id: string }
    message?: { id: string }
    messageId?: string
    incident?: { id: string }
    incidentId?: string
    downtimeId?: string | null
    componentId?: string
  }
  // Status events name what they are about: a monitor's downtime (so its
  // alerts can find each other), an incident, or a service.
  if (data.event.type.startsWith('status.')) {
    if (content.downtimeId) return { sourceType: 'status_downtime', sourceId: content.downtimeId }
    const incidentId = content.incident?.id ?? content.incidentId
    if (incidentId) return { sourceType: 'status_incident', sourceId: incidentId }
    if (content.componentId)
      return { sourceType: 'status_component', sourceId: content.componentId }
  }
  if (content.message?.id) return { sourceType: 'message', sourceId: content.message.id }
  // A public reply on a ticket is the source of what is sent about it, so a
  // reply removed or made internal since is not sent. A note or a deleted
  // reply stays with its ticket.
  if (content.ticket?.id && content.messageId && TICKET_REPLY_EVENTS.includes(data.event.type))
    return { sourceType: 'message', sourceId: content.messageId }
  if (content.conversation?.id)
    return { sourceType: 'conversation', sourceId: content.conversation.id }
  if (content.comment?.id) return { sourceType: 'comment', sourceId: content.comment.id }
  if (content.changelog?.id) return { sourceType: 'changelog', sourceId: content.changelog.id }
  if (content.post?.id) return { sourceType: 'post', sourceId: content.post.id }
  if (content.postId) return { sourceType: 'post', sourceId: content.postId }
  if (content.ticket?.id) return { sourceType: 'ticket', sourceId: content.ticket.id }
  return { sourceType: 'event', sourceId: data.event.id }
}

/**
 * A workflow's chat step names its own workflow and step as the authority to
 * send, in place of an event mapping. At delivery the workflow must still be
 * live and still hold that step for the same integration and channel.
 */
export interface WorkflowChatAuthority {
  /** Optional for already queued alerts. Only used to identify their history. */
  runId?: WorkflowRunId
  workflowId: string
  nodeId: string
}

/** Producers queue durable intent with a connection reference, never credentials. */
export async function queueHookSync(
  data: HookJobData & { authority?: WorkflowChatAuthority },
  executor?: JobSqlExecutor,
  requestedBy?: string
): Promise<{ id: string; state: string; duplicate?: true } | null> {
  if (!executor) {
    return db.transaction((tx) => queueHookSync(data, tx, requestedBy))
  }
  if (data.hookType === 'remote_status_push') {
    const { queueStatusSync } = await import('./status')
    return queueStatusSync(data, executor)
  }
  // A linked ticket's reply, mirrored onto one linked issue as a comment.
  if (data.hookType === TICKET_COMMENT_HOOK) return queueTicketCommentSync(data, executor)
  // A ticket change a linked issue follows, where its destination updates issues automatically.
  if (data.hookType === ISSUE_UPDATE_HOOK) return queueIssueUpdateSync(data, executor)
  // A tracker that keeps linked issues opens one for a ticket its destination's
  // opt-in matches: the same create a teammate can ask for, not a notification.
  const definition = getIntegration(data.hookType)
  if (isTicketIssueEvent(data.event.type) && definition?.linkedItems && definition.issues?.create) {
    const { queueTicketIssueSync } = await import('./tickets')
    return queueTicketIssueSync(data, executor)
  }
  const integrationId = String(data.config.integrationId)
  const [row] = getExecuteRows<{
    connected_at: string | null
    config: Record<string, unknown>
    status: string
  }>(
    await executor.execute(sql`
    SELECT connected_at, config, status FROM integrations WHERE ${eq(integrations.id, integrationId as IntegrationId)}
  `)
  )
  const installation = installationIdentity({
    id: integrationId,
    connectedAt: row?.connected_at ?? null,
  })
  const destination = syncDestination(data.target, row?.config ?? {}, definition)
  const source = hookSource(data)
  const kind = data.event.type === 'post.created' ? 'create' : 'notify'
  // A labelled issue already owns its reference. Still fan out to every
  // other configured destination, including notifications and webhooks.
  if (
    kind === 'create' &&
    source.sourceType === 'post' &&
    ['jira', 'linear'].includes(data.hookType) &&
    getExecuteRows(
      await executor.execute(
        sql`SELECT 1 FROM post_external_links WHERE ${eq(postExternalLinks.integrationId, integrationId as IntegrationId)} AND ${eq(postExternalLinks.postId, source.sourceId as PostId)} AND origin='reference' LIMIT 1`
      )
    ).length
  )
    return null
  const change = incidentChangeKey(data.event)
  const identity = { installation, kind, ...source, destination }
  if (change) {
    // Older workers used the envelope ID. Reuse an existing intent for
    // this event across an upgrade, including an uncertain delivery.
    const earlierKey = syncOperationKey({ ...identity, revision: data.event.id })
    const [prior] = getExecuteRows<{ id: string; state: string }>(
      await executor.execute(sql`
      SELECT id, state FROM integration_sync_operations WHERE operation_key=${earlierKey}
    `)
    )
    if (prior) return { ...prior, duplicate: true }
  }
  const operationKey = syncOperationKey({
    ...identity,
    ...(kind === 'create' ? {} : { revision: change ?? data.event.id }),
  })
  return queueSyncOperation(
    {
      operationKey,
      integrationId,
      installation,
      provider: data.hookType,
      direction: 'outbound',
      kind,
      ...source,
      destination,
      requestedBy,
      state:
        !row || row.status !== 'active'
          ? 'cancelled'
          : source.sourceType === 'event'
            ? 'conflict'
            : 'queued',
      ...(source.sourceType === 'event' ? { errorCode: 'source_unavailable' as const } : {}),
      sourceRevision:
        kind === 'notify' && Number.isFinite(Date.parse(data.event.timestamp))
          ? new Date(data.event.timestamp).toISOString()
          : undefined,
      payload: {
        executor: 'hook',
        data: {
          hookType: data.hookType,
          event: source.sourceType === 'event' ? { ...data.event, data: {} } : data.event,
          target: data.target,
          ...(data.authority ? { authority: data.authority } : {}),
        },
      },
    },
    executor
  )
}

/** Whether a live workflow still holds the chat step that queued this delivery. */
export async function workflowChatStepAllows(
  authority: WorkflowChatAuthority,
  integrationId: string,
  channel: unknown
): Promise<boolean> {
  const { getWorkflow } = await import('@/lib/server/domains/workflows/workflow.service')
  const workflow = await getWorkflow(authority.workflowId as WorkflowId)
  if (!workflow || workflow.status !== 'live') return false
  const nodes = (workflow.graph as { nodes?: unknown }).nodes
  if (!Array.isArray(nodes)) return false
  return nodes.some((node: { id?: unknown; type?: unknown; action?: Record<string, unknown> }) => {
    const action = node.action
    return (
      node.id === authority.nodeId &&
      node.type === 'action' &&
      action?.type === 'post_to_chat' &&
      action.integrationId === integrationId &&
      action.channelId === channel
    )
  })
}

// The workflow can finish while its chat delivery is still in the queue.
// Serialize the last check with recovery, then release the lock before HTTP.
async function claimWorkflowAlert(
  claim: SyncClaim,
  event: HookJobData['event'],
  authority: WorkflowChatAuthority
): Promise<SyncOutcome | null> {
  const result = await db.transaction(async (tx) => {
    if (await monitorRecovered(tx, event)) return 'recovered' as const
    return markSyncDispatched(claim, tx)
  })
  if (result !== 'recovered') return result ? null : { state: 'cancelled' }
  // A previous attempt may already have reached the provider.
  if (claim.operation.dispatchedAt) return { state: 'uncertain', errorCode: 'outcome_unknown' }
  const runId = authority.runId
  if (!runId) return { state: 'superseded' }
  return {
    state: 'superseded',
    onSuperseded: async (tx) => {
      // Run retention may have removed the originating history.
      const [run] = await tx
        .select({ workflowId: workflowRuns.workflowId })
        .from(workflowRuns)
        .where(eq(workflowRuns.id, runId))
        .for('key share')
      if (run?.workflowId === authority.workflowId) {
        await logRunEvent(
          runId,
          run.workflowId,
          null,
          'status_skipped:monitor_recovered:post_to_chat',
          tx
        )
      }
    },
  }
}

export async function executeHookSync(
  claim: SyncClaim,
  payload: Record<string, unknown>,
  integration: typeof integrations.$inferSelect
): Promise<SyncOutcome> {
  const hookType = String(payload.hookType)
  const hook = getIntegration(hookType)?.hook
  if (!hook) return { state: 'failed', errorCode: 'provider_failed' }
  const event = payload.event as HookJobData['event']
  const target = payload.target
  const config = (integration.config ?? {}) as Record<string, unknown>
  if (
    syncHash(syncDestination(target, config, getIntegration(integration.integrationType))) !==
    claim.operation.destinationKey
  )
    return { state: 'cancelled', errorCode: 'installation_changed' }
  const authority = payload.authority as WorkflowChatAuthority | undefined
  // Resolve mappings afresh: cached routing or revoked board permission is not authority to send.
  const mappings = await db.query.integrationEventMappings.findMany({
    where: and(
      eq(integrationEventMappings.integrationId, integration.id),
      eq(integrationEventMappings.eventType, monitorAlertRoutingType(event.type)),
      eq(integrationEventMappings.enabled, true)
    ),
  })
  const eventPost = (event.data as { post?: { id: string } }).post
  const postId =
    claim.operation.sourceType === 'post'
      ? (claim.operation.sourceId as PostId)
      : (eventPost?.id as PostId | undefined)
  const post = postId
    ? await db.query.posts.findFirst({
        where: eq(posts.id, postId),
        with: { author: { with: { user: { columns: { name: true, email: true } } } } },
      })
    : null
  const channel = (target as { channelId?: unknown } | null)?.channelId
  const mappingMatches = mappings.some((m) => {
    const action = m.actionConfig as Record<string, unknown> | null
    const filters = m.filters as { boardIds?: string[] } | null
    return (
      (action?.channelId || config.channelId) === channel &&
      (!filters?.boardIds?.length ||
        !isBoardScopedEvent(event.type) ||
        (!!post && filters.boardIds.includes(post.boardId)))
    )
  })
  // A workflow's chat step, or a channel mapping (the two share one delivery
  // when both name this channel), is the authority to send.
  if (
    !mappingMatches &&
    !(authority && (await workflowChatStepAllows(authority, integration.id, channel)))
  )
    return { state: 'cancelled', errorCode: 'installation_changed' }
  // A repository switched off or made inbound-only since this was queued takes nothing.
  if (!(await outboundAllowed(integration, channel)))
    return { state: 'cancelled', errorCode: 'installation_changed' }
  // Re-read mutable content instead of re-exposing a removed snapshot.
  if (post && 'post' in event.data) {
    const board = await db.query.boards.findFirst({ where: eq(boards.id, post.boardId) })
    if (!board) return { state: 'cancelled', errorCode: 'source_unavailable' }
    event.data.post = {
      id: post.id,
      title: post.title,
      content: contentJsonToMarkdown(post.contentJson, post.content),
      boardId: post.boardId,
      boardSlug: board.slug,
      voteCount: post.voteCount,
      authorName: post.author?.displayName ?? post.author?.user?.name ?? undefined,
      authorEmail: realEmail(post.author?.user?.email) ?? undefined,
    }
  }
  if (event.type === 'comment.created' || event.type === 'comment.updated') {
    const comment = await db.query.postComments.findFirst({
      where: eq(postComments.id, event.data.comment.id as PostCommentId),
      with: { author: { with: { user: { columns: { name: true, email: true } } } } },
    })
    if (
      !comment ||
      comment.deletedAt ||
      comment.isPrivate ||
      comment.moderationState !== 'published'
    )
      return { state: 'cancelled', errorCode: 'source_unavailable' }
    event.data.comment = {
      id: comment.id,
      content: contentJsonToMarkdown(comment.contentJson, comment.content),
      isPrivate: false,
      authorName: comment.author?.displayName ?? comment.author?.user?.name ?? undefined,
      authorEmail: realEmail(comment.author?.user?.email) ?? undefined,
    }
  }
  if (event.type === 'changelog.published') {
    const entry = await db.query.changelogEntries.findFirst({
      where: eq(changelogEntries.id, event.data.changelog.id as ChangelogId),
    })
    if (!entry || entry.deletedAt || !entry.publishedAt || entry.publishedAt > new Date())
      return { state: 'cancelled', errorCode: 'source_unavailable' }
    const { changelogBodyHtml } =
      await import('@/lib/server/domains/changelog/changelog-email-body')
    event.data.changelog = {
      ...event.data.changelog,
      title: entry.title,
      contentPreview: contentJsonToMarkdown(entry.contentJson, entry.content).slice(0, 200),
      contentHtml: changelogBodyHtml(entry.content, entry.contentJson),
      publishedAt: entry.publishedAt.toISOString(),
    }
  }
  if (event.type === 'conversation.created' || event.type === 'message.created') {
    const { refreshConversationSyncEvent } = await import('./sources')
    if (!(await refreshConversationSyncEvent(event)))
      return { state: 'cancelled', errorCode: 'source_unavailable' }
  }
  await refreshSyncActor(event)
  const credentials = await getIntegrationAuth(integration.id)
  const { accessToken, secrets } = credentials
  const validateDestination = getIntegration(hookType)?.destination?.validate
  if (validateDestination && !(await validateDestination({ target, config, accessToken })))
    return { state: 'failed', errorCode: 'provider_failed' }
  if (!(await canDispatchSync(claim.operation, integration, post?.updatedAt)))
    return { state: 'cancelled', errorCode: 'source_unavailable' }
  // Only a workflow-only delivery skips a recovered Down: a channel mapping
  // that names this channel still sends its notice.
  if (authority && !mappingMatches && (event.type as string) === 'status.monitor_down') {
    const skipped = await claimWorkflowAlert(claim, event, authority)
    if (skipped) return skipped
  } else if (!(await markSyncDispatched(claim))) return { state: 'cancelled' }
  return withSyncTransport(async () => {
    const result = await hook.run(
      event,
      target,
      {
        ...config,
        ...secrets,
        ...(accessToken ? { accessToken } : {}),
        integrationId: integration.id,
        rootUrl: getBaseUrl(),
        links: await getSectionOrigins(),
      },
      { jobId: claim.operation.operationKey }
    )
    if (
      claim.operation.kind === 'create' &&
      getIntegration(hookType)?.linkedItems &&
      result.state === 'succeeded' &&
      !result.result?.externalId
    )
      return { state: 'uncertain', errorCode: 'outcome_unknown' }
    return result
  })
}

export async function persistSyncLink(
  tx: SyncTransaction,
  claim: SyncClaim,
  result: Record<string, unknown>
): Promise<void> {
  if (isTicketCommentKind(claim.operation.kind)) return persistTicketComment(tx, claim, result)
  if (isIssueUpdateKind(claim.operation.kind)) return persistIssueUpdate(tx, claim, result)
  if (typeof result.externalId !== 'string') return
  const op = claim.operation
  // Notification receipts remain in sync history; only tracked items get
  // lifecycle links: a create, or a proposed link a teammate confirmed.
  if ((op.kind !== 'create' && op.kind !== 'relink') || !getIntegration(op.provider)?.linkedItems)
    return
  const remoteUrl = typeof result.externalUrl === 'string' ? result.externalUrl : null
  const displayId = typeof result.externalDisplayId === 'string' ? result.externalDisplayId : null
  // Read the requested title from the encrypted intent. The sync receipt only retains identifiers.
  const payload = op.payload ? readSyncPayload(op) : null
  const presentation = result as RemotePresentation
  const title =
    presentation.title ?? (typeof payload?.data.title === 'string' ? payload.data.title : undefined)
  if (op.sourceType === 'post') {
    // A missing/deleted source is not a successful association. Keep remote evidence for review.
    const post = await tx.query.posts.findFirst({ where: eq(posts.id, op.sourceId as PostId) })
    if (!post || post.deletedAt) throw new Error('Source disappeared before linking')
    await tx
      .insert(postExternalLinks)
      .values({
        postId: post.id,
        integrationId: op.integrationId as IntegrationId,
        integrationType: op.provider,
        externalId: result.externalId,
        syncScope: `${op.installation}:${op.destinationKey}`,
        externalDisplayId: displayId,
        externalUrl: remoteUrl,
        origin: payload?.executor === 'post-create' ? 'push' : 'event',
        createdByPrincipalId: op.requestedBy,
        ...linkColumns({ ...presentation, title: title ?? post.title }),
      })
      .onConflictDoNothing()
  } else if (op.sourceType === 'ticket') {
    const ticket = await tx.query.tickets.findFirst({
      where: eq(tickets.id, op.sourceId as TicketId),
    })
    if (!ticket || ticket.deletedAt) throw new Error('Source disappeared before linking')
    const [link] = await tx
      .insert(ticketExternalLinks)
      .values({
        ticketId: ticket.id,
        integrationId: op.integrationId as IntegrationId,
        integrationType: op.provider,
        externalId: result.externalId,
        externalDisplayId: displayId,
        externalUrl: remoteUrl,
        syncScope: `${op.installation}:${op.destinationKey}`,
        origin: 'push',
        createdByPrincipalId: op.requestedBy,
        ...linkColumns({ ...presentation, title: title ?? ticket.title }),
      })
      .onConflictDoNothing()
      .returning()
    if (link) {
      const { emitTicketSystemMessage } =
        await import('@/lib/server/domains/tickets/ticket-message.service')
      await emitTicketSystemMessage(
        ticket.id,
        'external_linked',
        `Linked ${getIntegration(op.provider)?.catalog.name ?? op.provider} issue ${displayId ?? result.externalId}`,
        {
          exec: tx,
          dedupeKey: op.operationKey,
          metadata: {
            externalReference: displayId ?? result.externalId,
            externalUrl: remoteUrl ?? undefined,
          },
        }
      )
    }
  }
}
