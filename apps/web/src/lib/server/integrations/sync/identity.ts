import { createHash } from 'node:crypto'
import type { IntegrationDefinition } from '../types'

/** Sort object keys, retain array ordering. Credentials must never be part of identity. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(',')}}`
  }
  return JSON.stringify(value ?? null)
}
export function syncHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}
export function installationIdentity(integration: {
  id: string
  connectedAt: Date | string | null
}): string {
  return `${integration.id}:${integration.connectedAt ? new Date(integration.connectedAt).toISOString() : 'initial'}`
}
/** A connection or routing change invalidates an administrator's review. */
export function installationRevision(row: {
  id: string
  connectedAt: Date | null
  updatedAt: Date
}) {
  return syncHash([installationIdentity(row), row.updatedAt.toISOString()])
}
/** Connection scope alongside the target: repo numbers and project keys are not global IDs. */
export function syncDestination(
  target: unknown,
  config: Record<string, unknown>,
  definition: Pick<IntegrationDefinition, 'destination'> | undefined
): Record<string, unknown> {
  const scope: Record<string, unknown> = {}
  for (const key of definition?.destination?.scopeKeys ?? []) {
    if (typeof config[key] === 'string') scope[key] = syncHash(config[key])
  }
  // Destinations may be webhook URLs with credentials. Only their digest is public metadata.
  return { scope, target: syncHash(target) }
}

export function syncOperationKey(input: {
  installation: string
  kind: string
  sourceType: string
  sourceId: string
  destination: unknown
  revision?: string
  remoteId?: string
}): string {
  return `sync:${syncHash(input)}`
}

/**
 * The scope a link gets when it is made on `target` through this installation:
 * stored as `sync_scope`, and what inbound status and review match against.
 */
export function syncScopeFor(
  integration: { id: string; connectedAt: Date | string | null; config: unknown },
  target: unknown,
  definition: Pick<IntegrationDefinition, 'destination'> | undefined
): string {
  const config = (integration.config ?? {}) as Record<string, unknown>
  return `${installationIdentity(integration)}:${syncHash(syncDestination(target, config, definition))}`
}

/**
 * Which of the connection's destinations (`channelIds`, the connection's
 * `config.channelId` when none are given) a link was made on, by its scope.
 * Null when the link belongs to none of them.
 */
export function linkTarget(
  link: { syncScope: string | null },
  integration: { id: string; connectedAt: Date | string | null; config: unknown },
  definition: Pick<IntegrationDefinition, 'destination'> | undefined,
  channelIds?: readonly string[]
): { channelId: unknown } | null {
  const config = (integration.config ?? {}) as Record<string, unknown>
  const candidates: unknown[] = channelIds?.length ? [...channelIds] : [config.channelId]
  for (const channelId of candidates) {
    if (link.syncScope === syncScopeFor(integration, { channelId }, definition))
      return { channelId }
  }
  return null
}

/**
 * A link from another destination must never be inspected with current
 * destination credentials. A connection serving several destinations passes
 * their names as `channelIds`, so a link on any of them still verifies.
 */
export function reviewDestination(
  link: { id: string; syncScope: string | null },
  integration: {
    id: string
    connectedAt: Date | string | null
    config: unknown
    integrationType: string
  },
  definition: Pick<IntegrationDefinition, 'destination'> | undefined,
  channelIds?: readonly string[]
) {
  const config = (integration.config ?? {}) as Record<string, unknown>
  const target = linkTarget(link, integration, definition, channelIds)
  return target
    ? syncDestination(target, config, definition)
    : { unverifiedLink: syncHash(link.id), previousScope: syncHash(link.syncScope) }
}
