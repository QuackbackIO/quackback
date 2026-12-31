import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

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
  createGuidanceRule: vi.fn(),
  listGuidanceRules: vi.fn(),
  updateGuidanceRule: vi.fn(),
  reorderGuidanceRules: vi.fn(),
  deleteGuidanceRule: vi.fn(),
  resolveToolSpecs: vi.fn(),
  recordAuditEvent: vi.fn(),
  actorFromAuth: vi.fn(() => ({ email: 'admin@example.com' })),
}))

vi.mock('@/lib/server/functions/auth-helpers', async () =>
  (await import('./ai-auth-mock')).aiAuthHelpers(hoisted.requireAuth)
)
vi.mock('@/lib/server/domains/assistant/guidance.service', () => ({
  createGuidanceRule: hoisted.createGuidanceRule,
  listGuidanceRules: hoisted.listGuidanceRules,
  updateGuidanceRule: hoisted.updateGuidanceRule,
  reorderGuidanceRules: hoisted.reorderGuidanceRules,
  deleteGuidanceRule: hoisted.deleteGuidanceRule,
  GUIDANCE_CHAR_BUDGET: 4_000,
}))
vi.mock('@/lib/server/domains/assistant/assistant.toolspec', () => ({
  resolveToolSpecs: hoisted.resolveToolSpecs,
}))
vi.mock('@/lib/server/audit/log', () => ({
  recordAuditEvent: hoisted.recordAuditEvent,
  actorFromAuth: hoisted.actorFromAuth,
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))

import {
  createGuidanceRuleFn,
  deleteGuidanceRuleFn,
  listAssistantToolsFn,
  listGuidanceRulesFn,
  reorderGuidanceRulesFn,
  updateGuidanceRuleFn,
} from '../assistant-guidance'
import { dashboardAuth } from './ai-auth-mock'

type Sides = { agent: boolean; copilot: boolean }
const AGENT: Sides = { agent: true, copilot: false }
const COPILOT: Sides = { agent: false, copilot: true }
const BOTH: Sides = { agent: true, copilot: true }
const CUSTOMER = PERMISSIONS.AI_CUSTOMER_MANAGE
const TEAMMATE = PERMISSIONS.AI_TEAMMATE_MANAGE

/**
 * The stored rules' current availability. The service fakes hand it to the
 * fn's authorizer exactly as the real service does under its row lock, and
 * write only when the authorizer lets them.
 */
let stored: Record<string, Sides>
const writes: string[] = []

beforeEach(() => {
  vi.clearAllMocks()
  writes.length = 0
  stored = {
    assistant_guidance_agent: AGENT,
    assistant_guidance_copilot: COPILOT,
    assistant_guidance_both: BOTH,
    assistant_guidance_1: AGENT,
    assistant_guidance_2: COPILOT,
  }
  hoisted.requireAuth.mockResolvedValue(dashboardAuth([CUSTOMER, TEAMMATE]))
  hoisted.listGuidanceRules.mockResolvedValue([])
  hoisted.resolveToolSpecs.mockResolvedValue([])
  hoisted.updateGuidanceRule.mockImplementation(
    async (id: string, _patch: unknown, authorize?: (current: Sides) => void) => {
      authorize?.(stored[id])
      writes.push(`update ${id}`)
      return { id }
    }
  )
  hoisted.deleteGuidanceRule.mockImplementation(
    async (id: string, authorize?: (current: Sides) => void) => {
      authorize?.(stored[id])
      writes.push(`delete ${id}`)
    }
  )
  hoisted.reorderGuidanceRules.mockImplementation(
    async (ids: string[], authorize?: (current: Sides) => void) => {
      for (const id of ids) authorize?.(stored[id])
      writes.push(`reorder ${ids.join(',')}`)
    }
  )
})

describe('permission gates', () => {
  it('lists and the tool catalogue open to either AI permission', async () => {
    for (const held of [PERMISSIONS.AI_CUSTOMER_MANAGE, PERMISSIONS.AI_TEAMMATE_MANAGE]) {
      hoisted.requireAuth.mockResolvedValue(dashboardAuth([held]))
      await expect(listGuidanceRulesFn()).resolves.toBeDefined()
      await expect(listAssistantToolsFn()).resolves.toBeDefined()
    }
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([PERMISSIONS.TAG_MANAGE]))
    await expect(listGuidanceRulesFn()).rejects.toThrow('Access denied')
    await expect(listAssistantToolsFn()).rejects.toThrow('Access denied')
  })

  it('creating a rule takes the permission of every assistant it is put on', async () => {
    hoisted.createGuidanceRule.mockResolvedValue({ id: 'assistant_guidance_1' })
    const create = (availability: Sides) =>
      createGuidanceRuleFn({
        data: { name: 'Refunds', instruction: 'Explain refunds.', availability },
      })
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([CUSTOMER]))
    await expect(create(AGENT)).resolves.toBeDefined()
    await expect(create(COPILOT)).rejects.toThrow('Access denied')
    await expect(create(BOTH)).rejects.toThrow('Access denied')

    hoisted.requireAuth.mockResolvedValue(dashboardAuth([TEAMMATE]))
    await expect(create(COPILOT)).resolves.toBeDefined()
    await expect(create(AGENT)).rejects.toThrow('Access denied')
    await expect(create(BOTH)).rejects.toThrow('Access denied')

    hoisted.requireAuth.mockResolvedValue(dashboardAuth([CUSTOMER, TEAMMATE]))
    await expect(create(BOTH)).resolves.toBeDefined()
    expect(hoisted.createGuidanceRule).toHaveBeenCalledTimes(3)
  })

  it('a new rule with no availability goes to every assistant the creator manages', async () => {
    hoisted.createGuidanceRule.mockResolvedValue({ id: 'assistant_guidance_1' })
    const cases: Array<[PermissionKey[], Sides]> = [
      [[CUSTOMER, TEAMMATE], BOTH],
      [[CUSTOMER], AGENT],
      [[TEAMMATE], COPILOT],
    ]
    for (const [held, expected] of cases) {
      hoisted.requireAuth.mockResolvedValue(dashboardAuth(held))
      await createGuidanceRuleFn({ data: { name: 'Default', instruction: 'Do it.' } })
      expect(hoisted.createGuidanceRule).toHaveBeenLastCalledWith(
        expect.objectContaining({ availability: expected })
      )
    }
  })

  it('a one-permission manager cannot edit, toggle or delete a rule the other assistant uses', async () => {
    for (const [held, other] of [
      [TEAMMATE, 'assistant_guidance_agent'],
      [CUSTOMER, 'assistant_guidance_copilot'],
    ] as const) {
      hoisted.requireAuth.mockResolvedValue(dashboardAuth([held]))
      for (const id of [other, 'assistant_guidance_both']) {
        await expect(updateGuidanceRuleFn({ data: { id, enabled: false } })).rejects.toThrow(
          'Access denied'
        )
        await expect(updateGuidanceRuleFn({ data: { id, name: 'Renamed' } })).rejects.toThrow(
          'Access denied'
        )
        await expect(deleteGuidanceRuleFn({ data: { id } })).rejects.toThrow('Access denied')
      }
    }
    expect(writes).toEqual([])
  })

  it('taking a rule off a side, or putting it on one, needs that side', async () => {
    // A Copilot-only manager cannot put their rule in front of customers...
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([TEAMMATE]))
    await expect(
      updateGuidanceRuleFn({ data: { id: 'assistant_guidance_copilot', availability: BOTH } })
    ).rejects.toThrow('Access denied')
    // ...nor take a shared rule off the Agent and keep it for themselves.
    await expect(
      updateGuidanceRuleFn({ data: { id: 'assistant_guidance_both', availability: COPILOT } })
    ).rejects.toThrow('Access denied')
    expect(writes).toEqual([])

    // Their own side is theirs.
    await expect(
      updateGuidanceRuleFn({ data: { id: 'assistant_guidance_copilot', enabled: false } })
    ).resolves.toBeDefined()
    await expect(
      deleteGuidanceRuleFn({ data: { id: 'assistant_guidance_copilot' } })
    ).resolves.toBeDefined()

    // A holder of both moves a rule anywhere.
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([CUSTOMER, TEAMMATE]))
    await expect(
      updateGuidanceRuleFn({ data: { id: 'assistant_guidance_both', availability: COPILOT } })
    ).resolves.toBeDefined()
    expect(writes).toEqual([
      'update assistant_guidance_copilot',
      'delete assistant_guidance_copilot',
      'update assistant_guidance_both',
    ])
  })

  it('reordering takes the permission of every assistant any listed rule is on', async () => {
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([TEAMMATE]))
    await expect(
      reorderGuidanceRulesFn({
        data: { ids: ['assistant_guidance_copilot', 'assistant_guidance_agent'] },
      })
    ).rejects.toThrow('Access denied')
    await expect(
      reorderGuidanceRulesFn({ data: { ids: ['assistant_guidance_copilot'] } })
    ).resolves.toBeDefined()
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([CUSTOMER, TEAMMATE]))
    await expect(
      reorderGuidanceRulesFn({
        data: { ids: ['assistant_guidance_copilot', 'assistant_guidance_agent'] },
      })
    ).resolves.toBeDefined()
    expect(writes).toEqual([
      'reorder assistant_guidance_copilot',
      'reorder assistant_guidance_copilot,assistant_guidance_agent',
    ])
  })

  it('no AI permission at all is refused before the service is called', async () => {
    hoisted.requireAuth.mockResolvedValue(dashboardAuth([PERMISSIONS.TAG_MANAGE]))
    await expect(
      updateGuidanceRuleFn({ data: { id: 'assistant_guidance_1', enabled: false } })
    ).rejects.toThrow('Access denied')
    await expect(deleteGuidanceRuleFn({ data: { id: 'assistant_guidance_1' } })).rejects.toThrow(
      'Access denied'
    )
    expect(hoisted.updateGuidanceRule).not.toHaveBeenCalled()
    expect(hoisted.deleteGuidanceRule).not.toHaveBeenCalled()
  })

  it('propagates auth rejection before the domain call', async () => {
    hoisted.requireAuth.mockRejectedValue(new Error('Access denied'))
    await expect(listGuidanceRulesFn()).rejects.toThrow('Access denied')
    expect(hoisted.listGuidanceRules).not.toHaveBeenCalled()
  })
})

