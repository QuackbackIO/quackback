import type { IntegrationId, BoardId } from '@quackback/ids'
import { and, boards, db, eq, integrations, isNull } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import { canCreatePost } from '@/lib/server/policy/posts'
import { ConflictError, ValidationError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { getIntegration } from './index'
import { getIntegrationAuth } from './token-refresh'
import { buildWebhookCallbackUrl, generateWebhookSecret } from './webhook-registration'
import { installationIdentity, syncHash } from './sync/identity'

type Settings = { integrationId: IntegrationId; integrationType: 'linear' | 'jira' } & (
  { enabled: false } | { enabled: true; label: string; boardId: BoardId }
)

const log = logger.child({ component: 'label-post' })
const changed = () =>
  new ConflictError('INTEGRATION_CHANGED', 'The connection changed. Reload and try again.')

export async function saveLabelSettings(input: Settings, actor: Actor) {
  const { integrationId, integrationType, enabled } = input
  const row = await db.query.integrations.findFirst({ where: eq(integrations.id, integrationId) })
  if (!row || row.status !== 'active' || row.integrationType !== integrationType) throw changed()
  const webhook = getIntegration(integrationType)?.webhookRegistration
  if (!webhook || webhook === 'manual') throw changed()
  const { config, accessToken, installation } = await getIntegrationAuth(integrationId)
  if (installationIdentity(row) !== installation) throw changed()
  const checkBoard = async () => {
    if (!input.enabled) return
    const board = await db.query.boards.findFirst({
      where: and(eq(boards.id, input.boardId), isNull(boards.deletedAt)),
      columns: { access: true },
    })
    if (!board || !canCreatePost(actor, board, undefined).allowed)
      throw new ValidationError('BOARD_NOT_AVAILABLE', 'Select an available board')
  }
  await checkBoard()
  const saved = config.labelToPost as Record<string, unknown> | undefined
  const oldId = typeof config.externalWebhookId === 'string' ? config.externalWebhookId : undefined
  const needWebhook = enabled || config.statusSyncEnabled === true
  const next: Record<string, unknown> = {
    labelToPost: input.enabled
      ? { enabled: true, label: input.label, boardId: input.boardId }
      : { enabled: false },
  }
  if (enabled && !config.channelId)
    throw new ValidationError('INTEGRATION_TARGET_REQUIRED', 'Select a destination first')
  // An existing Linear Issue subscription covers creates. An older Jira
  // status-only subscription needs replacing to include issue_created.
  const replace =
    enabled && (!oldId || !config.webhookSecret || (integrationType === 'jira' && !saved?.enabled))
  const unregister = async (externalWebhookId: string) => {
    if (!accessToken) return
    try {
      await webhook.unregister({ accessToken, config, externalWebhookId })
    } catch (err) {
      log.warn({ err, integrationId }, 'Could not retire a webhook')
    }
  }
  let registered: string | undefined
  if (replace) {
    if (!accessToken) throw changed()
    const callbackUrl = buildWebhookCallbackUrl(integrationType)
    const secret = generateWebhookSecret()
    const result = await webhook.register({
      accessToken,
      config: { ...config, ...next },
      secret,
      callbackUrl,
    })
    registered = result.externalWebhookId
    if (!registered) throw changed()
    Object.assign(next, {
      externalWebhookId: registered,
      webhookCallbackUrl: callbackUrl,
      webhookSecret: result.webhookSecret ?? secret,
    })
  }
  // Keep concurrent unrelated settings. Only retire the old webhook after a
  // successful save. A failed save cannot leave a second active subscription.
  try {
    await db.transaction(async (tx) => {
      if (input.enabled) {
        const [board] = await tx
          .select({ access: boards.access })
          .from(boards)
          .where(and(eq(boards.id, input.boardId), isNull(boards.deletedAt)))
          .for('share')
        if (!board || !canCreatePost(actor, board, undefined).allowed) throw changed()
      }
      const [current] = await tx
        .select()
        .from(integrations)
        .where(eq(integrations.id, integrationId))
        .for('update')
      if (!current || current.status !== 'active' || installationIdentity(current) !== installation)
        throw changed()
      const keys = ['channelId', 'cloudId', 'externalWebhookId', 'statusSyncEnabled', 'labelToPost']
      if (keys.some((key) => syncHash([config[key]]) !== syncHash([current.config[key]])))
        throw changed()
      const merged = { ...current.config, ...next }
      if (!needWebhook || replace) {
        delete merged.externalWebhookExpiresAt
        delete merged.externalWebhookRetryAt
      }
      if (!needWebhook) {
        delete merged.webhookSecret
        delete merged.externalWebhookId
        delete merged.webhookCallbackUrl
      }
      await tx
        .update(integrations)
        .set({ config: merged, updatedAt: new Date() })
        .where(eq(integrations.id, integrationId))
    })
  } catch (error) {
    if (registered && registered !== oldId) await unregister(registered)
    throw error
  }
  if (oldId && (!needWebhook || (registered && registered !== oldId))) await unregister(oldId)
  return { success: true }
}
