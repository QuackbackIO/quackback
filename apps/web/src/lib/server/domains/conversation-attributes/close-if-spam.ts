/**
 * Close-spam harvest: when Quackback AI classifies a conversation as spam (select
 * key `spam`, option label `Spam`) and the workspace setting is on, close
 * via a bounded service actor — the same close a workflow `close` action
 * uses, not the inbound spam-file primitive. A service-actor close is what
 * W3 already maps onto the escalated assistant-wait edge. Only call after
 * AI-sourced attribute writes land — teammate-authored flips must never
 * reach this function.
 */
import type { ConversationId } from '@quackback/ids'
import { readAttributeValue } from '@/lib/shared/conversation/attribute-values'
import { logger } from '@/lib/server/logger'
import { boundedServiceActor } from '@/lib/server/policy/service-actor'
import { AUTOMATION_PERMISSIONS } from '@/lib/server/domains/workflows/workflow-actor-permissions'
import { getWorkflowCloseSpamSettings } from '@/lib/server/domains/settings/settings.workflows'

const log = logger.child({ component: 'close-if-spam' })

export interface ClassifiedOption {
  key: string
  optionId: string | null
  optionLabel: string
}

class SpamChoiceChanged extends Error {}

export async function maybeCloseConversationIfSpamClassified(
  conversationId: ConversationId,
  applied: readonly ClassifiedOption[]
): Promise<void> {
  const spam = applied.find((option) => option.key === 'spam' && option.optionLabel === 'Spam')
  if (!spam?.optionId) return
  const settings = await getWorkflowCloseSpamSettings()
  if (!settings.enabled) return

  try {
    const { setConversationStatus } =
      await import('@/lib/server/domains/conversation/conversation.service')
    await setConversationStatus(
      conversationId,
      'closed',
      boundedServiceActor(AUTOMATION_PERMISSIONS),
      undefined,
      undefined,
      {
        // A teammate can change the field while the classification note is
        // being saved. Check the locked row even if they chose Spam too.
        beforeWrite(current) {
          const saved = readAttributeValue(current.customAttributes.spam)
          if (saved?.src !== 'ai' || saved.v !== spam.optionId) throw new SpamChoiceChanged()
        },
      }
    )
  } catch (err) {
    if (err instanceof SpamChoiceChanged) return
    log.warn({ err, conversationId }, 'close-spam failed')
  }
}