describe('V2 guidance boundary', () => {
  it('returns all rules with the 4,000-character budget', async () => {
    hoisted.listGuidanceRules.mockResolvedValue([{ id: 'assistant_guidance_1', enabled: false }])
    await expect(listGuidanceRulesFn()).resolves.toEqual({
      rules: [{ id: 'assistant_guidance_1', enabled: false }],
      charBudget: 4_000,
    })
    expect(hoisted.listGuidanceRules).toHaveBeenCalledWith({ enabledOnly: false })
  })

  it('normalizes and passes a complete V3 create input with the caller as creator', async () => {
    hoisted.createGuidanceRule.mockResolvedValue({ id: 'assistant_guidance_1' })
    await createGuidanceRuleFn({
      data: {
        name: ' Refunds\u0000 ',
        appliesWhen: ' When a customer asks for a refund ',
        instruction: ' Explain the policy. ',
        availability: AGENT,
      },
    })

    expect(hoisted.createGuidanceRule).toHaveBeenCalledWith({
      name: 'Refunds',
      appliesWhen: 'When a customer asks for a refund',
      instruction: 'Explain the policy.',
      availability: AGENT,
      enabled: true,
      priority: 0,
      createdById: 'principal_admin',
    })
  })

  it('normalizes an empty condition to null', async () => {
    hoisted.createGuidanceRule.mockResolvedValue({ id: 'assistant_guidance_1' })
    await createGuidanceRuleFn({
      data: { name: 'Always', appliesWhen: ' \u0000 ', instruction: 'Always do this.' },
    })
    expect(hoisted.createGuidanceRule).toHaveBeenCalledWith(
      expect.objectContaining({ appliesWhen: null })
    )
  })

  it.each([
    { name: 'x'.repeat(81), instruction: 'Fine.' },
    { name: 'Fine', appliesWhen: 'x'.repeat(501), instruction: 'Fine.' },
    { name: 'Fine', instruction: 'x'.repeat(1_001) },
    { name: 'Fine', instruction: 'Fine.', availability: { agent: false, copilot: false } },
  ])('rejects invalid create input %#', async (data) => {
    await expect(createGuidanceRuleFn({ data: data as never })).rejects.toThrow()
    expect(hoisted.createGuidanceRule).not.toHaveBeenCalled()
  })

  it('passes a V3 partial update without injecting defaults', async () => {
    hoisted.updateGuidanceRule.mockResolvedValue({ id: 'assistant_guidance_1', enabled: false })
    await updateGuidanceRuleFn({ data: { id: 'assistant_guidance_1', enabled: false } })
    expect(hoisted.updateGuidanceRule).toHaveBeenCalledWith(
      'assistant_guidance_1',
      {
        name: undefined,
        appliesWhen: undefined,
        instruction: undefined,
        availability: undefined,
        enabled: false,
        priority: undefined,
      },
      expect.any(Function)
    )
  })

  it('validates reorder and delete inputs', async () => {
    await expect(reorderGuidanceRulesFn({ data: { ids: [] } })).rejects.toThrow()
    expect(hoisted.reorderGuidanceRules).not.toHaveBeenCalled()

    await reorderGuidanceRulesFn({
      data: { ids: ['assistant_guidance_2', 'assistant_guidance_1'] },
    })
    expect(hoisted.reorderGuidanceRules).toHaveBeenCalledWith(
      ['assistant_guidance_2', 'assistant_guidance_1'],
      expect.any(Function)
    )

    await deleteGuidanceRuleFn({ data: { id: 'assistant_guidance_1' } })
    expect(hoisted.deleteGuidanceRule).toHaveBeenCalledWith(
      'assistant_guidance_1',
      expect.any(Function)
    )
  })
})

