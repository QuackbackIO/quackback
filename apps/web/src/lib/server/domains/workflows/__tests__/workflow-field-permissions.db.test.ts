import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { seedConversation, seedPerson, seedTicket } from '@/lib/server/__tests__/scope-seed'
import {
  eq,
  ticketConversations,
  tickets,
  ticketTypes,
  workflowRuns,
  workflows,
  type WorkflowStatus,
  settings,
} from '@/lib/server/db'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { personalContext } from '../../api/__tests__/personal-context'
import { run as runFromApi } from '../../api/workflows'
import * as service from '../workflow.service'
import { writeWorkflowVersion, listWorkflowVersions } from '../workflow-versions'
import {
  setWorkflowStatusAction,
  updateWorkflowAction,
  restoreWorkflowVersionAction,
} from '../workflow-management'
import type { WorkflowAction } from '../action.executor'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishTicketEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))

const fixture = await createDbTestFixture()
beforeEach(async () => {
  await fixture.begin()
  await testDb.insert(settings).values({
    id: createId('workspace'),
    name: 'Acme',
    slug: 'acme',
    createdAt: new Date(),
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fixture.rollback()
})
afterAll(fixture.close)

const typeId = createId('ticket_type')
const day = `ticket_type.${typeId}.day`
const due = 'workspace.due'
const close = { type: 'close' } as const
const set = (field: string, source?: string): WorkflowAction => ({
  type: 'set_field',
  field,
  value: source ? { kind: 'copy', field: source } : { kind: 'clear' },
})

function graph(action: WorkflowAction) {
  return {
    nodes: [
      { id: 'start', type: 'trigger' },
      { id: 'step', type: 'action', action },
    ],
    edges: [{ from: 'start', to: 'step' }],
  }
}

async function save(action: WorkflowAction, status: WorkflowStatus = 'live') {
  const [workflow] = await testDb
    .insert(workflows)
    .values({
      name: 'Follow up',
      class: 'background',
      status,
      triggerType: 'conversation.created',
      graph: graph(action),
    })
    .returning()
  return workflow
}

async function manual(action: WorkflowAction) {
  const owner = await seedPerson('Owner', 'member')
  const { conversation, visitor } = await seedConversation({ assignee: owner.id })
  const { id } = await save(action)
  const auth = personalContext(
    ['write:chat'],
    P.CONVERSATION_VIEW,
    P.CONVERSATION_VIEW_ALL,
    P.CONVERSATION_REPLY,
    P.TICKET_VIEW,
    P.TICKET_VIEW_ALL,
    P.TICKET_SET_STATUS,
    P.CONVERSATION_SET_ATTRIBUTES
  )
  auth.scopePrincipalId = owner.id
  const conversationId = conversation.id
  return {
    auth,
    conversationId,
    visitor,
    owner,
    run: () => runFromApi(auth, id, { conversationId }),
    runs: () => testDb.select().from(workflowRuns).where(eq(workflowRuns.workflowId, id)),
  }
}

it.each([
  [set(due), P.CONVERSATION_SET_ATTRIBUTES],
  [set(day), P.TICKET_SET_STATUS],
  [set(day, due), P.CONVERSATION_VIEW_ALL],
  [set(due, day), P.TICKET_VIEW_ALL],
] as const)(
  'checks manual API field permission %# before starting a run',
  async (action, missing) => {
    const { auth, run, runs } = await manual(action)
    auth.permissions = new Set([...auth.permissions].filter((key) => key !== missing))
    await expect(run()).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining(missing),
    })
    expect(await runs()).toEqual([])
  }
)

it('limits manual field writes to permissions within the API key scopes', async () => {
  const { auth, run, runs } = await manual(set(due))
  auth.apiKey.scopes = ['read:chat']
  await expect(run()).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await runs()).toEqual([])
})

it('checks the personal key owner can see the paired ticket before a manual write', async () => {
  const { auth, run, runs, conversationId, visitor, owner } = await manual(set(day))
  auth.permissions = new Set([...auth.permissions].filter((key) => key !== P.TICKET_VIEW_ALL))
  const { id } = await seedTicket({ requester: visitor })
  await testDb.insert(ticketTypes).values({
    id: typeId,
    name: 'Request',
    slug: typeId,
    category: 'customer',
    fields: [
      {
        key: 'day',
        label: 'Day',
        type: 'date',
        required: false,
        visibleToCustomer: false,
        order: 0,
      },
    ],
  })
  const ticket = eq(tickets.id, id)
  await testDb
    .update(tickets)
    .set({ ticketTypeId: typeId, customAttributes: { day: '2025-01-01' } })
    .where(ticket)
  await testDb
    .insert(ticketConversations)
    .values({ conversationId, ticketId: id, ticketType: 'customer' })
  await expect(run()).rejects.toMatchObject({ code: 'TICKET_NOT_FOUND' })
  expect(await runs()).toEqual([])
  await testDb.update(tickets).set({ assigneePrincipalId: owner.id }).where(ticket)
  await expect(run()).resolves.toMatchObject({ state: 'done' })
  const [updated] = await testDb.select().from(tickets).where(ticket)
  expect(updated.customAttributes).not.toHaveProperty('day')
})

it('requires a person for manual Set field but keeps other workspace key runs available', async () => {
  const { auth, run, runs, conversationId } = await manual(set(due))
  auth.scopePrincipalId = undefined
  auth.apiKey.kind = 'workspace'
  await expect(run()).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await runs()).toEqual([])
  const other = await save(close)
  await expect(runFromApi(auth, other.id, { conversationId })).resolves.toMatchObject({
    state: 'done',
  })
})

it.each(['draft', 'paused', 'live'] as const)(
  'rechecks the locked graph on a %s workflow without a revision',
  async (status) => {
    const workflow = await save(close, status)
    const { id } = workflow
    const restricted = graph(set(day))
    const read = service.getWorkflow
    vi.spyOn(service, 'getWorkflow').mockImplementationOnce(async (key) => {
      const before = await read(key)
      await testDb.update(workflows).set({ graph: restricted }).where(eq(workflows.id, key))
      return before
    })
    const editor = {
      principal: { id: (await seedPerson('Editor', 'member')).id },
      permissions: [P.WORKFLOW_MANAGE],
    }
    await expect(
      status === 'live'
        ? updateWorkflowAction(editor, { id, name: 'Changed' })
        : setWorkflowStatusAction(editor, { id, status: 'live' })
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await read(id)).toMatchObject({ status, graph: restricted, name: workflow.name })
    expect(await listWorkflowVersions(id)).toHaveLength(0)
  }
)

it('checks the restored graph before committing a live version', async () => {
  const workflow = await save(set(day))
  const { id } = workflow
  await writeWorkflowVersion(workflow, null)
  const [version] = await listWorkflowVersions(id)
  const original = graph(close)
  await testDb.update(workflows).set({ graph: original }).where(eq(workflows.id, id))
  const permissions = [P.WORKFLOW_MANAGE, P.TICKET_SET_STATUS]
  const update = service.updateWorkflow
  vi.spyOn(service, 'updateWorkflow').mockImplementationOnce((...args) => {
    permissions.pop()
    return update(...args)
  })
  await expect(
    restoreWorkflowVersionAction(
      { principal: { id: (await seedPerson('Editor', 'member')).id }, permissions },
      { workflowId: id, versionId: version.id }
    )
  ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await service.getWorkflow(id))?.graph).toEqual(original)
  expect(await listWorkflowVersions(id)).toHaveLength(1)
})
