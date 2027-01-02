import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ConversationId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import type { MacroAction } from '@/lib/server/db'

// vi.hoisted so the fns exist when the (statically-imported, via the shared
// action executor) mock factories run at module load.
const {
  assignConversation,
  assignTeam,
  setConversationPriority,
  snoozeConversation,
  setConversationStatus,
  attachTag,
  setConversationAttribute,
  assertConversationVisible,
} = vi.hoisted(() => ({
  assertConversationVisible: vi.fn(),
  assignConversation: vi.fn(),
  assignTeam: vi.fn(async (_id: unknown, teamId: unknown) => ({ assignedTeamId: teamId })),
  setConversationPriority: vi.fn(),
  snoozeConversation: vi.fn(),
  setConversationStatus: vi.fn(),
  attachTag: vi.fn(),
  setConversationAttribute: vi.fn(),
}))

vi.mock('@/lib/server/domains/conversation/conversation.service', () => ({
  assignConversation,
  assignTeam,
  setConversationPriority,
  snoozeConversation,
  setConversationStatus,
}))
vi.mock('@/lib/server/domains/conversation/conversation-visibility', () => ({
  assertConversationVisible,
}))
vi.mock('@/lib/server/domains/conversation/conversation-tag.service', () => ({
  attachTag,
}))
vi.mock('@/lib/server/domains/conversation-attributes/set-attribute.service', () => ({
  setConversationAttribute,
}))

import { applyMacroActions } from '../macro.actions'

const conversationId = 'conversation_1' as ConversationId
const actor = {
  principalId: 'principal_a',
  role: 'admin',
  principalType: 'user',
} as unknown as Actor

beforeEach(() => {
  vi.clearAllMocks()
})

describe('applyMacroActions', () => {
  it.each([
    { type: 'assign_agent', principalId: 'principal_b' },
    { type: 'assign_team', teamId: 'team_b' },
    { type: 'add_tag', tagId: 'ctag_1' },
    { type: 'set_attribute', key: 'plan', value: 'scale' },
  ] satisfies MacroAction[])('checks $type before an earlier action can run', async (action) => {
    const limited: Actor = {
      ...actor,
      permissions: new Set(['conversation.reply', 'conversation.set_status']),
    }
    await expect(
      applyMacroActions(conversationId, [{ type: 'close' }, action], limited)
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'Access denied. You cannot apply every action in this macro.',
    })
    expect(setConversationStatus).not.toHaveBeenCalled()
    expect(assignTeam).not.toHaveBeenCalled()
    expect(assignConversation).not.toHaveBeenCalled()
    expect(attachTag).not.toHaveBeenCalled()
    expect(setConversationAttribute).not.toHaveBeenCalled()
  })

  it('checks the conversation for the actor first, and runs nothing when it is hidden', async () => {
    assertConversationVisible.mockRejectedValueOnce(new Error('Conversation not found'))
    await expect(
      applyMacroActions(conversationId, [{ type: 'set_priority', priority: 'high' }], actor)
    ).rejects.toThrow('Conversation not found')
    expect(assertConversationVisible).toHaveBeenCalledWith(conversationId, actor)
    expect(setConversationPriority).not.toHaveBeenCalled()
  })

  it('dispatches each supported action to its conversation service', async () => {
    const actions: MacroAction[] = [
      { type: 'assign_agent', principalId: 'principal_x' },
      { type: 'assign_team', teamId: 'team_1' },
      { type: 'add_tag', tagId: 'ctag_1' },
      { type: 'set_priority', priority: 'high' },
      { type: 'snooze', preset: 'tomorrow' },
      { type: 'close' },
    ]
    const applied = await applyMacroActions(conversationId, actions, actor)

    // The trailing arg on assignment/status ops is workflow attribution — a
    // macro has no workflow name, so it arrives as undefined.
    // A macro run is one system effect after its start check: every writer
    // gets systemCascade, so a later action still applies after an earlier
    // one moved the conversation out of the actor's scope.
    const system = { systemCascade: true }
    expect(assignConversation).toHaveBeenCalledWith(
      conversationId,
      'principal_x',
      actor,
      undefined,
      system
    )
    expect(assignTeam).toHaveBeenCalledWith(conversationId, 'team_1', actor, undefined, system)
    expect(attachTag).toHaveBeenCalledWith(conversationId, 'ctag_1')
    expect(setConversationPriority).toHaveBeenCalledWith(conversationId, 'high', actor, system)
    expect(snoozeConversation).toHaveBeenCalledWith(conversationId, expect.any(Date), actor, system)
    // The 5th argument is the close lifecycle: an explicit close, not an auto-close.
    expect(setConversationStatus).toHaveBeenCalledWith(
      conversationId,
      'closed',
      actor,
      undefined,
      'closed',
      system
    )
    expect(applied).toEqual([
      'assigned',
      'assigned to team',
      'tagged',
      'priority high',
      'snoozed',
      'closed',
    ])
  })

  it('snooze until_reply defers with a null wake time', async () => {
    await applyMacroActions(conversationId, [{ type: 'snooze', preset: 'until_reply' }], actor)
    expect(snoozeConversation).toHaveBeenCalledWith(conversationId, null, actor, {
      systemCascade: true,
    })
  })

  it('applies set_attribute as the invoking teammate (macros run as the agent)', async () => {
    const applied = await applyMacroActions(
      conversationId,
      [{ type: 'set_attribute', key: 'plan', value: 'scale' }],
      actor
    )
    expect(setConversationAttribute).toHaveBeenCalledWith(
      { conversationId },
      'plan',
      'scale',
      'teammate',
      undefined,
      { principalId: actor.principalId, workflowId: undefined, cause: undefined }
    )
    expect(applied).toEqual(['set plan'])
  })

  it('continues past a failing action', async () => {
    assignConversation.mockRejectedValueOnce(new Error('boom'))
    const applied = await applyMacroActions(
      conversationId,
      [{ type: 'assign_agent', principalId: 'principal_x' }, { type: 'close' }],
      actor
    )
    expect(applied).toEqual(['closed'])
    expect(setConversationStatus).toHaveBeenCalled()
  })
})
