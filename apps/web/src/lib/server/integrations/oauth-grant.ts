import { randomBytes } from 'node:crypto'
import type { PrincipalId } from '@quackback/ids'
import { db, eq, integrations } from '@/lib/server/db'
import { kvGet, kvSetNx } from '@/lib/server/kv/pg-kv'
import {
  continuedPermissions,
  type Initiator,
} from '@/lib/server/domains/api-keys/continued-authority'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'
import { assertCanSubscribeToEvents } from '@/lib/server/domains/webhooks/webhook-event-access'
import { assertMayResumeSync } from './sync-permissions'
import { installationRevision } from './sync/identity'
import { STATE_EXPIRY_MS } from './oauth'

type Consent = { workspaceId: string; principalId: PrincipalId; nonce: string; delegated?: boolean }
interface Approval {
  initiator: Initiator
  provider: string
  expectedInstallation: string | null
}
const ttl = Math.ceil(STATE_EXPIRY_MS / 1000)
const prefix = 'integrations:approval:'

async function installation(provider: string) {
  const row = await db.query.integrations.findFirst({
    where: eq(integrations.integrationType, provider),
    columns: { id: true, connectedAt: true, updatedAt: true },
  })
  return row ? installationRevision(row) : null
}

export async function beginIntegrationApproval(initiator: Initiator, provider: string) {
  const nonce = randomBytes(24).toString('base64url')
  const approval: Approval = {
    initiator,
    provider,
    expectedInstallation: await installation(provider),
  }
  if (!(await kvSetNx(prefix + nonce, approval, ttl)))
    throw new ForbiddenError('FORBIDDEN', 'Start authorization again.')
  return nonce
}

async function stillPermitted(who: Initiator, provider: string) {
  const held = await continuedPermissions(who, ['write:feedback', 'write:settings', 'write:access'])
  if (!held?.has(PERMISSIONS.INTEGRATION_MANAGE)) return false
  const row = await db.query.integrations.findFirst({
    where: eq(integrations.integrationType, provider),
    columns: { id: true, config: true },
    with: { eventMappings: { columns: { enabled: true, eventType: true } } },
  })
  // A reconnection also moves existing event subscriptions. continuedPermissions
  // has already intersected the key scopes with both sets of grants.
  try {
    assertMayResumeSync(row?.config, held)
    assertCanSubscribeToEvents(
      row?.eventMappings.filter((m) => m.enabled).map((m) => m.eventType) ?? [],
      { scopes: null, permissions: held }
    )
  } catch {
    return false
  }
  return true
}

/** Called only after verifying the state, callback session, initiator and cookie.
 * No personal key reference is included in the browser or provider URL. */
export async function claimIntegrationApproval(state: Consent, provider: string) {
  const workspace = await db.query.settings.findFirst({ columns: { id: true } })
  if (!state.nonce || !workspace || workspace.id !== state.workspaceId) return null
  let who: Initiator = { principalId: state.principalId }
  const expectedInstallation = await installation(provider)
  if (state.delegated) {
    const saved = await kvGet<Approval>(prefix + state.nonce)
    if (
      !saved?.initiator.key ||
      saved.provider !== provider ||
      saved.initiator.principalId !== state.principalId ||
      saved.expectedInstallation !== expectedInstallation
    )
      return null
    who = saved.initiator
  }
  if (
    !(await stillPermitted(who, provider)) ||
    !(await kvSetNx(prefix + 'used:' + state.nonce, true, ttl))
  )
    return null
  return { expectedInstallation, stillPermitted: () => stillPermitted(who, provider) }
}
