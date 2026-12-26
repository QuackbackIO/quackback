import { getIntegration } from '@/lib/server/integrations'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { trackerOption, type LinkableTrackerDTO } from '@/lib/server/integrations/manual-links'
import { ConflictError } from '@/lib/shared/errors'
/**
 * Cascade delete service for post external links.
 *
 * Orchestrates archiving/closing linked external issues when a post is deleted.
 * Failures are warnings, never blockers -- the post delete always succeeds.
 */

import type { PostId, PostExternalLinkId, PrincipalId } from '@quackback/ids'
import {
  db,
  eq,
  and,
  inArray,
  or,
  isNotNull,
  postExternalLinks,
  integrations,
  type Transaction,
} from '@/lib/server/db'
import { queueSyncOperation } from '@/lib/server/integrations/sync/ledger'
import {
  installationIdentity,
  reviewDestination,
  linkTarget,
  syncOperationKey,
} from '@/lib/server/integrations/sync/identity'
import { destinationChannelIds } from '@/lib/server/integrations/connection-destinations'

// ============================================================================
// Types
// ============================================================================

export interface PostExternalLink {
  id: string
  integrationType: string
  externalId: string
  externalDisplayId: string | null
  externalUrl: string | null
  remoteTitle?: string | null
  remoteState?: string | null
  remoteAssigneeName?: string | null
  remoteAssigneeAvatarUrl?: string | null
  integrationActive: boolean
  syncManaged: boolean
  onDeleteDefault: 'archive' | 'nothing'
}

/** Client sends only linkId + shouldArchive. All other fields come from the DB. */
export interface CascadeChoice {
  linkId: string
  shouldArchive: boolean
}

export interface CascadeResult {
  linkId: string
  integrationType: string
  externalId: string
  success: boolean
  action?: 'closed' | 'archived' | 'queued'
  error?: string
}

// ============================================================================
// Query
// ============================================================================

/**
 * Get active external links for a post, joined with integration metadata.
 */
export async function getPostExternalLinks(postId: PostId, permissions: readonly PermissionKey[]) {
  const canEdit =
    permissions.includes(PERMISSIONS.POST_VIEW_PRIVATE) &&
    permissions.includes(PERMISSIONS.POST_SET_STATUS) &&
    permissions.includes(PERMISSIONS.INTEGRATION_VIEW)
  // Keep disconnected links visible, and include available destinations even
  // before the first issue is linked. Both panels share this single read.
  const rows = await db
    .select({
      integration: {
        id: integrations.id,
        integrationType: integrations.integrationType,
        connectedAt: integrations.connectedAt,
        status: integrations.status,
        config: integrations.config,
      },
      link: {
        id: postExternalLinks.id,
        integrationType: postExternalLinks.integrationType,
        externalId: postExternalLinks.externalId,
        externalDisplayId: postExternalLinks.externalDisplayId,
        externalUrl: postExternalLinks.externalUrl,
        remoteTitle: postExternalLinks.remoteTitle,
        remoteState: postExternalLinks.remoteState,
        remoteAssigneeName: postExternalLinks.remoteAssigneeName,
        remoteAssigneeAvatarUrl: postExternalLinks.remoteAssigneeAvatarUrl,
        syncScope: postExternalLinks.syncScope,
      },
    })
    .from(integrations)
    .leftJoin(
      postExternalLinks,
      and(
        eq(postExternalLinks.integrationId, integrations.id),
        eq(postExternalLinks.postId, postId),
        eq(postExternalLinks.status, 'active')
      )
    )
    .where(
      or(isNotNull(postExternalLinks.id), canEdit ? eq(integrations.status, 'active') : undefined)
    )

  const links: PostExternalLink[] = []
  const trackers = new Map<string, LinkableTrackerDTO>()
  for (const { integration, link } of rows) {
    if (canEdit && integration.status === 'active' && !trackers.has(integration.integrationType)) {
      const option = trackerOption(integration)
      if (option && (option.canLink || option.canCreate))
        trackers.set(integration.integrationType, option)
    }
    if (!link) continue
    const { syncScope, ...fields } = link
    links.push({
      ...fields,
      integrationActive: integration.status === 'active',
      syncManaged: !!syncScope,
      onDeleteDefault: integration.config?.onDeleteAction === 'archive' ? 'archive' : 'nothing',
    })
  }
  // Only available destinations need eligibility checks. Search and writes
  // still recheck full post access against the current actor.
  if (trackers.size) {
    const { isTestEvent } = await import('@/lib/server/events/test-event')
    const { isFeaturePaused } = await import('@/lib/server/domains/plan-limits/plan-limits.service')
    if (
      (await isTestEvent({ entityId: postId, payload: {} })) ||
      (await isFeaturePaused('integrations'))
    )
      trackers.clear()
  }
  return { links, trackers: [...trackers.values()] }
}

