/**
 * Real-Postgres proof of the workflow message translation cache: one model
 * call per block, language and wording; a failed check is remembered so the
 * same words are not sent again; a failed call stores nothing; an edited
 * block is translated afresh.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lines } from '../../ai/__tests__/capture-logs'

vi.mock('@/lib/server/logger', () => import('../../ai/__tests__/capture-logs'))

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// The provider URL and key the adapter is built with; the call itself is mocked.
vi.mock('@/lib/server/config', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/server/config')>()
  return {
    ...original,
    config: new Proxy(original.config, {
      get(target, prop) {
        if (prop === 'openaiApiKey') return 'test-key'
        if (prop === 'openaiBaseUrl') return 'http://localhost:9999/v1'
        return Reflect.get(target, prop)
      },
    }),
  }
})
vi.mock('@/lib/server/domains/ai/config', () => ({
  isAiClientConfigured: () => true,
  structuredOutputProviderOptions: () => ({}),
}))
vi.mock('@/lib/server/domains/ai/models', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/models')>()),
  getChatModel: () => 'gpt-test',
}))
vi.mock('@/lib/server/domains/ai/ai-budget', () => ({
  getAiBudgetStatus: async () => ({
    cap: 1000,
    used: 0,
    exhausted: false,
    window: { kind: 'month', start: new Date(), end: new Date() },
  }),
}))
vi.mock('@/lib/server/domains/ai/usage-middleware', () => ({
  createUsageLoggingMiddleware: () => ({ name: 'usage', settled: async () => {} }),
}))
const mockChat = vi.hoisted(() => vi.fn())
vi.mock('@tanstack/ai', () => ({ chat: (...args: unknown[]) => mockChat(...args) }))
vi.mock('@tanstack/ai-openai/compatible', () => ({ openaiCompatibleText: () => ({}) }))

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { workflowBlockTranslations, eq, type TiptapContent } from '@/lib/server/db'
import { createWorkflow } from '../workflow.service'
import { translateBlockForSend, type TranslatableBlock } from '../workflow-translation'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: workflowBlockTranslations.id }).from(workflowBlockTranslations).limit(0)
  },
})

const doc = (text: string): TiptapContent => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const block: TranslatableBlock = {
  kind: 'buttons',
  body: doc('How can we help?'),
  options: [
    { key: 'billing', label: 'Billing' },
    { key: 'bug', label: 'Bug' },
  ],
  allowTyping: false,
}
const answer = { body: 'Comment pouvons-nous aider ?', labels: ['Facturation', 'Panne'] }

let workflowId: Awaited<ReturnType<typeof createWorkflow>>['id']

async function rows() {
  return testDb
    .select()
    .from(workflowBlockTranslations)
    .where(eq(workflowBlockTranslations.workflowId, workflowId))
}

const send = (b: TranslatableBlock = block, targetLocale = 'fr') =>
  translateBlockForSend({ workflowId, nodeId: 'n1', block: b, sourceLocale: 'en', targetLocale })

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  mockChat.mockReset()
  const wf = await createWorkflow({
    name: 'Welcome',
    class: 'customer_facing',
    triggerType: 'conversation.created',
    graph: { nodes: [{ id: 't', type: 'trigger' }], edges: [] },
  })
  workflowId = wf.id
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe('translateBlockForSend', () => {
  it('translates once, then serves the cache for the same words and language', async () => {
    mockChat.mockResolvedValue(answer)
    const first = await send()
    const second = await send()
    expect(mockChat).toHaveBeenCalledTimes(1)
    for (const sent of [first, second]) {
      expect(sent).toMatchObject({
        options: [
          { key: 'billing', label: 'Facturation' },
          { key: 'bug', label: 'Panne' },
        ],
      })
    }
    expect(await rows()).toHaveLength(1)
  })

  it('makes a separate row per language', async () => {
    mockChat.mockResolvedValueOnce(answer)
    mockChat.mockResolvedValueOnce({
      body: 'Wie können wir helfen?',
      labels: ['Rechnung', 'Fehler'],
    })
    await send(block, 'fr')
    await send(block, 'de')
    expect((await rows()).map((r) => r.locale).sort()).toEqual(['de', 'fr'])
  })

  it('translates an edited block afresh', async () => {
    mockChat.mockResolvedValue(answer)
    await send()
    await send({ ...block, body: doc('What do you need?') })
    expect(mockChat).toHaveBeenCalledTimes(2)
    expect(new Set((await rows()).map((r) => r.sourceHash)).size).toBe(2)
  })

  it('remembers a translation that failed its checks and sends the original', async () => {
    mockChat.mockResolvedValue({ body: 'Bonjour', labels: ['Facturation'] })
    expect(await send()).toBeNull()
    expect(await send()).toBeNull()
    expect(mockChat).toHaveBeenCalledTimes(1)
    const [row] = await rows()
    expect(row).toMatchObject({ checkOk: false, bodyJson: null })
  })

  it('stores nothing when the call fails, so a later send tries again', async () => {
    mockChat.mockRejectedValueOnce(new Error('provider down'))
    expect(await send()).toBeNull()
    expect(await rows()).toHaveLength(0)
    mockChat.mockResolvedValueOnce(answer)
    expect(await send()).not.toBeNull()
    expect(lines.join()).toContain('workflow translation unavailable')
    expect(lines.join()).not.toContain('provider down')
  })
})
