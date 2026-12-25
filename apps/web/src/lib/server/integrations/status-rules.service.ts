import { isTypeId, type IntegrationId } from '@quackback/ids'
import { and, boards, db, eq, inArray, integrations, isNull, postStatuses } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { boardViewFilter } from '@/lib/server/policy/boards'
import { logger } from '@/lib/server/logger'
import { getIntegration } from './index'
import { withIntegrationReadAuth } from './token-refresh'
import { installationIdentity, syncDestination, syncHash } from './sync/identity'
import { legacyStatusMappings, validateStatusRules, type StatusRule } from './status-mapping'

const log = logger.child({ component: 'status-rules' })

/** Show only the board names the caller may see. Do not expose board settings. */
export function statusRuleBoards(actor: Actor) {
  return db
    .select({ id: boards.id, name: boards.name })
    .from(boards)
    .where(boardViewFilter(actor))
    .orderBy(boards.name)
}

export async function saveStatusRules(
  integrationId: IntegrationId,
  rules: StatusRule[],
  actor: Actor
) {
  const unavailable = {
    ok: false,
    code: 'unavailable',
    ruleId: null,
    externalStatus: null,
  } as const
  const integration = await db.query.integrations.findFirst({
    where: eq(integrations.id, integrationId),
  })
  if (!integration || integration.status !== 'active' || !integration.config.statusSyncEnabled)
    return unavailable
  const provider = getIntegration(integration.integrationType)
  if (!provider?.inbound) return unavailable
  const list = provider.listExternalStatuses
  let external: Set<string> | null = null
  // No network request while holding database locks. Permit clearing obsolete
  // rules even when the provider's status list cannot be fetched.
  if (list && rules.length) {
    try {
      const items = await withIntegrationReadAuth(integration.id, ({ accessToken, config }) =>
        accessToken ? list({ accessToken, config }) : Promise.resolve([])
      )
      external = new Set(items.map((s) => s.name))
    } catch (err) {
      log.warn({ err, integrationId }, 'could not verify external statuses')
      return unavailable
    }
  }
  const destination = (row: typeof integration) =>
    syncHash(syncDestination({ channelId: row.config.channelId }, row.config, provider))
  return db.transaction(async (tx) => {
    // Lock only the referenced rows, ignoring malformed ids before building
    // typed SQL parameters. Missing choices get a refusal on the affected row.
    const boardIds = rules
      .map((r) => r.boardId)
      .filter((id) => id !== null && isTypeId(id, 'board'))
    const statusIds = rules.map((r) => r.postStatusId).filter((id) => isTypeId(id, 'post_status'))
    const visibleBoards = await tx
      .select({ id: boards.id })
      .from(boards)
      .where(and(inArray(boards.id, boardIds), boardViewFilter(actor)))
      .for('share')
    const statuses = await tx
      .select({ id: postStatuses.id })
      .from(postStatuses)
      .where(and(inArray(postStatuses.id, statusIds), isNull(postStatuses.deletedAt)))
      .for('share')
    const error = validateStatusRules(rules, {
      boards: new Set(visibleBoards.map((b) => b.id)),
      statuses: new Set(statuses.map((s) => s.id)),
      external,
    })
    if (error) return error
    // Take board locks before the integration, as for inbound post creation.
    const [current] = await tx
      .select()
      .from(integrations)
      .where(eq(integrations.id, integrationId))
      .for('update')
    if (
      !current ||
      current.status !== 'active' ||
      !current.config.statusSyncEnabled ||
      current.integrationType !== integration.integrationType ||
      installationIdentity(current) !== installationIdentity(integration) ||
      destination(current) !== destination(integration)
    )
      return unavailable

    await tx
      .update(integrations)
      .set({
        config: { ...current.config, statusRules: rules, ...legacyStatusMappings(rules) },
        updatedAt: new Date(),
      })
      .where(eq(integrations.id, integrationId))
    return { ok: true } as const
  })
}
