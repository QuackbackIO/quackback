import { describe, it, expect, beforeEach, vi } from 'vitest'

const mockConfig = vi.hoisted(() => ({
  aiChatModel: undefined as string | undefined,
  aiPostTranslationModel: undefined as string | undefined,
  aiWorkflowTranslationModel: undefined as string | undefined,
}))

vi.mock('@/lib/server/config', () => ({ config: mockConfig }))

import { getChatModel } from '../models'

beforeEach(() => {
  mockConfig.aiChatModel = undefined
  mockConfig.aiPostTranslationModel = undefined
  mockConfig.aiWorkflowTranslationModel = undefined
})

describe.each([
  ['postTranslation', 'aiPostTranslationModel'],
  ['workflowTranslation', 'aiWorkflowTranslationModel'],
] as const)('getChatModel(%s)', (feature, key) => {
  it('rides the chat-model role default', () => {
    mockConfig.aiChatModel = 'some-chat-model'
    expect(getChatModel(feature)).toBe('some-chat-model')
  })

  it('prefers its own override', () => {
    mockConfig.aiChatModel = 'some-chat-model'
    mockConfig[key] = 'small-model'
    expect(getChatModel(feature)).toBe('small-model')
  })

  it('is disabled when nothing is configured', () => {
    expect(getChatModel(feature)).toBeNull()
  })

  it('is switched off by "off" while chat stays on', () => {
    mockConfig.aiChatModel = 'some-chat-model'
    mockConfig[key] = 'off'
    expect(getChatModel(feature)).toBeNull()
    expect(getChatModel('summary')).toBe('some-chat-model')
  })
})
