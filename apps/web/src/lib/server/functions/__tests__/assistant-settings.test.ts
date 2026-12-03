import { DEFAULT_WORKSPACE_ASSISTANT } from '@/lib/shared/assistant/config'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantConfig } from '@/lib/shared/assistant/config'
import { PERMISSIONS } from '@/lib/shared/permissions'

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let schema: { parse: (value: unknown) => unknown } | null = null
    let handler: ((args: { data: never }) => Promise<unknown>) | null = null
    const fn = async (args?: { data: unknown }) => {
      if (!handler) throw new Error('handler not registered')
      return handler({ data: (schema ? schema.parse(args?.data) : args?.data) as never })
    }
    fn.validator = (nextSchema: { parse: (value: unknown) => unknown }) => {
      schema = nextSchema
      return fn
    }
    fn.handler = (nextHandler: (args: { data: never }) => Promise<unknown>) => {
      handler = nextHandler
      return fn
    }
    return fn
  },
}))

const hoisted = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  actorFromAuth: vi.fn(),
  getAssistantSettings: vi.fn(),
  updateAssistantIdentity: vi.fn(),
  updateAssistantVoice: vi.fn(),
  updateAssistantAgentKnowledge: vi.fn(),
  updateAssistantCopilotCapabilities: vi.fn(),
  updateAssistantToolRules: vi.fn(),
  updateAssistantHandoff: vi.fn(),
  updateWidgetAssistantDeployment: vi.fn(),
  isAssistantConfigured: vi.fn(),
  requestHeaders: new Headers({
    'user-agent': 'assistant-settings-test',
    'x-request-id': 'request_1',
  }),
}))

vi.mock('@/lib/server/functions/auth-helpers', async () =>
  (await import('./ai-auth-mock')).aiAuthHelpers(hoisted.requireAuth)
)

vi.mock('@/lib/server/domains/settings/settings.assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.assistant')>()),
  getAssistantSettings: hoisted.getAssistantSettings,
  updateAssistantIdentity: hoisted.updateAssistantIdentity,
  updateAssistantVoice: hoisted.updateAssistantVoice,
  updateAssistantAgentKnowledge: hoisted.updateAssistantAgentKnowledge,
  updateAssistantCopilotCapabilities: hoisted.updateAssistantCopilotCapabilities,
  updateAssistantToolRules: hoisted.updateAssistantToolRules,
  updateAssistantHandoff: hoisted.updateAssistantHandoff,
}))

vi.mock('@/lib/server/domains/assistant/assistant.runtime', () => ({
  isAssistantConfigured: hoisted.isAssistantConfigured,
}))

vi.mock('@/lib/server/domains/settings/settings.widget', () => ({
  updateWidgetAssistantDeployment: hoisted.updateWidgetAssistantDeployment,
}))

vi.mock('@/lib/server/audit/log', () => ({
  actorFromAuth: hoisted.actorFromAuth,
}))

vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => hoisted.requestHeaders,
}))

import { dashboardAuth } from './ai-auth-mock'
import {
  getAssistantSettingsFn,
  updateAssistantCopilotCapabilitiesFn,
  updateAssistantCopilotKnowledgeFn,
  updateAssistantHandoffFn,
  updateAssistantToolRulesFn,
  updateAssistantIdentityFn,
  updateAssistantVoiceFn,
  updateWidgetAssistantDeploymentFn,
} from '../assistant-settings'

const CONFIG: AssistantConfig = {
  version: 4,
  identity: { name: 'Quinn', avatarUrl: null },
  agents: {
    workspace: structuredClone(DEFAULT_WORKSPACE_ASSISTANT),
    agent: {
      voice: { tone: 'balanced', responseLength: 'balanced', additionalInstructions: '' },
      knowledge: {
        helpCenter: true,
        posts: false,
        changelog: false,
        documents: true,
        status: false,
      },
      toolRules: {},
      handoff: true,
    },
    copilot: {
      capabilities: { qa: true },
      knowledge: {
        helpCenter: true,
        posts: true,
        pastConversations: true,
        internalNotes: true,
        tickets: true,
        changelog: true,
        documents: true,
        status: true,
      },
      toolRules: {},
    },
  },
}

const SETTINGS_RESULT = {
  config: CONFIG,
  revision: 41,
  managedFieldPaths: ['assistant.agents.agent.voice.tone'],
}

const CONFIG_RESULT = {
  config: {
    ...CONFIG,
    agents: {
      ...CONFIG.agents,
      agent: {
        ...CONFIG.agents.agent,
        voice: { ...CONFIG.agents.agent.voice, tone: 'professional' as const },
      },
    },
  },
  revision: 42,
}

