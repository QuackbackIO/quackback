import type { z } from 'zod'
import type { IntegrationId } from '@quackback/ids'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { installationRevision } from '@/lib/server/integrations/sync/identity'
import {
  syncInstallation,
  changeMappings,
  switchSync,
  usableMaps,
} from '@/lib/server/integrations/status-sync'
import { assertTierFeature } from '../settings/tier-enforce'
import { parseTypeId } from './validation'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import type { connection, updateSync } from './status-sync-contract'

function integration(raw: string) {
  return parseTypeId<IntegrationId>(raw, 'integration')
}
export async function syncDetails(raw: string) {
  const { row, definition } = await syncInstallation(integration(raw))
  return {
    id: row.id,
    provider: row.integrationType,
    revision: installationRevision(row),
    enabled: row.config.statusSyncEnabled === true,
    registration:
      definition.webhookRegistration === 'manual'
        ? 'manual'
        : definition.webhookRegistration
          ? 'automatic'
          : 'unsupported',
    inbound: definition.inbound?.statusMode ?? null,
    outboundReview: !!definition.listExternalStatuses,
    ...usableMaps(row.config),
  }
}
async function audit(auth: ApiAuthContext, id: string, headers: Headers, changed: string[]) {
  await recordAuditEvent({
    event: 'integration.updated',
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'integration', id },
    metadata: { changed },
  })
}
export async function mapStatuses(
  auth: ApiAuthContext,
  raw: string,
  { revision, ...maps }: z.infer<typeof updateSync>,
  headers: Headers
) {
  await assertTierFeature('integrations', 'Integrations')
  await changeMappings(integration(raw), maps, revision)
  await audit(auth, raw, headers, Object.keys(maps))
  return syncDetails(raw)
}
export async function enableSync(
  auth: ApiAuthContext,
  raw: string,
  { revision }: z.infer<typeof connection>,
  headers: Headers
) {
  await assertTierFeature('integrations', 'Integrations')
  const result = await switchSync(integration(raw), true, undefined, revision)
  await audit(auth, raw, headers, ['statusSyncEnabled'])
  return {
    id: raw,
    enabled: true,
    manual: result.isManual,
    ...(result.isManual
      ? { callbackUrl: result.callbackUrl, webhookSecret: result.manualSecret }
      : {}),
  }
}
export async function disableSync(
  auth: ApiAuthContext,
  raw: string,
  { revision }: z.infer<typeof connection>,
  headers: Headers
) {
  const { cleanupRequired } = await switchSync(integration(raw), false, undefined, revision)
  await audit(auth, raw, headers, ['statusSyncEnabled'])
  return { id: raw, enabled: false, cleanupRequired }
}
