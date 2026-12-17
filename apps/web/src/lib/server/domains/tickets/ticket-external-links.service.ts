import { syncOperationKey } from '@/lib/server/integrations/sync/identity'
import { syncSourceForActor } from '@/lib/server/integrations/sync/eligibility'
import {
  createTarget,
  inspectTrackerItem,
  referenceTarget,
  trackerIdentity,
} from '@/lib/server/integrations/manual-links'
import { linkColumns } from '@/lib/server/integrations/tracker-items'
import {
  db,
  eq,
  and,
  or,
  asc,
  ne,
  isNull,
  integrations,
  conversationMessages,
  ticketExternalLinks,
} from '@/lib/server/db'
import type { TicketId, TicketExternalLinkId, IntegrationId } from '@quackback/ids'
import { getIntegration } from '@/lib/server/integrations'
import type { ParsedIssueRef } from '@/lib/server/integrations/types'
import { getBaseUrl } from '@/lib/server/config'
import { contentJsonToMarkdown, mentionDirectivesToText } from '@/lib/server/markdown-tiptap'
import { truncate } from '@/lib/shared/utils/string'
import { can } from '@/lib/server/policy/authorize'
import type { Actor } from '@/lib/server/policy/types'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { PermissionKey } from '@/lib/shared/permissions'
import { ValidationError, ForbiddenError, ConflictError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { assertTicketVisible, loadTicketOr404 } from './ticket.service'
import { emitTicketSystemMessage } from './ticket-message.service'
import { resolvePairConversationId } from './pair-thread.service'
import { noteUnlinked } from './ticket-external-links.unlink'

const log = logger.child({ component: 'ticket-external-links' })

function assertCan(actor: Actor, permission: PermissionKey, action: string): void {
  if (!can(actor, permission)) throw new ForbiddenError('FORBIDDEN', `You cannot ${action}`)
}

/** Provider display name for note copy, falling back to the raw type. */
function providerName(integrationType: string): string {
  return getIntegration(integrationType)?.catalog.name ?? integrationType
}

// ------------------------------------------------------------------------- DTOs

export interface TicketExternalLinkDTO {
  id: TicketExternalLinkId
  integrationType: string
  externalId: string
  externalDisplayId: string | null
  externalUrl: string | null
  remoteTitle: string | null
  remoteState: string | null
  remoteAssigneeName: string | null
  remoteAssigneeAvatarUrl: string | null
  createdAt: Date
}

type LinkRow = typeof ticketExternalLinks.$inferSelect

function toDTO(row: LinkRow): TicketExternalLinkDTO {
  return {
    id: row.id,
    integrationType: row.integrationType,
    externalId: row.externalId,
    externalDisplayId: row.externalDisplayId,
    externalUrl: row.externalUrl,
    remoteTitle: row.remoteTitle,
    remoteState: row.remoteState,
    remoteAssigneeName: row.remoteAssigneeName,
    remoteAssigneeAvatarUrl: row.remoteAssigneeAvatarUrl,
    createdAt: row.createdAt,
  }
}

// ------------------------------------------------------------------------ service

/** The active integration row for a tracker type, or null. */
export async function getActiveTrackerIntegration(integrationType: string) {
  return (
    (await db.query.integrations.findFirst({
      where: and(
        eq(integrations.integrationType, integrationType),
        eq(integrations.status, 'active')
      ),
    })) ?? null
  )
}

/** The link row for a (ticket, provider, externalId) triple, or undefined. */
function findLink(
  ticketId: TicketId,
  integrationType: string,
  externalId: string,
  syncScope: string
) {
  return db.query.ticketExternalLinks.findFirst({
    where: and(
      eq(ticketExternalLinks.ticketId, ticketId),
      eq(ticketExternalLinks.integrationType, integrationType),
      eq(ticketExternalLinks.externalId, externalId),
      eq(ticketExternalLinks.syncScope, syncScope)
    ),
  })
}

/** Insert the link row + team-only audit note in one transaction. Returns the
 *  row, or null when the (ticket, provider, externalId) link already exists
 *  (onConflictDoNothing guards the concurrent-duplicate race). */
async function insertLinkWithNote(
  ticketId: TicketId,
  integrationId: IntegrationId,
  integrationType: string,
  ref: ParsedIssueRef,
  noteVerb: 'Linked' | 'Created',
  target: { channelId: unknown } | undefined,
  expectedScope: string,
  createdByPrincipalId: string | null
): Promise<LinkRow | null> {
  return db.transaction(async (tx) => {
    const [integration] = await tx
      .select()
      .from(integrations)
      .where(eq(integrations.id, integrationId))
      .for('share')
    if (!integration || integration.status !== 'active')
      throw new ConflictError('INTEGRATION_UNAVAILABLE', 'Integration unavailable')

    const { queueSyncOperation } = await import('@/lib/server/integrations/sync/ledger')
    const { installation, destination, scope } = trackerIdentity(integration, target)
    if (scope !== expectedScope)
      throw new ValidationError(
        'CONNECTION_CHANGED',
        'The destination changed. Check the reference and try again.'
      )
    const [row] = await tx
      .insert(ticketExternalLinks)
      .values({
        ticketId,
        integrationId,
        integrationType,
        externalId: ref.externalId,
        syncScope: scope,
        externalDisplayId: ref.externalDisplayId,
        externalUrl: ref.externalUrl,
        ...linkColumns(ref),
        createdByPrincipalId,
        origin: 'reference',
      })
      .onConflictDoNothing()
      .returning()
    if (!row) return null
    await queueSyncOperation(
      {
        operationKey: syncOperationKey({
          installation,
          destination,
          kind: 'link',
          sourceType: 'ticket',
          sourceId: ticketId,
          remoteId: ref.externalId,
        }),
        installation,
        integrationId,
        provider: integrationType,
        direction: 'outbound',
        kind: 'link',
        sourceType: 'ticket',
        sourceId: ticketId,
        destination,
        remoteId: ref.externalId,
        state: 'succeeded',
        result: {
          externalId: ref.externalId,
          externalDisplayId: ref.externalDisplayId,
          externalUrl: ref.externalUrl,
        },
        // The target lets a later review inspect the issue in its own repository.
        payload: { executor: 'ticket-create', data: target ? { target } : {} },
      },
      tx
    )
    // Team-only audit note on the ticket thread (never customer-visible).
    await emitTicketSystemMessage(
      ticketId,
      'external_linked',
      `${noteVerb} ${providerName(integrationType)} issue ${ref.externalDisplayId}`,
      {
        metadata: {
          externalReference: ref.externalDisplayId,
          externalUrl: ref.externalUrl ?? undefined,
        },
        exec: tx,
      }
    )
    return row
  })
}

/** Keep the legacy parser for installations without a read token. Resolve
 * live links by inspection so Linear's UUID and tracker details are available.
 * For a tracker serving several destinations, a full reference names its
 * repository (a switched-on one the connection syncs, matching `destinationId`
 * when one is given); a bare number belongs to `destinationId`, else to the
 * default repository. */
export async function linkTicketToIssue(
  ticketId: TicketId,
  issueRef: string,
  actor: Actor,
  integrationType = 'github',
  expectedScope?: string,
  destinationId?: string
): Promise<TicketExternalLinkDTO> {
  assertCan(actor, PERMISSIONS.TICKET_ASSIGN, 'link this ticket')
  await assertTicketVisible(ticketId, actor)
  // A visible test-data ticket is still refused: it never syncs out.
  if (!(await syncSourceForActor({ sourceType: 'ticket', sourceId: ticketId }, actor)))
    throw new ForbiddenError('FORBIDDEN', 'Ticket unavailable')

  const issues = getIntegration(integrationType)?.issues
  if (!issues?.parseRef && !issues?.inspect) {
    throw new ValidationError('NOT_SUPPORTED', 'This integration does not support issue linking')
  }

  const integration = await getActiveTrackerIntegration(integrationType)
  if (!integration) {
    throw new ValidationError(
      'NOT_CONFIGURED',
      `Connect the ${providerName(integrationType)} integration first`
    )
  }

  const config = (integration.config ?? {}) as Record<string, unknown>
  const target = await referenceTarget(integration, issueRef, {
    destinationId,
    scope: expectedScope,
  })
  if (expectedScope && expectedScope !== trackerIdentity(integration, target).scope)
    throw new ConflictError('CONNECTION_CHANGED', 'The tracker destination changed')
  const inspect = issues.inspect && integration.secrets && config.channelId
  if (!inspect && !issues.parseRef)
    throw new ValidationError(
      'NOT_SUPPORTED',
      'This installation does not support issue linking without a destination'
    )
  const targetConfig = target ? { ...config, channelId: target.channelId } : config
  const ref = inspect
    ? await inspectTrackerItem(integration, issueRef, target)
    : issues.parseRef?.(issueRef, targetConfig)
  if (!ref) {
    throw new ValidationError(
      'INVALID_ISSUE_REF',
      `Enter a ${providerName(integrationType)} issue URL or reference`
    )
  }

  const { scope: syncScope } = trackerIdentity(integration, target)
  const existing = await findLink(ticketId, integrationType, ref.externalId, syncScope)
  if (existing) return toDTO(existing) // idempotent re-link

  const created = await insertLinkWithNote(
    ticketId,
    integration.id,
    integrationType,
    ref,
    'Linked',
    target,
    syncScope,
    actor.principalId
  )
  if (!created) {
    const winner = await findLink(ticketId, integrationType, ref.externalId, syncScope)
    if (winner) return toDTO(winner) // lost the race to an identical link
    throw new ValidationError('LINK_FAILED', 'Could not link the issue. Please try again.')
  }

  log.info(
    { ticket_id: ticketId, external_id: ref.externalId, integration_id: integration.id },
    'ticket linked to external issue'
  )
  return toDTO(created)
}

/** Queue one durable creation per ticket, connection and destination. */
export async function createIssueForTicket(
  ticketId: TicketId,
  integrationType: string,
  actor: Actor,
  options?: { title?: string; scope?: string; destinationId?: string }
): Promise<{ operationId: string; state: string }> {
  assertCan(actor, PERMISSIONS.TICKET_ASSIGN, 'create an issue for this ticket')
  await assertTicketVisible(ticketId, actor)
  if (
    !actor.principalId ||
    !(await syncSourceForActor({ sourceType: 'ticket', sourceId: ticketId }, actor))
  )
    throw new ForbiddenError('FORBIDDEN', 'Ticket unavailable')
  if (!getIntegration(integrationType)?.issues?.create)
    throw new ValidationError('NOT_SUPPORTED', 'This integration does not support issue creation')
  const integration = await getActiveTrackerIntegration(integrationType)
  if (!integration)
    throw new ValidationError(
      'NOT_CONFIGURED',
      `Connect the ${providerName(integrationType)} integration first`
    )
  // A tracker serving several destinations creates in the one asked for, or
  // in its default one (see `outboundTarget`).
  const target = await createTarget(integration, options?.scope, options?.destinationId)
  if (options?.scope && options.scope !== trackerIdentity(integration, target).scope)
    throw new ConflictError('CONNECTION_CHANGED', 'The tracker destination changed')
  // Refused up front while integrations are paused after the plan limits
  // grace, so the ticket's create identity is not spent on a cancelled sync.
  const { isFeaturePaused, getPlanLimits } =
    await import('@/lib/server/domains/plan-limits/plan-limits.service')
  if (await isFeaturePaused('integrations')) {
    const [{ TierLimitError }, { PLAN_CATALOGUE }, { plan }] = await Promise.all([
      import('@/lib/server/errors/tier-limit-error'),
      import('@/lib/server/domains/settings/cloud/cloud.types'),
      getPlanLimits(),
    ])
    const onPlan = plan ? ` on the ${PLAN_CATALOGUE[plan].name} plan` : ''
    throw new TierLimitError({
      limit: 'integrations',
      code: 'INTEGRATIONS_PAUSED',
      message: `Integrations are paused${onPlan}, so you can't create issues right now.`,
    })
  }
  const { queueSyncOperation } = await import('@/lib/server/integrations/sync/ledger')

  const { installation, destination } = trackerIdentity(integration, target)
  const operation = await queueSyncOperation({
    operationKey: syncOperationKey({
      installation,
      destination,
      sourceType: 'ticket',
      sourceId: ticketId,
      kind: 'create',
    }),
    integrationId: integration.id,
    installation,
    provider: integrationType,
    direction: 'outbound',
    kind: 'create',
    sourceType: 'ticket',
    sourceId: ticketId,
    requestedBy: actor.principalId,
    destination,
    payload: { executor: 'ticket-create', data: { title: options?.title, target } },
  })
  if (!operation)
    throw new ValidationError(
      'SYNC_NOT_STARTED',
      'This ticket predates integration sync. You can link an existing issue instead.'
    )
  return { operationId: operation.id, state: operation.state }
}

/** Read current customer-visible content at dispatch time, excluding removed messages and internal notes. */
export async function buildTicketIssueData(ticketId: TicketId) {
  const ticket = await loadTicketOr404(ticketId)
  const pairConversationId = await resolvePairConversationId(ticketId)
  const [firstMessage] = await db
    .select({
      content: conversationMessages.content,
      contentJson: conversationMessages.contentJson,
    })
    .from(conversationMessages)
    .where(
      and(
        pairConversationId
          ? or(
              eq(conversationMessages.ticketId, ticketId),
              eq(conversationMessages.conversationId, pairConversationId)
            )
          : eq(conversationMessages.ticketId, ticketId),
        ne(conversationMessages.senderType, 'system'),
        eq(conversationMessages.isInternal, false),
        isNull(conversationMessages.deletedAt)
      )
    )
    .orderBy(asc(conversationMessages.createdAt), asc(conversationMessages.id))
    .limit(1)
  const narrative = firstMessage
    ? truncate(
        // The issue lives outside the product: a teammate mention reads as @Label.
        mentionDirectivesToText(
          contentJsonToMarkdown(firstMessage.contentJson, firstMessage.content)
        ),
        2000
      )
    : ''
  const bodyMarkdown = [
    narrative,
    `---`,
    `Created from Quackback ticket #${ticket.number}: ${getBaseUrl()}/admin/inbox?i=${ticketId}`,
  ]
    .filter(Boolean)
    .join('\n\n')

  return { title: ticket.title, bodyMarkdown }
}

/**
 * Remove an external-issue link (team-only, TICKET_ASSIGN). No-op if the link
 * is absent. Records a team-only 'external_unlinked' note when it removes one.
 */
export async function unlinkTicketIssue(
  ticketId: TicketId,
  linkId: TicketExternalLinkId,
  actor: Actor
): Promise<void> {
  assertCan(actor, PERMISSIONS.TICKET_ASSIGN, 'unlink this ticket')
  await assertTicketVisible(ticketId, actor)
  if (!(await syncSourceForActor({ sourceType: 'ticket', sourceId: ticketId }, actor)))
    throw new ForbiddenError('FORBIDDEN', 'Ticket unavailable')

  await db.transaction(async (tx) => {
    const [removed] = await tx
      .delete(ticketExternalLinks)
      .where(and(eq(ticketExternalLinks.id, linkId), eq(ticketExternalLinks.ticketId, ticketId)))
      .returning()
    if (removed) await noteUnlinked(removed, tx)
  })
}

/** A ticket's active external links, oldest first. */
export async function listTicketExternalLinks(
  ticketId: TicketId
): Promise<TicketExternalLinkDTO[]> {
  const rows = await db
    .select()
    .from(ticketExternalLinks)
    .where(
      and(eq(ticketExternalLinks.ticketId, ticketId), eq(ticketExternalLinks.status, 'active'))
    )
    .orderBy(asc(ticketExternalLinks.createdAt))
  return rows.map(toDTO)
}