const AUTH_CONTEXT = {
  user: { id: 'user_admin', email: 'admin@example.com' },
  principal: { id: 'principal_admin', role: 'admin', type: 'user' },
  scope: 'dashboard',
  permissions: ['ai.customer.manage', 'ai.teammate.manage'],
}

const AUDIT_ACTOR = {
  userId: 'user_admin',
  email: 'admin@example.com',
  role: 'admin',
  type: 'user',
}

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.requireAuth.mockResolvedValue(AUTH_CONTEXT)
  hoisted.actorFromAuth.mockReturnValue(AUDIT_ACTOR)
  hoisted.getAssistantSettings.mockResolvedValue(SETTINGS_RESULT)
  hoisted.isAssistantConfigured.mockReturnValue(true)
  hoisted.updateAssistantIdentity.mockResolvedValue(CONFIG_RESULT)
  hoisted.updateAssistantVoice.mockResolvedValue(CONFIG_RESULT)
  hoisted.updateWidgetAssistantDeployment.mockResolvedValue({ enabled: true, respond: true })
})

describe('assistant settings permission gates', () => {
  it('settings open to either AI permission; customer config needs the customer one', async () => {
    await getAssistantSettingsFn()
    await updateAssistantIdentityFn({
      data: { expectedRevision: 41, identity: CONFIG.identity },
    })
    await updateAssistantVoiceFn({
      data: { expectedRevision: 41, voice: CONFIG.agents.agent.voice },
    })
    await updateWidgetAssistantDeploymentFn({ data: { enabled: true, respond: true } })

    const gated = hoisted.requireAuth.mock.calls.map((call) => call[0])
    expect(gated).toEqual([
      undefined,
      { permission: PERMISSIONS.AI_CUSTOMER_MANAGE },
      { permission: PERMISSIONS.AI_CUSTOMER_MANAGE },
      { permission: PERMISSIONS.AI_CUSTOMER_MANAGE },
    ])
  })

  it('Copilot config needs the teammate permission', async () => {
    hoisted.updateAssistantAgentKnowledge.mockResolvedValue(CONFIG_RESULT)
    hoisted.updateAssistantCopilotCapabilities.mockResolvedValue(CONFIG_RESULT)
    await updateAssistantCopilotKnowledgeFn({
      data: { expectedRevision: 41, knowledge: CONFIG.agents.copilot.knowledge },
    })
    await updateAssistantCopilotCapabilitiesFn({
      data: { expectedRevision: 41, capabilities: { qa: true } },
    })
    for (const call of hoisted.requireAuth.mock.calls) {
      expect(call[0]).toEqual({ permission: PERMISSIONS.AI_TEAMMATE_MANAGE })
    }
    expect(hoisted.requireAuth).toHaveBeenCalledTimes(2)
  })

  it('tool rules follow the agent they configure', async () => {
    hoisted.updateAssistantToolRules.mockResolvedValue(CONFIG_RESULT)
    const save = (agent: 'agent' | 'copilot') =>
      updateAssistantToolRulesFn({ data: { expectedRevision: 41, agent, toolRules: {} } })

    hoisted.requireAuth.mockResolvedValue(dashboardAuth([PERMISSIONS.AI_CUSTOMER_MANAGE]))
    await expect(save('agent')).resolves.toBeDefined()
    await expect(save('copilot')).rejects.toThrow('Access denied')

    hoisted.requireAuth.mockResolvedValue(dashboardAuth([PERMISSIONS.AI_TEAMMATE_MANAGE]))
    await expect(save('copilot')).resolves.toBeDefined()
    await expect(save('agent')).rejects.toThrow('Access denied')
  })

  it('handoff is a customer-facing Agent setting: it needs the customer permission', async () => {
    hoisted.updateAssistantHandoff.mockResolvedValue(CONFIG_RESULT)
    await updateAssistantHandoffFn({ data: { expectedRevision: 41, handoff: false } })

    expect(hoisted.requireAuth).toHaveBeenCalledWith({
      permission: PERMISSIONS.AI_CUSTOMER_MANAGE,
    })
    expect(hoisted.updateAssistantHandoff).toHaveBeenCalledWith(41, false, {
      ...AUDIT_ACTOR,
      headers: hoisted.requestHeaders,
    })
  })

  it('handoff rejects a non-boolean value before reaching the settings domain', async () => {
    await expect(
      updateAssistantHandoffFn({
        data: { expectedRevision: 41, handoff: 'off' as unknown as boolean },
      })
    ).rejects.toThrow()
    expect(hoisted.updateAssistantHandoff).not.toHaveBeenCalled()
  })

  it('the settings read refuses a caller with neither AI permission', async () => {
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([PERMISSIONS.TAG_MANAGE]))
    await expect(getAssistantSettingsFn()).rejects.toThrow('Access denied')
  })

  it('propagates auth rejection without reaching a settings domain mutation', async () => {
    hoisted.requireAuth.mockRejectedValue(new Error('Access denied'))

    await expect(
      updateAssistantVoiceFn({
        data: { expectedRevision: 41, voice: CONFIG.agents.agent.voice },
      })
    ).rejects.toThrow('Access denied')
    expect(hoisted.updateAssistantVoice).not.toHaveBeenCalled()
  })
})

