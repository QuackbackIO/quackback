/**
 * Inbound user-sync orchestrator.
 *
 * Handles incoming identify events from CDP and CRM integrations
 * (Segment, RudderStack, mParticle, etc.) and merges user attributes into
 * user.metadata based on defined UserAttributeDefinitions.
 *
 * Route: POST /api/integrations/:type/identify
 */

import { db, integrations, userAttributeDefinitions, user, eq, and, sql } from '@/lib/server/db'
import { getIntegration } from './index'
import { decryptSecrets } from './encryption'
import { coerceAttributeValue } from '@/lib/shared/coerce-attribute-value'
import type { UserAttributeType } from '@/lib/server/db'
import type { UserIdentifyPayload } from './user-sync-types'
import { logger } from '@/lib/server/logger'
import { reevaluateSegmentsForPerson } from '@/lib/server/domains/segments/segment-person-change'
import { changedMetadataFields } from '@/lib/server/domains/segments/segment-person-fields'

const log = logger.child({ component: 'user-sync' })
const MAX_IDENTIFY_BODY_BYTES = 1024 * 1024

async function readLimitedBody(request: Request): Promise<string | Response> {
  const declared = Number(request.headers.get('content-length') ?? 0)
  if (declared > MAX_IDENTIFY_BODY_BYTES) {
    return new Response('Request body too large', { status: 413 })
  }
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let body = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_IDENTIFY_BODY_BYTES) {
      await reader.cancel()
      return new Response('Request body too large', { status: 413 })
    }
    body += decoder.decode(value, { stream: true })
  }
  return body + decoder.decode()
}

/**
 * Handle an inbound user identify event from an integration.
 *
 * Flow:
 *   1. Look up the integration definition and verify it supports userSync.handleIdentify
 *   2. Fetch the active integration record
 *   3. Call the integration-specific handleIdentify — returns either a
 *      UserIdentifyPayload (proceed) or a Response (short-circuit)
 *   4. Merge matching attributes into user.metadata
 */
export async function handleInboundIdentify(
  request: Request,
  integrationType: string
): Promise<Response> {
  const definition = getIntegration(integrationType)
  if (!definition?.userSync?.handleIdentify) {
    return new Response('Integration does not support user identify sync', { status: 404 })
  }

  const body = await readLimitedBody(request)
  if (body instanceof Response) return body

  const integration = await db.query.integrations.findFirst({
    where: and(
      eq(integrations.integrationType, integrationType),
      eq(integrations.status, 'active')
    ),
  })
  if (!integration) {
    return new Response('Integration not configured or inactive', { status: 404 })
  }

  const config = (integration.config ?? {}) as Record<string, unknown>
  const secrets = integration.secrets ? decryptSecrets(integration.secrets) : {}

  const result = await definition.userSync.handleIdentify(request, body, config, secrets)

  // Integration returned a Response directly — honour it
  if (result instanceof Response) return result

  const record = await db.query.user.findFirst({
    where: eq(user.email, result.email),
    columns: { id: true },
  })
  if (!record) return new Response('OK', { status: 200 })
  try {
    const { queueSyncOperation } = await import('./sync/ledger')
    const { installationIdentity, syncOperationKey, syncHash } = await import('./sync/identity')
    const installation = installationIdentity(integration)
    const destination = { user: record.id }
    await queueSyncOperation({
      operationKey: syncOperationKey({
        installation,
        destination,
        kind: 'identify',
        sourceType: 'user',
        sourceId: record.id,
        revision: result.deliveryId || syncHash(body),
      }),
      installation,
      integrationId: integration.id,
      provider: integrationType,
      direction: 'inbound',
      kind: 'identify',
      sourceType: 'user',
      sourceId: record.id,
      destination,
      remoteId: record.id,
      sourceRevision:
        result.occurredAt && Number.isFinite(Date.parse(result.occurredAt))
          ? new Date(result.occurredAt).toISOString()
          : undefined,
      payload: {
        executor: 'identify',
        data: {
          email: result.email,
          attributes: normalizeIdentifyAttributes(result),
          externalUserId: result.externalUserId,
        },
      },
    })
  } catch {
    // No acknowledgment until the receipt and work are durable.
    return new Response('Could not accept identify event', { status: 503 })
  }

  return new Response('OK', { status: 200 })
}

function normalizeIdentifyAttributes(result: UserIdentifyPayload): Record<string, unknown> {
  const payload = result as { attributes?: unknown; traits?: unknown }
  if (isRecord(payload.attributes)) return payload.attributes
  if (isRecord(payload.traits)) return payload.traits
  return {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Merge CDP/CRM attributes into user.metadata, filtered through UserAttributeDefinitions.
 *
 * Only attributes that have a defined UserAttributeDefinition are written.
 * The definition's externalKey (if set) maps the external attribute name to the
 * internal metadata key; otherwise the definition's own key is used.
 *
 * Values are coerced to match the attribute's declared type.
 *
 * Optional `rawFields` are written directly to metadata without going through
 * attribute definition validation (used for system fields like _externalUserId).
 * Both are applied in a single read-modify-write to avoid TOCTOU races.
 *
 * Exported so callers (e.g. import scripts) can reuse the same logic.
 */
export async function mergeUserAttributes(
  email: string,
  attributes: Record<string, unknown>,
  rawFields: Record<string, unknown> = {},
  executor: import('@/lib/server/db').Database | import('@/lib/server/db').Transaction = db
): Promise<void> {
  const hasAttributes = Object.keys(attributes).length > 0
  const hasRawFields = Object.keys(rawFields).length > 0
  if (!hasAttributes && !hasRawFields) return

  // Build a partial metadata update from matching attribute definitions
  const update: Record<string, unknown> = {}

  if (hasAttributes) {
    const attrDefs = await executor.select().from(userAttributeDefinitions)

    if (attrDefs.length > 0) {
      // Build: external attribute name → { internalKey, type }
      const attrMap = new Map<string, { internalKey: string; type: UserAttributeType }>()
      for (const def of attrDefs) {
        const lookupKey = def.externalKey ?? def.key
        attrMap.set(lookupKey, { internalKey: def.key, type: def.type as UserAttributeType })
      }

      for (const [key, value] of Object.entries(attributes)) {
        const mapping = attrMap.get(key)
        if (!mapping) continue // not a defined attribute — skip

        const coerced = coerceAttributeValue(value, mapping.type)
        if (coerced !== undefined) {
          update[mapping.internalKey] = coerced
        }
      }
    }
  }

  // Merge raw fields (system fields bypass attribute definitions)
  Object.assign(update, rawFields)

  if (Object.keys(update).length === 0) return

  const userRecord = await executor.query.user.findFirst({
    where: eq(user.email, email),
    columns: { id: true, metadata: true },
  })
  if (!userRecord) {
    log.debug('no user found for identify, skipping attribute merge')
    return
  }

  await executor
    .update(user)
    .set({
      metadata: sql`(coalesce(nullif(${user.metadata}, ''), '{}')::jsonb || ${JSON.stringify(update)}::jsonb)::text`,
    })
    .where(eq(user.id, userRecord.id))
  // Runs once the caller's transaction commits, when there is one.
  await reevaluateSegmentsForPerson(
    { userId: userRecord.id },
    changedMetadataFields(userRecord.metadata, update, []),
    'user_sync'
  )
}
