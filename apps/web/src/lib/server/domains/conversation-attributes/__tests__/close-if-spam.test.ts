import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationId } from '@quackback/ids'

const { getWorkflowCloseSpamSettings, setConversationStatus } = vi.hoisted(() => ({
  getWorkflowCloseSpamSettings: vi.fn(async () => ({ enabled: false })),
  setConversationStatus: vi.fn(),
}))

vi.mock('@/lib/server/domains/settings/settings.workflows', () => ({
  getWorkflowCloseSpamSettings,
}))
vi.mock('@/lib/server/domains/conversation/conversation.service', () => ({
  setConversationStatus,
}))

import { maybeCloseConversationIfSpamClassified } from '../close-if-spam'

const spam = { key: 'spam', optionId: 'opt_spam', optionLabel: 'Spam' }
const conversationId = 'conversation_1' as ConversationId

beforeEach(() => {
  getWorkflowCloseSpamSettings.mockReset()
  getWorkflowCloseSpamSettings.mockResolvedValue({ enabled: true })
  setConversationStatus.mockReset()
  setConversationStatus.mockResolvedValue({})
})

describe('maybeCloseConversationIfSpamClassified', () => {
  it('closes via a service actor when spam is classified and the setting is on', async () => {
    await maybeCloseConversationIfSpamClassified(conversationId, [spam])
    expect(setConversationStatus).toHaveBeenCalledTimes(1)
    expect(setConversationStatus).toHaveBeenCalledWith(
      conversationId,
      'closed',
      expect.objectContaining({ principalType: 'service', principalId: null }),
      undefined,
      undefined,
      { beforeWrite: expect.any(Function) }
    )
  })

  it.each([
    ['a teammate changed the choice', { v: 'opt_legit', src: 'teammate' }, false],
    ['a teammate chose Spam', { v: 'opt_spam', src: 'teammate' }, false],
    ['a workflow chose Spam', { v: 'opt_spam', src: 'workflow' }, false],
    ['a customer chose Spam', { v: 'opt_spam', src: 'customer' }, false],
    ['a legacy choice has no source', 'opt_spam', false],
    ['the choice was cleared', undefined, false],
    ['AI changed the choice', { v: 'opt_legit', src: 'ai' }, false],
    ['the AI choice still holds', { v: 'opt_spam', src: 'ai' }, true],
  ] as const)('checks the locked row when %s', async (_reason, value, expected) => {
    const write = vi.fn()
    setConversationStatus.mockImplementationOnce(
      async (_id, _status, _actor, _notice, _lifecycle, opts) => {
        opts.beforeWrite({ customAttributes: { spam: value } })
        write()
      }
    )
    await maybeCloseConversationIfSpamClassified(conversationId, [spam])
    expect(setConversationStatus).toHaveBeenCalledOnce()
    expect(write).toHaveBeenCalledTimes(expected ? 1 : 0)
  })

  it.each([
    { key: 'spam', optionId: 'opt_legit', optionLabel: 'Legit' },
    { key: 'spam', optionId: null, optionLabel: '(cleared)' },
    { key: 'issue_type', optionId: 'other', optionLabel: 'Spam' },
  ])('ignores $key classified as $optionLabel', async (choice) => {
    await maybeCloseConversationIfSpamClassified(conversationId, [choice])
    expect(getWorkflowCloseSpamSettings).not.toHaveBeenCalled()
    expect(setConversationStatus).not.toHaveBeenCalled()
  })

  it('does not fire when the setting is off', async () => {
    getWorkflowCloseSpamSettings.mockResolvedValueOnce({ enabled: false })
    await maybeCloseConversationIfSpamClassified(conversationId, [spam])
    expect(setConversationStatus).not.toHaveBeenCalled()
  })
})