describe('privacy-safe audit logging', () => {
  const persistedRule = {
    id: 'assistant_guidance_1',
    name: 'Refund policy',
    appliesWhen: 'When a customer requests a refund',
    instruction: 'Private instruction body',
    agent: 'agent',
    availability: AGENT,
    enabled: true,
    priority: 2,
  }

  it('records V3 create metadata without the instruction body', async () => {
    hoisted.createGuidanceRule.mockResolvedValue(persistedRule)
    await createGuidanceRuleFn({
      data: {
        name: persistedRule.name,
        appliesWhen: persistedRule.appliesWhen,
        instruction: persistedRule.instruction,
        availability: AGENT,
        priority: 2,
      },
    })

    const audit = hoisted.recordAuditEvent.mock.calls[0][0]
    expect(audit).toMatchObject({
      event: 'assistant.guidance.created',
      target: { type: 'assistant_guidance', id: persistedRule.id },
      after: {
        name: persistedRule.name,
        alwaysOn: false,
        enabled: true,
        availability: AGENT,
        priority: 2,
      },
    })
    expect(JSON.stringify(audit)).not.toContain(persistedRule.instruction)
    expect(JSON.stringify(audit)).not.toContain(persistedRule.appliesWhen)
  })

  it('records V2 update metadata without the instruction body', async () => {
    hoisted.updateGuidanceRule.mockResolvedValue({ ...persistedRule, enabled: false })
    await updateGuidanceRuleFn({
      data: { id: persistedRule.id, instruction: persistedRule.instruction, enabled: false },
    })

    const audit = hoisted.recordAuditEvent.mock.calls[0][0]
    expect(audit.after).toMatchObject({ name: persistedRule.name, enabled: false, alwaysOn: false })
    expect(JSON.stringify(audit)).not.toContain(persistedRule.instruction)
  })

  it('records reorder count and delete target only', async () => {
    await reorderGuidanceRulesFn({ data: { ids: ['assistant_guidance_2'] } })
    expect(hoisted.recordAuditEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ event: 'assistant.guidance.reordered', metadata: { count: 1 } })
    )

    await deleteGuidanceRuleFn({ data: { id: 'assistant_guidance_1' } })
    expect(hoisted.recordAuditEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event: 'assistant.guidance.deleted',
        target: { type: 'assistant_guidance', id: 'assistant_guidance_1' },
      })
    )
  })
})

describe('listAssistantToolsFn', () => {
  it('projects read/write tools and excludes control primitives', async () => {
    hoisted.resolveToolSpecs.mockResolvedValue([
      {
        name: 'end_conversation',
        label: 'End conversation',
        description: 'Close the conversation.',
        risk: 'write',
      },
      {
        name: 'handoff_to_human',
        label: 'Hand off',
        description: 'Hand off.',
        risk: 'control',
      },
    ])
    await expect(listAssistantToolsFn()).resolves.toEqual([
      {
        name: 'end_conversation',
        label: 'End conversation',
        description: 'Close the conversation.',
        risk: 'write',
      },
    ])
  })
})
