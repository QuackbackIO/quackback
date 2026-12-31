import type { z } from 'zod'
import type {
  ConversationId,
  PrincipalId,
  ConversationTagId,
  TeamId,
  MacroId,
} from '@quackback/ids'
import type { bulkUpdateConversationsSchema } from '@/lib/shared/schemas/inbox-bulk'
import type { Actor } from '@/lib/server/policy/types'
import { NotFoundError } from '@/lib/shared/errors'
import { visibleConversationIds } from '../domains/conversation/conversation-visibility'

export async function updateConversations(
  data: z.infer<typeof bulkUpdateConversationsSchema>,
  actor: Actor,
  agent: {
    principalId: PrincipalId
    filingId: PrincipalId | null
    displayName: string
    avatarUrl?: string | null
  }
) {
  const {
    assignConversation,
    assignTeam,
    setConversationPriority,
    setConversationStatus,
    snoozeConversation,
    sendAgentMessage,
    restoreConversationFromSpam,
    deleteConversationPermanently,
  } = await import('@/lib/server/domains/conversation/conversation.service')
  const { assertRequiredAttributesForClose } =
    await import('@/lib/server/domains/conversation-attributes/close-guard')
  const { attachTag } = await import('@/lib/server/domains/conversation/conversation-tag.service')

  // Resolve the action into a single per-conversation op once, up front — the
  // acting agent, snooze wake-time, and assignee are computed a single time,
  // not per conversation.
  const action = data.action
  // A macro is fetched once for the whole batch and shared through one
  // promise: every item awaits the same fetch, and a missing/deleted macro
  // rejects each item with the same reason through the per-item catch below.
  const loadMacro = () =>
    action.type === 'macro'
      ? import('@/lib/server/domains/macros').then(({ getMacro }) =>
          getMacro(action.macroId as MacroId)
        )
      : null
  let macroPromise: ReturnType<typeof loadMacro> | undefined
  // A failure after the reply went out must not invite sending it again.
  const repliesSent = new Set<string>()
  const apply: (id: ConversationId) => Promise<unknown> = (() => {
    switch (action.type) {
      case 'assign': {
        const assignTo: PrincipalId | null =
          action.assignTo === 'me'
            ? agent.filingId
            : ((action.assignTo as PrincipalId | null) ?? null)
        return (id) => assignConversation(id, assignTo, actor)
      }
      case 'assign_team':
        return (id) => assignTeam(id, (action.teamId as TeamId | null) ?? null, actor)
      case 'priority':
        return (id) => setConversationPriority(id, action.priority, actor)
      case 'snooze': {
        const until = action.until ? new Date(action.until) : null
        return (id) => snoozeConversation(id, until, actor)
      }
      case 'tag': {
        // attachTag is idempotent (onConflictDoNothing), so a conversation
        // that already carries the label succeeds rather than failing.
        const tagId = action.tagId as ConversationTagId
        return (id) => attachTag(id, tagId)
      }
      case 'macro':
        // Render the body against each conversation's OWN visitor context,
        // post it as an agent reply, then run the bundled actions — the same
        // render + apply as the single-conversation applyMacroFn, sent
        // immediately instead of staged into a composer.
        return async (id) => {
          const macro = await (macroPromise ??= loadMacro())
          if (!macro) throw new NotFoundError('MACRO_NOT_FOUND', 'Macro not found')
          const { buildMacroContext, renderMacro, applyMacroActions, assertMacroActionsAllowed } =
            await import('@/lib/server/domains/macros')
          assertMacroActionsAllowed(macro.actions, actor)
          const body = renderMacro(macro.body, await buildMacroContext(id))
          await sendAgentMessage(
            id,
            body,
            {
              principalId: agent.principalId,
              displayName: agent.displayName,
              avatarUrl: agent.avatarUrl,
            },
            actor
          )
          repliesSent.add(id)
          const applied = await applyMacroActions(id, macro.actions, actor)
          if (applied.length !== macro.actions.length)
            throw new Error('Reply sent, some macro actions were not confirmed')
        }
      case 'close':
        // Teammate bulk close honors required-to-close per conversation;
        // a blocked thread lands in `failed` without aborting the batch.
        return async (id) => {
          await assertRequiredAttributesForClose(id)
          return setConversationStatus(id, 'closed', actor)
        }
      case 'reopen':
        return (id) => setConversationStatus(id, 'open', actor)
      case 'restore_spam':
        return (id) => restoreConversationFromSpam(id, actor)
      case 'delete_forever':
        return (id) => deleteConversationPermanently(id, actor)
    }
  })()

  // Every id is checked once, up front, for every action: a hidden id fails
  // exactly as a missing one does and its action never runs. Each write
  // still checks its own item.
  const visible = await visibleConversationIds(data.conversationIds, actor)
  const succeeded: string[] = []
  const failed: { id: string; reason: string; replySent?: true }[] = []
  for (const rawId of data.conversationIds) {
    if (!visible.has(rawId as ConversationId)) {
      failed.push({ id: rawId, reason: 'Conversation not found' })
      continue
    }
    try {
      await apply(rawId as ConversationId)
      succeeded.push(rawId)
    } catch (error) {
      failed.push({
        id: rawId,
        reason: error instanceof Error ? error.message : 'Unknown error',
        ...(repliesSent.has(rawId) && { replySent: true as const }),
      })
    }
  }
  return { succeeded, failed }
}
