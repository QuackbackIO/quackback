import { db, integrations, and, eq, type Transaction } from '@/lib/server/db'
import { ConflictError, ValidationError } from '@/lib/shared/errors'
import { getIntegration } from './index'
import { getIntegrationAuth } from './token-refresh'
import { installationIdentity, syncDestination, syncHash } from './sync/identity'
import { hasSelectedDestination } from './sync/availability'
import { safeDestinationLabel } from './destination'
import {
  destinationSends,
  destinationTarget,
  enabledDestinations,
  outboundAllowed,
  outboundTarget,
} from './connection-destinations'

type Row = Pick<
  typeof integrations.$inferSelect,
  'id' | 'connectedAt' | 'config' | 'integrationType'
>

/** `target` names one repository of a tracker serving several; default: the connection's own. */
export function trackerIdentity(row: Row, target?: { channelId: unknown }) {
  const config = row.config as Record<string, unknown>
  target ??= { channelId: config.channelId }
  const installation = installationIdentity(row)
  const destination = syncDestination(target, config, getIntegration(row.integrationType))
  return { target, destination, installation, scope: `${installation}:${syncHash(destination)}` }
}

/** Undefined for the connection's own repository, so its scope stays the one it always had. */
function ownTarget(row: Row, target: { channelId: unknown } | undefined) {
  const own = (row.config as Record<string, unknown>).channelId
  const name = target?.channelId
  return typeof own === 'string' &&
    typeof name === 'string' &&
    own.toLowerCase() === name.toLowerCase()
    ? undefined
    : target
}

export function trackerOption(row: Row) {
  const type = row.integrationType
  const provider = getIntegration(type)
  if (!provider?.issues) return null
  const config = row.config as Record<string, unknown>
  const selected = hasSelectedDestination(type, config.channelId)
  // Project names can contain non-Latin text. Keep URLs and credentials out
  // of the picker without disabling a valid destination in that case.
  const label =
    safeDestinationLabel(config.channelName) ??
    safeDestinationLabel(config.channelId) ??
    (typeof config.channelId === 'string' &&
    /^[\p{L}\p{M}\p{N} ._:-]{1,150}$/u.test(config.channelId)
      ? config.channelId
      : null)
  return {
    integrationType: type,
    name: provider.catalog.name,
    canLink: Boolean(provider.issues.parseRef || provider.issues.inspect),
    canCreate: Boolean(provider.issues.create),
    // Replies and comments mirror linked issues: a resync is offered while any are linked.
    ...(provider.issues.comments ? { canSync: true } : {}),
    destination: selected ? label : null,
    scope: trackerIdentity(row).scope,
  }
}

/** A connected tracker the panel can offer manual linking / creation for. */
export type LinkableTrackerDTO = NonNullable<ReturnType<typeof trackerOption>>

export async function listLinkableTrackers(): Promise<LinkableTrackerDTO[]> {
  const rows = await db.query.integrations.findMany({
    where: eq(integrations.status, 'active'),
  })
  const trackers: LinkableTrackerDTO[] = []
  for (const row of rows) {
    const option = trackerOption(row)
    if (!option || !(option.canLink || option.canCreate)) continue
    // A tracker serving several repositories offers each one that takes new
    // issues as its own choice, told apart by scope.
    const destinations = await enabledDestinations(row)
    if (destinations.length === 0) trackers.push(option)
    for (const d of destinations.filter(destinationSends))
      trackers.push({
        ...option,
        destination: d.externalId,
        scope: trackerIdentity(row, ownTarget(row, destinationTarget(d))).scope,
      })
  }
  return trackers
}

export async function activeTracker(type: string, expectedScope?: string) {
  const integration = await db.query.integrations.findFirst({
    where: and(eq(integrations.integrationType, type), eq(integrations.status, 'active')),
  })
  const provider = getIntegration(type)
  if (
    !integration ||
    !provider?.issues ||
    !hasSelectedDestination(type, integration.config.channelId)
  )
    throw new ValidationError('NOT_CONFIGURED', 'Choose a tracker destination first')
  const { scope } = trackerIdentity(integration)
  if (expectedScope !== undefined && scope !== expectedScope)
    throw new ConflictError('CONNECTION_CHANGED', 'The tracker destination changed')
  return integration
}

/**
 * The repository a scope names: the connection's own destination, or one of
 * the switched-on repositories of a tracker serving several. A scope matching
 * neither means the destination changed since the panel loaded.
 */
export async function trackerTarget(
  row: Row,
  expectedScope?: string
): Promise<{ channelId: unknown } | undefined> {
  if (expectedScope === undefined || trackerIdentity(row).scope === expectedScope) return undefined
  const match = (await enabledDestinations(row))
    .map(destinationTarget)
    .find((target) => trackerIdentity(row, target).scope === expectedScope)
  if (!match) throw new ConflictError('CONNECTION_CHANGED', 'The tracker destination changed')
  return ownTarget(row, match)
}

