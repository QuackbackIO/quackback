import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type TicketTypeId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { seedPerson, seedTicket } from '@/lib/server/__tests__/scope-seed'
import {
  conversationAttributeDefinitions,
  eq,
  settings,
  tickets,
  ticketTypes,
  workflows,
  type Workflow,
} from '@/lib/server/db'
import { ALL_PERMISSIONS, PERMISSIONS } from '@/lib/shared/permissions'
import type { ConversationViewRule } from '@/lib/shared/conversation/views'
import type { Actor } from '@/lib/server/policy/types'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
vi.mock('@/lib/server/domains/settings/settings.office-hours', () => ({
  getOfficeHoursSchedule: async () => ({ enabled: false, timezone: 'UTC', intervals: [] }),
}))
vi.mock('@/lib/server/domains/settings/settings.tickets', () => ({
  getStageLabels: async () => ({ received: 'Received' }),
}))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({ publishTicketEvent: vi.fn() }))

import {
  archiveConversationAttribute,
  restoreConversationAttribute,
} from '../../conversation-attributes/conversation-attribute.service'
import {
  createView,
  listViewsForPrincipal,
} from '../../conversation-views/conversation-views.service'
import { listTickets } from '../../tickets/ticket.service'
import { setTicketFieldValue } from '../../tickets/ticket-field.service'
import { getTicketType, ticketTypeToDTO, updateTicketType } from '../../tickets/ticket-type.service'
import {
  resolveIntakeCreate,
  ticketTypeToIntakeDTO,
} from '../../tickets/ticket-type-intake.service'
import { fieldUsage, workflowFields } from '../workflow-field-usage'
import { listWorkflowsAction } from '../workflow-management'
import { setWorkflowStatus, updateWorkflow } from '../workflow.service'

const fixture = await createDbTestFixture()
let owner: PrincipalId
let typeId: TicketTypeId
let actor: Actor

const day = {
  key: 'day',
  label: 'Due day',
  type: 'date' as const,
  required: true,
  visibleToCustomer: true,
  order: 0,
}
const size = { ...day, key: 'size', label: 'Size', type: 'text' as const, required: false }

beforeEach(async () => {
  await fixture.begin()
  await testDb.insert(settings).values({
    id: createId('workspace'),
    name: 'Acme',
    slug: 'acme',
    createdAt: new Date(),
  })
  owner = (await seedPerson('Owner', 'member')).id
  actor = {
    principalId: owner,
    role: 'admin',
    principalType: 'user',
    segmentIds: new Set(),
    permissions: new Set(ALL_PERMISSIONS),
  } as Actor
  typeId = createId('ticket_type')
  await testDb.insert(ticketTypes).values({
    id: typeId,
    name: 'Request',
    slug: 'archive_request',
    category: 'customer',
    fields: [day, size],
    intakeVisible: true,
  })
  await testDb
    .insert(conversationAttributeDefinitions)
    .values({ key: 'due', label: 'Due date', fieldType: 'date' })
})
afterEach(fixture.rollback)
afterAll(fixture.close)

const viewer = (principalId = owner, permissions = ALL_PERMISSIONS) => ({
  principalId,
  permissions,
})

async function attributeId() {
  const [row] = await testDb
    .select()
    .from(conversationAttributeDefinitions)
    .where(eq(conversationAttributeDefinitions.key, 'due'))
  return row!.id
}

async function workflow(name: string, action: object, values: Partial<Workflow> = {}) {
  const [row] = await testDb
    .insert(workflows)
    .values({
      name,
      class: 'background',
      triggerType: 'conversation.created',
      status: 'live',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          { id: 'a', type: 'action', action },
        ],
        edges: [{ from: 't', to: 'a' }],
      },
      ...values,
    } as typeof workflows.$inferInsert)
    .returning()
  return row!
}
async function status(id: Workflow['id']) {
  const [row] = await testDb.select().from(workflows).where(eq(workflows.id, id))
  return row!.status
}

/** Both kinds, driven through the calls each screen and the API already make. */
const KINDS = ['attribute', 'ticket field'] as const
type Kind = (typeof KINDS)[number]
const field = (kind: Kind) => (kind === 'attribute' ? 'workspace.due' : `ticket_type.${typeId}.day`)
const setField = (kind: Kind) => ({
  type: 'set_field',
  field: field(kind),
  value: { kind: 'clear' },
})
async function archive(kind: Kind) {
  return kind === 'attribute'
    ? archiveConversationAttribute(await attributeId())
    : updateTicketType(typeId, { fields: [size] })
}
async function restore(kind: Kind) {
  return kind === 'attribute'
    ? restoreConversationAttribute(await attributeId())
    : updateTicketType(typeId, { fields: [{ ...day, restore: true }, size] })
}
const rule = (kind: Kind): ConversationViewRule =>
  kind === 'attribute'
    ? { field: 'attribute', key: 'due', operator: 'is_set' }
    : {
        field: 'ticket_field',
        ticketTypeId: typeId,
        key: 'day',
        operator: 'is_set',
      }

