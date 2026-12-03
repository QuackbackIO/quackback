/**
 * Undoing a settings receipt: the audit row of a direct write.
 */
import { and, auditLog, db, eq, settings } from '@/lib/server/db'
import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { settingsReceiptIdSchema, type SettingsArea } from '@/lib/shared/settings-registry'
import { recordAuditEventInTransaction } from '@/lib/server/audit/log'
import { invalidateSettingsCache } from '@/lib/server/domains/settings/settings.helpers'
import type { SettingsApplyReceipt } from '@/lib/server/domains/assistant/settings-proposals.storage'
import { recordEmailSwitchChangesInTransaction } from '@/lib/server/domains/settings/settings.email-switches'
import { getSettingsArea } from './registry'
import { auditActor, type SettingsCaller } from './service'

export interface UndoSettingsResult {
  id: string
  area: SettingsArea
  undone: true
  undoneAt: string
}

export interface UndoSettingsOutcome {
  status: 'undone'
  result: UndoSettingsResult
}

/**
 * Undo a receipt, the audit row of a direct write, while the values it wrote
 * have not moved.
 */
export async function undoSettingsReceipt(
  caller: SettingsCaller,
  receiptId: string
): Promise<UndoSettingsOutcome> {
  const { actor } = caller
  const parsed = settingsReceiptIdSchema.safeParse(receiptId)
  if (!parsed.success)
    throw new NotFoundError('SETTINGS_RECEIPT_NOT_FOUND', 'Settings receipt not found')
  const result = await db.transaction(async (tx) => {
    const [receiptRow] = await tx
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.id, receiptId as never), eq(auditLog.eventType, 'settings.applied')))
      .limit(1)
    const receipt = (receiptRow?.metadata as { receipt?: SettingsApplyReceipt } | null)?.receipt
    if (!receiptRow || !receipt)
      throw new NotFoundError('SETTINGS_RECEIPT_NOT_FOUND', 'Settings receipt not found')
    const entry = getSettingsArea(receiptRow.targetId ?? '')
    caller.assertAreaScope?.(entry.id)
    // Serialise undo and apply on the one settings row.
    const [before] = await tx.select().from(settings).limit(1).for('update')
    const [already] = await tx
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.eventType, 'settings.undone'), eq(auditLog.targetId, receiptId)))
      .limit(1)
    if (already)
      throw new ConflictError('SETTINGS_UNDO_UNAVAILABLE', 'This change was already undone')
    try {
      await entry.undo(tx, actor, receipt)
    } catch (error) {
      if ((error as { code?: string }).code === 'SETTINGS_UNDO_CONFLICT')
        throw new ConflictError('SETTINGS_UNDO_CONFLICT', (error as Error).message)
      throw error
    }
    const actorForAudit = await auditActor(tx, actor)
    await recordAuditEventInTransaction(tx, {
      event: 'settings.undone',
      actor: actorForAudit,
      target: { type: 'settings_receipt', id: receiptId },
      before: receipt.changes.map((change) => ({ id: change.id, value: change.after })),
      after: receipt.changes.map((change) => ({ id: change.id, value: change.before })),
      metadata: { area: receiptRow.targetId, principalId: actor.principalId },
    })
    // An email the undo turns on or off is audited as the Emails tab audits it.
    const [after] = await tx.select().from(settings).limit(1)
    if (before && after)
      await recordEmailSwitchChangesInTransaction(tx, { auditActor: actorForAudit }, before, after)
    return entry.id
  })
  await invalidateSettingsCache()
  return {
    status: 'undone',
    result: { id: receiptId, area: result, undone: true, undoneAt: new Date().toISOString() },
  }
}
