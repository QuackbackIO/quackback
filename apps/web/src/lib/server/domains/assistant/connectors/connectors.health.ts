import { ConflictError } from '@/lib/shared/errors'
import type { ConnectorGuard } from './connector-access'
import { eq } from 'drizzle-orm'
import { db as defaultDb, connectors } from '@/lib/server/db'
import type { Executor } from '@/lib/server/domains/principals/principal.factory'
import type { ConnectorId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { ConnectorReconnectRequiredError } from './connector-tokens'
import { discoverInto, getConnector } from './connectors.service'

const log = logger.child({ component: 'assistant-connectors' })

export async function refreshConnector(
  id: ConnectorId,
  authorize: ConnectorGuard,
  execDb: Executor = defaultDb
) {
  const existing = await getConnector(id, execDb)
  if (!existing) return null
  authorize(existing.assignments)
  // Remote discovery happens outside the transaction. A separate edit of
  // permissions or authentication always wins over an in-flight refresh. A
  // token renewed on the way is written to `existing` too, so it is no conflict.
  let diff: Awaited<ReturnType<typeof discoverInto>> | undefined
  let failure = 'Refresh failed'
  try {
    diff = await discoverInto(existing, execDb)
  } catch (err) {
    if (err instanceof ConnectorReconnectRequiredError) failure = 'Authorization expired'
    log.warn({ id, code: (err as Error).name }, 'connector refresh failed')
  }
  return execDb.transaction(async (tx) => {
    const [row] = await tx.select().from(connectors).where(eq(connectors.id, id)).for('update')
    if (!row) return null
    authorize(row.assignments)
    if (
      existing.secrets !== row.secrets ||
      existing.authMode !== row.authMode ||
      existing.url !== row.url ||
      JSON.stringify(existing.toolPolicies) !== JSON.stringify(row.toolPolicies)
    ) {
      throw new ConflictError('CONFLICT', 'Connector configuration changed. Refresh again.')
    }
    const now = new Date()
    const [updated] = await tx
      .update(connectors)
      .set(
        diff
          ? {
              tools: diff.tools,
              toolPolicies: diff.toolPolicies,
              status: 'connected',
              lastSyncedAt: now,
              lastError: null,
              lastErrorAt: null,
              updatedAt: now,
            }
          : {
              status: 'error',
              lastError: failure,
              lastErrorAt: now,
              errorCount: row.errorCount + 1,
              updatedAt: now,
            }
      )
      .where(eq(connectors.id, id))
      .returning()
    return updated ?? null
  })
}

export async function deleteConnector(
  id: ConnectorId,
  authorize: ConnectorGuard,
  execDb: Executor = defaultDb
) {
  return execDb.transaction(async (tx) => {
    const [row] = await tx
      .select({ assignments: connectors.assignments })
      .from(connectors)
      .where(eq(connectors.id, id))
      .for('update')
    if (!row) return false
    authorize(row.assignments)
    await tx.delete(connectors).where(eq(connectors.id, id))
    return true
  })
}

export async function recordConnectorCall(
  id: ConnectorId,
  result: { ok: boolean; error?: string },
  execDb: Executor = defaultDb
): Promise<void> {
  const existing = await getConnector(id, execDb)
  if (!existing) return
  await execDb
    .update(connectors)
    .set(
      result.ok
        ? { lastCallAt: new Date(), status: existing.enabled ? 'connected' : existing.status }
        : {
            lastCallAt: new Date(),
            lastError: result.error ?? 'Tool call failed',
            lastErrorAt: new Date(),
            errorCount: existing.errorCount + 1,
            status: 'error',
          }
    )
    .where(eq(connectors.id, id))
}
