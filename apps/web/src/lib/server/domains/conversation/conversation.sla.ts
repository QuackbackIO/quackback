import type { Conversation, Transaction } from '@/lib/server/db'

// Replies and handoffs can wake a snooze without emitting a status change.
export async function settleConversationSnooze(
  tx: Transaction,
  row: Conversation,
  previousStatus: Conversation['status'],
  at = row.updatedAt ?? new Date()
) {
  if (!row.slaApplied || previousStatus === row.status) return
  if (previousStatus !== 'snoozed' && row.status !== 'snoozed') return
  const { settleSnooze } = await import('../sla/sla.pause-reconcile')
  await settleSnooze(tx, row, at)
}
