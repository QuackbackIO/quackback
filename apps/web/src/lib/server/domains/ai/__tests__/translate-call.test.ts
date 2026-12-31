import { describe, it, expect, vi, beforeEach } from 'vitest'
import { z } from 'zod'

const mockConfig = vi.hoisted(() => ({
  openaiApiKey: 'test-key' as string | undefined,
  openaiBaseUrl: 'http://localhost:9999/v1' as string | undefined,
}))
vi.mock('@/lib/server/config', () => ({ config: mockConfig }))

const budget = vi.hoisted(() => ({
  exhausted: false,
  fails: false,
  windowStart: new Date('2026-11-01T00:00:00.000Z'),
}))
vi.mock('@/lib/server/domains/ai/ai-budget', () => ({
  getAiBudgetStatus: async () => {
    if (budget.fails) throw new Error('budget read failed')
    return {
      cap: 1000,
      used: budget.exhausted ? 1200 : 10,
      exhausted: budget.exhausted,
      window: {
        kind: 'month',
        start: budget.windowStart,
        end: new Date(budget.windowStart.getTime() + 30 * 24 * 60 * 60 * 1000),
      },
    }
  },
}))

const logged = vi.hoisted(() => ({ warn: [] as Array<{ ctx: unknown; msg: unknown }> }))
vi.mock('@/lib/server/logger', () => {
  const noop = () => {}
  const make = (): Record<string, unknown> => ({
    trace: noop,
    debug: noop,
    info: noop,
    error: noop,
    fatal: noop,
    warn: (ctx: unknown, msg: unknown) => logged.warn.push({ ctx, msg }),
    child: () => make(),
  })
  return { logger: make() }
})

const mockChat = vi.fn()
vi.mock('@tanstack/ai', () => ({ chat: (...args: unknown[]) => mockChat(...args) }))
vi.mock('@tanstack/ai-openai/compatible', () => ({
  openaiCompatibleText: (...args: unknown[]) => ({ kind: 'text', args }),
}))
vi.mock('@/lib/server/domains/ai/config', () => ({
  isAiClientConfigured: (apiKey?: string, baseUrl?: string) => Boolean(apiKey) && Boolean(baseUrl),
  structuredOutputProviderOptions: () => ({}),
}))
const usageParams: unknown[] = []
vi.mock('@/lib/server/domains/ai/usage-middleware', () => ({
  createUsageLoggingMiddleware: (params: unknown) => {
    usageParams.push(params)
    return { name: 'ai-usage-logging', settled: async () => {} }
  },
}))
const mockGetChatModel = vi.fn()
vi.mock('@/lib/server/domains/ai/models', () => ({
  getChatModel: (...args: unknown[]) => mockGetChatModel(...args),
}))

import {
  AiAllowanceExhaustedError,
  callTranslationModel,
  translationOverAllowance,
} from '../translate-call'

const schema = z.object({ content: z.string() })

function input(overrides: Partial<Parameters<typeof callTranslationModel>[0]> = {}) {
  return {
    feature: 'workflowTranslation' as const,
    pipelineStep: 'workflow_translation',
    label: 'workflow translation',
    allowance: 'count' as const,
    system: 'Translate.',
    user: 'Hello',
    metadata: { nodeId: 'n1' },
    outputSchema: schema,
    ...overrides,
  }
}

const allowanceWarnings = () => logged.warn.filter((w) => String(w.msg).includes('AI allowance'))

beforeEach(() => {
  mockChat.mockReset()
  mockGetChatModel.mockReset()
  mockGetChatModel.mockReturnValue('gpt-test')
  mockConfig.openaiApiKey = 'test-key'
  budget.exhausted = false
  budget.fails = false
  logged.warn.length = 0
  usageParams.length = 0
})

describe('callTranslationModel', () => {
  it('calls the feature dial with its pipeline step and returns the parsed answer', async () => {
    mockChat.mockResolvedValue({ content: 'Bonjour' })
    await expect(callTranslationModel(input())).resolves.toEqual({ content: 'Bonjour' })
    expect(mockGetChatModel).toHaveBeenCalledWith('workflowTranslation')
    expect(usageParams[0]).toMatchObject({
      pipelineStep: 'workflow_translation',
      model: 'gpt-test',
      metadata: { nodeId: 'n1' },
    })
    expect(mockChat.mock.calls[0][0]).toMatchObject({
      systemPrompts: ['Translate.'],
      messages: [{ role: 'user', content: 'Hello' }],
      outputSchema: schema,
    })
  })

  it('returns null without a call when the dial is off or AI is not configured', async () => {
    mockGetChatModel.mockReturnValue(null)
    await expect(callTranslationModel(input())).resolves.toBeNull()
    mockGetChatModel.mockReturnValue('gpt-test')
    mockConfig.openaiApiKey = undefined
    await expect(callTranslationModel(input())).resolves.toBeNull()
    expect(mockChat).not.toHaveBeenCalled()
  })

  it("'stop' makes no call once the allowance is used up", async () => {
    budget.exhausted = true
    const call = callTranslationModel(input({ allowance: 'stop' }))
    await expect(call).rejects.toBeInstanceOf(AiAllowanceExhaustedError)
    expect(mockChat).not.toHaveBeenCalled()
  })

  it("'stop' calls while allowance remains", async () => {
    mockChat.mockResolvedValue({ content: 'Bonjour' })
    await expect(callTranslationModel(input({ allowance: 'stop' }))).resolves.toEqual({
      content: 'Bonjour',
    })
  })

  it("'stop' makes no call when the allowance cannot be read", async () => {
    budget.fails = true
    await expect(callTranslationModel(input({ allowance: 'stop' }))).rejects.toThrow(
      'budget read failed'
    )
    expect(mockChat).not.toHaveBeenCalled()
  })

  it("'count' keeps calling past the allowance and warns once per step per window", async () => {
    budget.exhausted = true
    budget.windowStart = new Date('2026-07-01T00:00:00.000Z')
    mockChat.mockResolvedValue({ content: 'Bonjour' })
    await callTranslationModel(input())
    await callTranslationModel(input())
    expect(mockChat).toHaveBeenCalledTimes(2)
    expect(allowanceWarnings()).toHaveLength(1)
    // Another feature in the same window gets its own one warning.
    await callTranslationModel(input({ pipelineStep: 'inbox_translation' }))
    expect(allowanceWarnings()).toHaveLength(2)
  })

  it('passes a cancel signal through to the call', async () => {
    mockChat.mockResolvedValue({ content: 'Bonjour' })
    const controller = new AbortController()
    await callTranslationModel(input({ signal: controller.signal }))
    const passed = mockChat.mock.calls[0][0].abortController as AbortController
    expect(passed.signal.aborted).toBe(false)
    controller.abort()
    expect(passed.signal.aborted).toBe(true)
  })

  it('throws when the call fails', async () => {
    mockChat.mockRejectedValue(new Error('provider down'))
    await expect(callTranslationModel(input())).rejects.toThrow('provider down')
  })
})

describe('translationOverAllowance', () => {
  it('answers false when the allowance cannot be read', async () => {
    budget.fails = true
    await expect(translationOverAllowance('post_translation', 'post translation')).resolves.toBe(
      false
    )
  })
})
