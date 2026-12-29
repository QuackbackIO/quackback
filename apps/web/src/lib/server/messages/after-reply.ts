import type { ConversationMessageId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'reply' })

/** The reply has committed. Start each step immediately and keep failures
 *  independent. Errors from a query or a publisher can contain the reply. */
export async function afterReply<T>(
  messageId: ConversationMessageId,
  step: string,
  run: () => T | Promise<T>
): Promise<T | undefined> {
  try {
    return await run()
  } catch {
    log.warn({ messageId, step }, 'reply follow-up failed')
  }
}