describe('assistant settings availability', () => {
  it('reports whether an AI model is configured so Copilot can say it is unavailable', async () => {
    hoisted.isAssistantConfigured.mockReturnValue(false)
    await expect(getAssistantSettingsFn()).resolves.toMatchObject({ aiAvailable: false })
    hoisted.isAssistantConfigured.mockReturnValue(true)
    await expect(getAssistantSettingsFn()).resolves.toMatchObject({ aiAvailable: true })
  })
})

describe('assistant settings V2 boundary', () => {
  it('returns the complete config, revision, and managed paths from the strict read', async () => {
    await expect(getAssistantSettingsFn()).resolves.toEqual({
      ...SETTINGS_RESULT,
      aiAvailable: true,
    })
    expect(hoisted.getAssistantSettings).toHaveBeenCalledOnce()
  })

  it('rejects invalid identity, voice, revisions, and deployment input', async () => {
    await expect(
      updateAssistantIdentityFn({
        data: {
          expectedRevision: 41,
          identity: { name: ' ', avatarUrl: null },
        },
      })
    ).rejects.toThrow()
    await expect(
      updateAssistantVoiceFn({
        data: {
          expectedRevision: 41,
          voice: {
            tone: 'balanced',
            responseLength: 'balanced',
            additionalInstructions: 'x'.repeat(2_001),
          },
        },
      })
    ).rejects.toThrow()
    await expect(
      updateAssistantVoiceFn({
        data: {
          expectedRevision: 0,
          voice: {
            tone: 'balanced',
            responseLength: 'balanced',
            additionalInstructions: '',
          },
        },
      })
    ).rejects.toThrow()
    await expect(
      updateWidgetAssistantDeploymentFn({
        data: { enabled: true, respond: 'yes' } as never,
      })
    ).rejects.toThrow()

    expect(hoisted.updateAssistantIdentity).not.toHaveBeenCalled()
    expect(hoisted.updateAssistantVoice).not.toHaveBeenCalled()
    expect(hoisted.updateWidgetAssistantDeployment).not.toHaveBeenCalled()
  })

  it('propagates expectedRevision and returns complete config state for every section mutation', async () => {
    const identity = {
      name: 'Avery',
      avatarUrl: 'https://cdn.example.test/avery.png',
    }
    const voice = {
      tone: 'professional' as const,
      responseLength: 'detailed' as const,
      additionalInstructions: 'Explain the next step.',
    }
    const actor = { ...AUDIT_ACTOR, headers: hoisted.requestHeaders }

    await expect(
      updateAssistantIdentityFn({ data: { expectedRevision: 41, identity } })
    ).resolves.toEqual(CONFIG_RESULT)
    await expect(
      updateAssistantVoiceFn({ data: { expectedRevision: 41, voice } })
    ).resolves.toEqual(CONFIG_RESULT)

    expect(hoisted.updateAssistantIdentity).toHaveBeenCalledWith(41, identity, actor)
    expect(hoisted.updateAssistantVoice).toHaveBeenCalledWith(41, voice, actor)
  })

  it('normalizes identity input at the server boundary before delegation', async () => {
    await updateAssistantIdentityFn({
      data: {
        expectedRevision: 41,
        identity: {
          name: '  Avery  ',
          avatarUrl: '  https://cdn.example.test/avery.png  ',
        },
      },
    })

    expect(hoisted.updateAssistantIdentity).toHaveBeenCalledWith(
      41,
      {
        name: 'Avery',
        avatarUrl: 'https://cdn.example.test/avery.png',
      },
      expect.objectContaining(AUDIT_ACTOR)
    )
  })

  it('keeps widget deployment separate and forwards the authenticated audit actor', async () => {
    await expect(
      updateWidgetAssistantDeploymentFn({ data: { enabled: true, respond: true } })
    ).resolves.toEqual({ enabled: true, respond: true })

    expect(hoisted.updateWidgetAssistantDeployment).toHaveBeenCalledWith(
      { enabled: true, respond: true },
      { ...AUDIT_ACTOR, headers: hoisted.requestHeaders }
    )
  })
})
