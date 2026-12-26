import type { ConversationId } from '@quackback/ids'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { assistantInvolvements, type AssistantHandoffReason } from '@/lib/server/db'
import { claimById, findJobByDedupeKey } from '@/lib/server/jobs/job-queue'
import { enqueueHandoff, runAssistantHandoff } from '../assistant-handoff-queue'
import { stageAssistantHandoff } from '../conversation.service'
import type { ConversationAuthorInput } from '../conversation.types'
import type { AssistantWait } from '../../workflows/workflow-wait-queue'

export async function claimHandoff(
  conversationId: ConversationId,
  reason: AssistantHandoffReason,
  author: ConversationAuthorInput,
  wait?: AssistantWait
) {
  const { involvement, notice } = await testDb.transaction(async (tx) => {
    const [involvement] = await tx
      .insert(assistantInvolvements)
      .values({
        conversationId,
        status: 'handed_off',
        triggeredBy: 'first_touch',
        handoffReason: reason,
        endedAt: new Date(),
      })
      .returning()
    const notice = await stageAssistantHandoff(tx, conversationId, author.principalId)
    await enqueueHandoff(tx, involvement.id, conversationId, notice.team, reason, author, wait)
    return { involvement, notice }
  })
  await notice.publish()
  const pending = await findJobByDedupeKey('assistant-handoff', involvement.id)
  const job = pending && (await claimById(pending.jobId, 90_000))
  if (!job) throw new Error('The committed handoff has no claimable job')
  return job
}

export async function deliverHandoff(...args: Parameters<typeof claimHandoff>) {
  await runAssistantHandoff(await claimHandoff(...args))
}
