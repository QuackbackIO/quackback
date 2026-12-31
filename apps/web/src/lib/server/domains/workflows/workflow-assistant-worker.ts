import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { runAssistantTurnForConversation } from '../assistant/assistant.orchestrator'
import { isPairedWithCustomerTicket } from '../conversation/conversation.service'
import { prepareAssistantAnswer } from './workflow-assistant-turn'

export async function runAssistantTurn(job: ClaimedJob) {
  const ready = await prepareAssistantAnswer(job)
  if (!ready) return
  const { conversationId, step, options } = ready
  if (step) {
    return runAssistantTurnForConversation(conversationId, {
      surface: 'workflow_step',
      stepInstructions: step.instructions,
      ...options,
    })
  }
  if (await isPairedWithCustomerTicket(conversationId)) return
  await runAssistantTurnForConversation(conversationId, options)
}