async function seedDue(kind: Kind) {
  const ticket = await seedTicket({ requester: owner })
  await testDb
    .update(tickets)
    .set({
      ticketTypeId: typeId,
      customAttributes: { [kind === 'attribute' ? 'due' : 'day']: '2030-01-02' },
    })
    .where(eq(tickets.id, ticket.id))
  return ticket.id
}
async function matches(kind: Kind) {
  const { field: _, ...filter } = rule(kind) as Record<string, unknown>
  const page = await listTickets(
    (kind === 'attribute'
      ? { attributeFilters: [filter] }
      : { ticketFieldFilters: [filter] }) as Parameters<typeof listTickets>[0],
    actor
  )
  return page.tickets.map((ticket) => ticket.id)
}

describe.each(KINDS)('archiving a %s in use', (kind) => {
  it('pauses the live workflows, empties the view and brings back values on restore', async () => {
    const live = await workflow('Chase', setField(kind))
    const draft = await workflow('Later', setField(kind), { status: 'draft' })
    const other = await workflow('Other', { type: 'add_note', body: 'Hi' })
    const ticketId = await seedDue(kind)
    await createView(
      { name: 'Due', filters: { rules: [rule(kind)] }, sort: null, isShared: true },
      owner
    )
    expect(await matches(kind)).toEqual([ticketId])

    expect(await archive(kind)).toMatchObject({ pausedWorkflowIds: [live.id] })
    expect([await status(live.id), await status(draft.id), await status(other.id)]).toEqual([
      'paused',
      'draft',
      'live',
    ])
    expect(await matches(kind)).toEqual([])
    const label = kind === 'attribute' ? 'Due date' : 'Due day'
    expect((await listViewsForPrincipal(owner, ALL_PERMISSIONS))[0]).toMatchObject({
      filters: { rules: [rule(kind)] },
      archivedFields: [{ id: field(kind), label }],
    })
    const listed = await listWorkflowsAction(ALL_PERMISSIONS)
    expect(listed.find((row) => row.id === live.id)?.archivedFields).toEqual([
      { id: field(kind), label },
    ])
    expect(listed.find((row) => row.id === other.id)).not.toHaveProperty('archivedFields')

    expect(await restore(kind)).toMatchObject({ pausedWorkflowIds: [live.id] })
    expect(await status(live.id)).toBe('paused')
    expect(await matches(kind)).toEqual([ticketId])
    expect((await listViewsForPrincipal(owner))[0]).not.toHaveProperty('archivedFields')
    await setWorkflowStatus(live.id, 'live')
    expect(await status(live.id)).toBe('live')
  })

  it('refuses to publish, or edit into a live workflow, while archived', async () => {
    const draft = await workflow('Later', setField(kind), { status: 'draft' })
    const live = await workflow('Other', { type: 'add_note', body: 'Hi' })
    await archive(kind)
    await expect(setWorkflowStatus(draft.id, 'live')).rejects.toMatchObject({
      code: 'WORKFLOW_FIELD_ARCHIVED',
    })
    await expect(updateWorkflow(live.id, { graph: draft.graph as never })).rejects.toMatchObject({
      code: 'WORKFLOW_FIELD_ARCHIVED',
    })
    expect([await status(draft.id), await status(live.id)]).toEqual(['draft', 'live'])
    // A draft can still be edited while the field is archived.
    await updateWorkflow(draft.id, { graph: draft.graph as never })
  })

  it('names what the person may see and counts the rest', async () => {
    const someone = (await seedPerson('Someone', 'member')).id
    await workflow('Chase', setField(kind))
    await workflow('Later', setField(kind), { status: 'draft' })
    const add = (name: string, principal: PrincipalId, isShared: boolean) =>
      createView({ name, filters: { rules: [rule(kind)] }, sort: null, isShared }, principal)
    await add('Mine', owner, false)
    await add('Team', someone, true)
    await add('Secret', someone, false)
    expect(await fieldUsage([field(kind)], viewer())).toEqual({
      views: ['Mine', 'Team'],
      workflows: [
        { name: 'Chase', live: true },
        { name: 'Later', live: false },
      ],
      hiddenViews: 1,
      hiddenWorkflows: 0,
      live: 1,
    })
    expect(
      await fieldUsage([field(kind)], viewer(owner, [PERMISSIONS.TICKET_MANAGE_TYPES]))
    ).toEqual({
      views: [],
      workflows: [],
      hiddenViews: 3,
      hiddenWorkflows: 2,
      live: 1,
    })
  })

  it('counts a view that only sorts by the field', async () => {
    const source = kind === 'attribute' ? 'attribute:due' : `${typeId}:day`
    await createView(
      {
        name: 'Sorted',
        filters: { rules: [], fieldSort: `asc:${source}` } as never,
        sort: null,
        isShared: true,
      },
      owner
    )
    expect(await fieldUsage([field(kind)], viewer())).toMatchObject({ views: ['Sorted'] })
  })
})

