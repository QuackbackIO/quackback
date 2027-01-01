import type { AssistantInvolvementId, ConversationId } from '@quackback/ids'
import type { AssistantHandoffReason, Transaction } from '@/lib/server/db'
import type { ConversationAuthorInput } from '@/lib/server/domains/conversation/conversation.types'
import {
  appendAssistantHandoffNote,
  stageAssistantHandoff,
} from '@/lib/server/domains/conversation/conversation.service'
import type { AssistantWait } from '@/lib/server/domains/workflows/workflow-wait-queue'
import { logger } from '@/lib/server/logger'
import { enqueueHandoff } from '../conversation/assistant-handoff-queue'

const log = logger.child({ component: 'assistant-orchestrator' })

/** The teammate-facing handoff note for a turn that filed actions to confirm. */
export function proposalHandoffNote(proposed: readonly { summary: string }[]) {
  const summaries = proposed.map((p) => p.summary.trim().replace(/[.!?]+$/u, ''))
  return {
    reason: 'awaiting_confirmation' as const,
    customerNeed:
      summaries.length === 1
        ? `a teammate to confirm this action: ${summaries[0]}`
        : `a teammate to confirm these actions: ${summaries.join('; ')}`,
    attempted: [],
    recommendedNextStep: 'Confirm or decline the action card in this conversation',
  }
}

export async function stageHandoff(
  tx: Transaction,
  conversationId: ConversationId,
  involvementId: AssistantInvolvementId,
  reason: AssistantHandoffReason,
  author: ConversationAuthorInput,
  note?: Parameters<typeof appendAssistantHandoffNote>[1],
  workflowWait?: AssistantWait
) {
  const publishNote = note
    ? await appendAssistantHandoffNote(conversationId, note, author, tx)
    : undefined
  const staged = await stageAssistantHandoff(tx, conversationId, author.principalId)
  await enqueueHandoff(tx, involvementId, conversationId, staged.team, reason, author, workflowWait)
  return async () => {
    try {
      await publishNote?.()
      await staged.publish()
    } catch (err) {
      // The recovery job owns the durable work. Do not announce twice.
      log.warn({ err, conversationId }, 'could not publish the committed handoff')
    }
  }
}
