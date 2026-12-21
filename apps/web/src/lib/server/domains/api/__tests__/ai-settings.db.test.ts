import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { DEFAULT_ASSISTANT_CONFIG } from '@/lib/shared/assistant/config'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { testDb, createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { settings } from '@/lib/server/db'
import { personalContext } from './personal-context'
import { agentSettings, copilotSettings, deploymentChange } from '../ai-settings-contract'
import {
  readAgent,
  readCopilot,
  configureAgent,
  configureCopilot,
  deployment,
  deploy,
} from '../ai-settings'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/cache', async (original) => ({
  ...(await original<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(),
}))
vi.mock('../../assistant/assistant.runtime', () => ({ isAssistantConfigured: () => true }))

const auth = personalContext(
  ['write:settings', 'write:feedback'],
  P.AI_CUSTOMER_MANAGE,
  P.AI_TEAMMATE_MANAGE
)
const headers = new Headers()
const fixture = await createDbTestFixture()
describe.skipIf(!fixture.available)('AI settings in the workspace API', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Example',
      slug: 'example',
      createdAt: new Date(),
      assistantConfig: structuredClone(DEFAULT_ASSISTANT_CONFIG),
      assistantConfigRevision: 3,
      managedFieldPaths: [
        'assistant.identity.name',
        'assistant.agents.copilot.knowledge.posts',
        'unrelated',
      ],
      widgetConfig: JSON.stringify({
        messenger: { assistant: { enabled: true, respond: true }, welcomeMessage: 'Welcome' },
      }),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('reports only the fields managed for the selected assistant', async () => {
    const agent = await readAgent(),
      copilot = await readCopilot()
    expect(agent).toMatchObject({
      revision: 3,
      managedFieldPaths: ['assistant.identity.name'],
      aiAvailable: true,
    })
    expect(copilot).toMatchObject({
      revision: 3,
      managedFieldPaths: ['assistant.agents.copilot.knowledge.posts'],
      aiAvailable: true,
    })
    expect(agent).not.toHaveProperty('capabilities')
    expect(copilot).not.toHaveProperty('identity')
    await expect(
      configureAgent(auth, { expectedRevision: 3, name: 'Different' }, headers)
    ).rejects.toMatchObject({ code: 'MANAGED_SETTING' })
    await expect(
      configureCopilot(auth, { expectedRevision: 3, knowledge: { posts: false } }, headers)
    ).rejects.toMatchObject({ code: 'MANAGED_SETTING' })
    expect((await readAgent()).revision).toBe(3)
  })
  it('retains omitted settings, including edits made from the other assistant, and rejects stale writes', async () => {
    const agent = await readAgent(),
      copilot = await readCopilot()
    const saved = await configureAgent(
      auth,
      agentSettings.parse({
        expectedRevision: 3,
        handoff: false,
        instructions: 'Reply concisely',
        knowledge: { documents: false },
      }),
      headers
    )
    expect(saved).toMatchObject({
      revision: 4,
      handoff: false,
      voice: { additionalInstructions: 'Reply concisely' },
    })
    expect(saved.knowledge).toEqual({ ...agent.knowledge, documents: false })
    expect((await readCopilot()).knowledge).toEqual(copilot.knowledge)
    await expect(
      configureCopilot(auth, { expectedRevision: 3, qa: false }, headers)
    ).rejects.toMatchObject({ code: 'ASSISTANT_CONFIG_REVISION_CONFLICT' })
    const update = await configureCopilot(
      auth,
      copilotSettings.parse({
        expectedRevision: 4,
        qa: false,
        knowledge: { internalNotes: false },
      }),
      headers
    )
    expect(update).toMatchObject({ revision: 5, capabilities: { qa: false } })
    expect(update.knowledge).toEqual({ ...copilot.knowledge, internalNotes: false })
    expect(await readAgent()).toMatchObject({ ...saved, revision: 5 })
    await expect(
      configureAgent(auth, { expectedRevision: 4, handoff: true }, headers)
    ).rejects.toMatchObject({ code: 'ASSISTANT_CONFIG_REVISION_CONFLICT' })
  })
  it('validates built-in tool names before saving either set of rules', async () => {
    for (const apply of [configureAgent, configureCopilot]) {
      await expect(
        apply(auth, { expectedRevision: 3, toolRules: { unlisted: 'allow' } }, headers)
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    }
    expect((await readAgent()).revision).toBe(3)
  })
  it('requires both reviewed widget flags and detects a concurrent deployment', async () => {
    const expected = await deployment()
    expect(expected).toEqual({ enabled: true, respond: true })
    const change = { enabled: true, respond: false }
    expect(deploymentChange.safeParse(change).success).toBe(false)
    expect(deploymentChange.safeParse({ ...change, expected: { enabled: true } }).success).toBe(
      false
    )
    await deploy(auth, { ...change, expected }, headers)
    expect(await deployment()).toEqual(change)
    await expect(
      deploy(auth, { enabled: false, respond: false, expected }, headers)
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await deployment()).toEqual(change)
  })
})