/**
 * Where an issue created on request goes: the destination asked for (by id
 * or by the scope the panel offered), else the default one.
 */
export async function createTarget(
  row: Row,
  scope?: string,
  destinationId?: string
): Promise<{ channelId: unknown } | undefined> {
  if (destinationId) return ownTarget(row, await outboundTarget(row, destinationId))
  const scoped = await trackerTarget(row, scope)
  if (!scoped) return ownTarget(row, await outboundTarget(row))
  if (!(await outboundAllowed(row, scoped.channelId)))
    throw new ValidationError(
      'DESTINATION_UNAVAILABLE',
      `${String(scoped.channelId)} does not take new issues. Turn it on or let it sync outbound.`
    )
  return scoped
}

export async function checkTracker(tx: Transaction, expected: Row) {
  const [row] = await tx
    .select()
    .from(integrations)
    .where(eq(integrations.id, expected.id))
    .for('share')
  if (
    !row ||
    row.status !== 'active' ||
    trackerIdentity(row).scope !== trackerIdentity(expected).scope
  )
    throw new ConflictError('CONNECTION_CHANGED', 'The tracker destination changed')
}

async function trackerAuth(row: Row, target?: { channelId: unknown }) {
  const auth = await getIntegrationAuth(row.id)
  if (
    !auth.accessToken ||
    auth.installation !== installationIdentity(row) ||
    trackerIdentity({ ...row, config: auth.config }, target).scope !==
      trackerIdentity(row, target).scope
  )
    throw new ValidationError('CONNECTION_CHANGED', 'Check the tracker connection and try again')
  return target ? { ...auth, config: { ...auth.config, channelId: target.channelId } } : auth
}

/**
 * Which repository a reference belongs to on a tracker serving several, or
 * undefined for the connection's own destination.
 */
export async function referenceTarget(
  integration: Row,
  issueRef: string,
  chosen: { destinationId?: string; scope?: string } = {}
): Promise<{ channelId: unknown } | undefined> {
  const destinations = await enabledDestinations(integration)
  if (destinations.length === 0) return undefined
  const config = (integration.config ?? {}) as Record<string, unknown>
  // The repository the panel offered (its scope), the connection's own one included.
  const scoped =
    chosen.scope === undefined
      ? undefined
      : ((await trackerTarget(integration, chosen.scope)) ?? { channelId: config.channelId })
  const destinationId =
    chosen.destinationId ??
    (scoped &&
      destinations.find((d) => d.externalId.toLowerCase() === String(scoped.channelId).toLowerCase())
        ?.id)
  const candidates = destinations.map(({ id, externalId }) => ({ id, externalId }))
  const named = getIntegration(integration.integrationType)?.issues?.parseRef?.(
    issueRef,
    config,
    candidates
  )?.destinationId
  const noun =
    getIntegration(integration.integrationType)?.destination?.multiple?.label.toLowerCase() ??
    'destination'
  if (destinationId && named && named !== destinationId)
    throw new ValidationError('REPO_MISMATCH', `The issue belongs to a different ${noun}`)
  const id = named ?? destinationId
  const destination = id
    ? destinations.find((d) => d.id === id)
    : destinations.find(
        (d) =>
          typeof config.channelId === 'string' &&
          d.externalId.toLowerCase() === config.channelId.toLowerCase()
      )
  if (!destination)
    throw new ValidationError('DESTINATION_NOT_FOUND', `Choose a ${noun} this connection syncs`)
  return ownTarget(integration, destinationTarget(destination))
}

/**
 * A reference is always resolved against the configured destination (or the
 * `target` repository of a tracker serving several), never fetched as a URL.
 */
export async function inspectTrackerItem(
  row: Row,
  reference: string,
  target?: { channelId: unknown }
) {
  const inspect = getIntegration(row.integrationType)?.issues?.inspect
  if (!inspect) throw new ValidationError('NOT_SUPPORTED', 'This tracker cannot verify an item')
  const { accessToken, config, secrets } = await trackerAuth(row, target)
  try {
    const item = await inspect({ auth: { ...config, ...secrets, accessToken }, reference })
    if (!item.externalId || !item.title) throw new Error('Incomplete item')
    return item
  } catch {
    throw new ValidationError(
      'INVALID_ISSUE_REF',
      'Could not verify that item in the selected destination.'
    )
  }
}

export async function searchTracker(type: string, query: string, scope?: string) {
  const search = getIntegration(type)?.externalLinks?.search
  if (!search) return []
  // A ticket's picker may search any repository the tracker syncs.
  const integration = await activeTracker(type)
  const target = await trackerTarget(integration, scope)
  const { accessToken, config } = await trackerAuth(integration, target)
  return search({ accessToken, config, query })
}