describe('ticket type fields', () => {
  it('keeps the definition when an older client leaves the field out', async () => {
    const aliased = await updateTicketType(typeId, { fields: [day] })
    expect(aliased.fields.find((f) => f.key === 'size')?.archivedAt).toBeTruthy()
    // Saving again without it changes nothing.
    const again = await updateTicketType(typeId, { fields: [{ ...day, label: 'Day' }] })
    expect(again.fields.map((f) => [f.key, !!f.archivedAt])).toEqual([
      ['day', false],
      ['size', true],
    ])
    const dto = ticketTypeToDTO(again)
    expect(dto.fields.map((f) => f.key)).toEqual(['day'])
    expect(dto.archivedFields?.map((f) => f.key)).toEqual(['size'])
  })

  it('does not restore or reuse an archived key by accident', async () => {
    await archive('ticket field')
    for (const label of ['Due day', 'Something else'])
      await expect(
        updateTicketType(typeId, { fields: [{ ...day, label }, size] })
      ).rejects.toMatchObject({ code: 'DUPLICATE_KEY' })
  })

  it('never asks for an archived required field and refuses new values', async () => {
    const ticketId = await seedDue('ticket field')
    await archive('ticket field')
    const type = (await getTicketType(typeId))!
    expect(ticketTypeToIntakeDTO(type).fields.map((f) => f.key)).toEqual(['size'])
    await expect(resolveIntakeCreate(typeId, { size: 'L' })).resolves.toBeTruthy()
    await expect(setTicketFieldValue(ticketId, 'day', '2030-02-02', actor)).rejects.toMatchObject({
      code: 'ATTRIBUTE_ARCHIVED',
    })
    const [row] = await testDb.select().from(tickets).where(eq(tickets.id, ticketId))
    expect(row!.customAttributes).toMatchObject({ day: '2030-01-02' })
  })
})

describe('workflowFields', () => {
  const uses = (values: Partial<Workflow>) =>
    [
      ...workflowFields({
        graph: {},
        triggerType: 'conversation.created',
        triggerSettings: {},
        ...values,
      } as Workflow),
    ].sort()
  const node = (value: object) => uses({ graph: { nodes: [null, value] } } as never)
  const condition = { all: [{ field: 'conversation.attr.due', op: 'is_set' }] }

  it('finds a field in every place a workflow can name one', () => {
    expect(node({ type: 'condition', condition })).toEqual(['workspace.due'])
    expect(node({ type: 'branch', branches: [{ condition }] })).toEqual(['workspace.due'])
    expect(node({ type: 'collect_data', attributeKey: 'due' })).toEqual(['workspace.due'])
    expect(node({ type: 'collect_reply', attributeKey: 'due' })).toEqual(['workspace.due'])
    expect(node({ type: 'action', action: { type: 'set_attribute', key: 'due' } })).toEqual([
      'workspace.due',
    ])
    expect(
      node({
        type: 'action',
        action: {
          type: 'set_field',
          field: 'workspace.due',
          value: { kind: 'copy', field: 'workspace.start' },
        },
      })
    ).toEqual(['workspace.due', 'workspace.start'])
    expect(uses({ triggerSettings: { audience: condition } })).toEqual(['workspace.due'])
    const triggerSettings = { dateField: 'workspace.due', ticketField: 'workspace.stage' }
    expect(uses({ triggerType: 'date.reached', triggerSettings })).toEqual(['workspace.due'])
    expect(uses({ triggerType: 'ticket.updated', triggerSettings })).toEqual(['workspace.stage'])
    expect(uses({ triggerSettings })).toEqual([])
    expect(uses({ graph: null } as never)).toEqual([])
    expect(node({ type: 'branch', branches: {} })).toEqual([])
    expect(node({ type: 'condition', condition: { all: {} } })).toEqual([])
  })
})
