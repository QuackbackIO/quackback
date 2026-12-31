/**
 * The status subject's authoring rules at the workflow server functions:
 * which steps a status workflow may hold, that it runs in the background,
 * and who may save or set one live. A status trigger needs a status page
 * permission; a step that posts, snoozes or updates an incident needs
 * status_page.publish; a chat step needs integration.manage. Conversation
 * workflows keep their own rules and never hold a status step.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { Workflow } from '@/lib/server/db'
import { PERMISSIONS } from '@/lib/shared/permissions'

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let _schema: { parse: (v: unknown) => unknown } | null = null
    let _handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data: unknown }) => {
      if (!_handler) throw new Error('handler not registered')
      return _handler({ data: _schema ? _schema.parse(args?.data) : args?.data })
    }
    fn.validator = (schema: { parse: (v: unknown) => unknown }) => {
      _schema = schema
      return fn
    }
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      _handler = h
      return fn
    }
    return fn
  },
}))

const hoisted = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getWorkflow: vi.fn(),
  createWorkflow: vi.fn(),
  updateWorkflow: vi.fn(),
  setWorkflowStatus: vi.fn(),
  validateDestination: vi.fn(),
  integrationType: 'slack' as string | null,
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: hoisted.requireAuth }))
vi.mock('@/lib/server/domains/workflows/workflow.service', () => ({
  listWorkflows: vi.fn(),
  getWorkflow: hoisted.getWorkflow,
  createWorkflow: hoisted.createWorkflow,
  updateWorkflow: hoisted.updateWorkflow,
  setWorkflowStatus: hoisted.setWorkflowStatus,
  softDeleteWorkflow: vi.fn(),
}))
vi.mock('@/lib/server/integrations/destination', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/integrations/destination')>()),
  validateIntegrationDestination: hoisted.validateDestination,
}))
vi.mock('@/lib/server/db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/server/db')>()
  const chain = {
    from: () => chain,
    where: async () => (hoisted.integrationType ? [{ type: hoisted.integrationType }] : []),
  }
  return { ...actual, db: { select: () => chain } }
})

import {
  createWorkflowFn,
  setWorkflowStatusFn,
  toRunnableWorkflows,
  updateWorkflowFn,
} from '../workflows'

const STATUS_READ = [PERMISSIONS.WORKFLOW_MANAGE, PERMISSIONS.STATUS_PAGE_MANAGE]
const PUBLISH = [PERMISSIONS.WORKFLOW_MANAGE, PERMISSIONS.STATUS_PAGE_PUBLISH]

function as(permissions: string[]) {
  hoisted.requireAuth.mockResolvedValue({ principal: { id: 'principal_1' }, permissions })
}

function graph(...actions: Record<string, unknown>[]) {
  const nodes = [
    { id: 't', type: 'trigger' },
    ...actions.map((action, i) => ({ id: `a${i}`, type: 'action', action })),
  ]
  return {
    nodes,
    edges: nodes.slice(1).map((n, i) => ({ from: nodes[i].id, to: n.id })),
  }
}

const NOTIFY = { type: 'notify_team', principalIds: ['principal_2'] }
const POST = { type: 'post_status_incident' }
const CHAT = { type: 'post_to_chat', integrationId: 'integration_1', channelId: 'C0ACME' }

function stored(extra: Partial<Workflow> = {}): Workflow {
  return {
    id: 'workflow_1',
    name: 'Outage alert',
    class: 'background',
    status: 'draft',
    sortOrder: 0,
    triggerType: 'status.monitor_down',
    triggerSettings: {},
    graph: graph(NOTIFY),
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...extra,
  } as Workflow
}

const create = (data: Record<string, unknown>) =>
  createWorkflowFn({ data: { name: 'Outage alert', class: 'background', ...data } } as never)

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.integrationType = 'slack'
  hoisted.createWorkflow.mockImplementation(async (input) => stored(input))
  hoisted.updateWorkflow.mockImplementation(async () => stored())
  hoisted.setWorkflowStatus.mockImplementation(async () => stored({ status: 'live' }))
})

describe('status workflows: steps and class', () => {
  it('saves a status workflow of action steps in the background', async () => {
    as(STATUS_READ)
    await expect(
      create({ triggerType: 'status.monitor_down', graph: graph(NOTIFY) })
    ).resolves.toBeDefined()
    expect(hoisted.createWorkflow).toHaveBeenCalled()
  })

  it('refuses a customer-facing status workflow', async () => {
    as(STATUS_READ)
    await expect(
      create({ class: 'customer_facing', triggerType: 'status.monitor_down', graph: graph(NOTIFY) })
    ).rejects.toThrow(/background/)
  })

  it('refuses a conversation step, a wait or a condition on a status workflow', async () => {
    as(PUBLISH)
    await expect(
      create({ triggerType: 'status.incident_posted', graph: graph({ type: 'close' }) })
    ).rejects.toThrow(/needs a conversation/)
    const waiting = graph(NOTIFY)
    waiting.nodes.push({ id: 'w', type: 'wait', seconds: 60 } as never)
    await expect(create({ triggerType: 'status.monitor_down', graph: waiting })).rejects.toThrow(
      /trigger and action steps only/
    )
    expect(hoisted.createWorkflow).not.toHaveBeenCalled()
  })

  it('offers Post and Snooze only on "Monitor went down"', async () => {
    as(PUBLISH)
    await expect(
      create({ triggerType: 'status.monitor_down', graph: graph(POST) })
    ).resolves.toBeDefined()
    await expect(create({ triggerType: 'status.monitor_up', graph: graph(POST) })).rejects.toThrow(
      /Monitor went down/
    )
  })

  it('refuses a status step on a conversation workflow, and leaves conversation rules as they were', async () => {
    as([PERMISSIONS.WORKFLOW_MANAGE])
    await expect(
      create({ triggerType: 'conversation.created', graph: graph(NOTIFY) })
    ).rejects.toThrow(/runs only on a status workflow/)
    await expect(
      create({ triggerType: 'conversation.created', graph: graph({ type: 'close' }) })
    ).resolves.toBeDefined()
  })
})

describe('status workflows: who may author them', () => {
  it('refuses a status trigger to someone with no status page permission', async () => {
    as([PERMISSIONS.WORKFLOW_MANAGE])
    await expect(
      create({ triggerType: 'status.monitor_down', graph: graph(NOTIFY) })
    ).rejects.toThrow(/status_page/)
    expect(hoisted.createWorkflow).not.toHaveBeenCalled()
  })

  it('refuses a step that posts an incident without status_page.publish', async () => {
    as(STATUS_READ)
    await expect(
      create({ triggerType: 'status.monitor_down', graph: graph(POST) })
    ).rejects.toThrow(/status_page.publish/)
    as(PUBLISH)
    await expect(
      create({ triggerType: 'status.monitor_down', graph: graph(POST) })
    ).resolves.toBeDefined()
  })

  it('refuses a chat step without integration.manage, and checks its channel with the app', async () => {
    as(STATUS_READ)
    await expect(
      create({ triggerType: 'status.monitor_down', graph: graph(CHAT) })
    ).rejects.toThrow(/integration.manage/)
    as([...STATUS_READ, PERMISSIONS.INTEGRATION_MANAGE])
    await expect(
      create({ triggerType: 'status.monitor_down', graph: graph(CHAT) })
    ).resolves.toBeDefined()
    expect(hoisted.validateDestination).toHaveBeenCalledWith('integration_1', {
      channelId: 'C0ACME',
    })

    hoisted.integrationType = 'linear'
    await expect(
      create({ triggerType: 'status.monitor_down', graph: graph(CHAT) })
    ).rejects.toThrow(/chat app/)
  })

  it('checks the stored workflow when a trigger-only patch makes it a status workflow', async () => {
    as([PERMISSIONS.WORKFLOW_MANAGE])
    hoisted.getWorkflow.mockResolvedValue(
      stored({ triggerType: 'conversation.created', graph: graph({ type: 'close' }) })
    )
    await expect(
      updateWorkflowFn({ data: { id: 'workflow_1', triggerType: 'status.monitor_down' } })
    ).rejects.toThrow(/needs a conversation/)
    expect(hoisted.updateWorkflow).not.toHaveBeenCalled()
  })

  it("a settings-only edit of a status workflow checks the editor's status permissions", async () => {
    hoisted.getWorkflow.mockResolvedValue(stored({ graph: graph(POST) }))
    as([PERMISSIONS.WORKFLOW_MANAGE])
    await expect(
      updateWorkflowFn({
        data: { id: 'workflow_1', triggerSettings: { status: { monitorIds: [] } } },
      })
    ).rejects.toThrow(/status_page/)
    expect(hoisted.updateWorkflow).not.toHaveBeenCalled()
    as(PUBLISH)
    await expect(
      updateWorkflowFn({
        data: { id: 'workflow_1', triggerSettings: { status: { monitorIds: [] } } },
      })
    ).resolves.toBeDefined()
  })

  it('a rename of a status workflow checks the editor too', async () => {
    hoisted.getWorkflow.mockResolvedValue(stored({ graph: graph(POST) }))
    as([PERMISSIONS.WORKFLOW_MANAGE])
    await expect(
      updateWorkflowFn({ data: { id: 'workflow_1', name: 'Post outages' } })
    ).rejects.toThrow(/status_page/)
  })

  it('setting a status workflow live checks its author again', async () => {
    hoisted.getWorkflow.mockResolvedValue(stored({ graph: graph(POST) }))
    as(STATUS_READ)
    await expect(
      setWorkflowStatusFn({ data: { id: 'workflow_1', status: 'live' } })
    ).rejects.toThrow(/status_page.publish/)
    as(PUBLISH)
    await expect(
      setWorkflowStatusFn({ data: { id: 'workflow_1', status: 'live' } })
    ).resolves.toBeDefined()
  })

  it('never offers a status workflow to run by hand on a conversation', () => {
    const runnable = toRunnableWorkflows([
      stored({ status: 'live' }),
      stored({ id: 'workflow_2' as never, status: 'live', triggerType: 'conversation.created' }),
    ])
    expect(runnable.map((w) => w.id)).toEqual(['workflow_2'])
  })
})