// ============================================================================
// Execute
// ============================================================================

/**
 * Execute cascade archive/close for selected external links.
 *
 * Only accepts linkId + shouldArchive from the client. All link metadata
 * (integrationType, externalId, externalUrl) is loaded from the database
 * to prevent a caller from targeting arbitrary external issues.
 *
 * The postId is required to scope the link lookup — only links belonging
 * to that post can be archived.
 */
export async function executeCascadeDelete(
  postId: PostId,
  choices: CascadeChoice[],
  options?: { executor: Transaction; requestedBy: PrincipalId }
): Promise<CascadeResult[]> {
  if (!options) throw new Error('Archive requests must share the post deletion transaction')
  const toArchive = choices.filter((c) => c.shouldArchive)
  if (!toArchive.length) return []
  const tx = options.executor
  const rows = await tx
    .select({ link: postExternalLinks, integration: integrations })
    .from(postExternalLinks)
    .innerJoin(integrations, eq(postExternalLinks.integrationId, integrations.id))
    .where(
      and(
        eq(postExternalLinks.postId, postId),
        eq(postExternalLinks.status, 'active'),
        inArray(
          postExternalLinks.id,
          toArchive.map((c) => c.linkId as PostExternalLinkId)
        )
      )
    )
  const results: CascadeResult[] = []
  for (const choice of toArchive) {
    const row = rows.find((r) => r.link.id === choice.linkId)
    if (!row)
      throw new ConflictError(
        'ARCHIVE_SELECTION_UNAVAILABLE',
        'An archive selection is no longer available'
      )
    const { link, integration } = row
    if (!link.syncScope) continue
    const installation = installationIdentity(integration)
    const definition = getIntegration(integration.integrationType)
    const channelIds = await destinationChannelIds(integration, tx)
    const destination = reviewDestination(link, integration, definition, channelIds)
    const target = linkTarget(link, integration, definition, channelIds)
    await queueSyncOperation(
      {
        operationKey: syncOperationKey({
          installation,
          destination,
          kind: 'archive',
          sourceType: 'post',
          sourceId: postId,
          remoteId: link.externalId,
        }),
        integrationId: integration.id,
        installation,
        provider: integration.integrationType,
        direction: 'outbound',
        kind: 'archive',
        sourceType: 'post',
        sourceId: postId,
        destination,
        remoteId: link.externalId,
        requestedBy: options.requestedBy,
        state: 'conflict',
        errorCode: 'manual_update',
        result: { externalUrl: link.externalUrl, externalDisplayId: link.externalDisplayId },
        payload: {
          executor: 'archive',
          data: {
            linkId: link.id,
            proposedStatus: 'Archive or close this remote item',
            ...(target ? { target } : {}),
          },
        },
      },
      tx
    )
    results.push({
      linkId: link.id,
      integrationType: link.integrationType,
      externalId: link.externalId,
      success: true,
      action: 'queued',
    })
  }
  return results
}
