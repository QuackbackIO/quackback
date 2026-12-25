import type { Transaction } from '@/lib/server/db'
import { recordAuditEventInTransaction } from '@/lib/server/audit/log'
import { configChanges } from './config-changes'
import type { AssistantConfigAuditActor } from './settings.assistant'

/** Audits what a widget settings save changed, in the saving transaction. */
export async function recordWidgetConfigChange(
  tx: Transaction,
  settingsId: string,
  before: unknown,
  after: unknown,
  actor: AssistantConfigAuditActor
): Promise<void> {
  const transitions = configChanges(before, after, 'widget')
  if (transitions.length === 0) return
  const { headers, ...auditActor } = actor
  await recordAuditEventInTransaction(tx, {
    event: 'widget.config.changed',
    actor: auditActor,
    headers,
    target: { type: 'settings', id: settingsId },
    metadata: { changedPaths: transitions.map((change) => change.path), transitions },
  })
}
