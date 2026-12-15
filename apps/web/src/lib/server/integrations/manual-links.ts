import { db, integrations, and, eq, type Transaction } from '@/lib/server/db'
import { ConflictError, ValidationError } from '@/lib/shared/errors'
import { getIntegration } from './index'
import { getIntegrationAuth } from './token-refresh'
import { installationIdentity, syncDestination, syncHash } from './sync/identity'
import { hasSelectedDestination } from './sync/availability'
import { safeDestinationLabel } from './destination'

type Row = Pick<
  typeof integrations.$inferSelect,
  'id' | 'connectedAt' | 'config' | 'integrationType'
>

export function trackerIdentity(row: Row) {
  const config = row.config as Record<string, unknown>
  const target = { channelId: config.channelId }
  const installation = installationIdentity(row)
  const destination = syncDestination(target, config, getIntegration(row.integrationType))
  return { target, destination, installation, scope: `${installation}:${syncHash(destination)}` }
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
  return rows
    .map(trackerOption)
    .filter((t): t is LinkableTrackerDTO => Boolean(t && (t.canLink || t.canCreate)))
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

async function trackerAuth(row: Row) {
  const auth = await getIntegrationAuth(row.id)
  if (
    !auth.accessToken ||
    auth.installation !== installationIdentity(row) ||
    trackerIdentity({ ...row, config: auth.config }).scope !== trackerIdentity(row).scope
  )
    throw new ValidationError('CONNECTION_CHANGED', 'Check the tracker connection and try again')
  return auth
}

/** A reference is always resolved against the configured destination, never fetched as a URL. */
export async function inspectTrackerItem(row: Row, reference: string) {
  const inspect = getIntegration(row.integrationType)?.issues?.inspect
  if (!inspect) throw new ValidationError('NOT_SUPPORTED', 'This tracker cannot verify an item')
  const { accessToken, config, secrets } = await trackerAuth(row)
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
  const integration = await activeTracker(type, scope)
  const { accessToken, config } = await trackerAuth(integration)
  return search({ accessToken, config, query })
}
