/**
 * Real-DB coverage for workflow CRUD (§4.6, Slice 5b): create with graph defaults,
 * the lifecycle transition, drag order, the soft-delete filter, and the
 * dispatcher's live-for-trigger read (which excludes draft/paused/deleted and
 * other triggers). Runs inside the db-test-fixture rollback transaction.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'

import { createId, type ConversationTagId, type TeamId } from '@quackback/ids'
import { createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { conversationAttributeDefinitions, db, eq, workflows } from '@/lib/server/db'
import * as workflowGraph from '@/lib/shared/workflows/graph'
import type { WorkflowGraph } from '@/lib/shared/workflows/graph'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

import {
  createWorkflow,
  listWorkflows,
  getWorkflow,
  updateWorkflow,
  setWorkflowStatus,
  softDeleteWorkflow,
  reorderWorkflows,
  listLiveWorkflowsForTrigger,
  getLiveWorkflowReferencedAttributeKeys,
  __resetLiveWorkflowReferencedAttributeKeysCache,
  hasAnyLiveWorkflow,
  invalidateHasLiveWorkflowCache,
} from '../workflow.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: workflows.id }).from(workflows).limit(0)
  },
})

describe.skipIf(!fixture.available)('workflow.service (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  async function savedStep(node: Record<string, unknown>, status: 'draft' | 'live' = 'draft') {
    const workflow = await createWorkflow({
      name: 'Legacy workflow',
      class: 'customer_facing',
      triggerType: 'conversation.created',
    })
    await db
      .update(workflows)
      .set({
        status,
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            { id: 'step', ...node },
          ],
          edges: [{ from: 'start', to: 'step' }],
        },
      })
      .where(eq(workflows.id, workflow.id))
    return workflow.id
  }

  it.each([
    { type: 'assign_team', teamId: 'needs-setup-team' },
    { type: 'apply_sla', policyId: 'needs-setup-sla-policy' },
    { type: 'add_tag', tagId: 'needs-setup-tag' },
    { type: 'remove_tag', tagId: 'needs-setup-tag' },
  ])('requires a real choice for a saved $type action', async (action) => {
    const id = await savedStep({ type: 'action', action })
    await expect(setWorkflowStatus(id, 'live')).rejects.toMatchObject({
      code: 'WORKFLOW_SETUP_REQUIRED',
    })
    expect((await getWorkflow(id))?.status).toBe('draft')
    await setWorkflowStatus(id, 'paused')
    expect(await setWorkflowStatus(id, 'live')).toMatchObject({
      status: 'live',
      resumeWarning: { choice: action.type },
    })
  })

  it('requires a team only when the assignment is reachable from the trigger', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'priority', type: 'action', action: { type: 'set_priority', priority: 'high' } },
        {
          id: 'assign',
          type: 'action',
          action: { type: 'assign_team', teamId: 'needs-setup-team' as TeamId },
        },
      ],
      edges: [{ from: 'start', to: 'priority' }],
    }
    const draft = await createWorkflow({
      name: 'Route urgent conversations',
      class: 'background',
      triggerType: 'conversation.created',
      graph: { ...graph, edges: [...graph.edges, { from: 'priority', to: 'assign' }] },
    })
    await expect(setWorkflowStatus(draft.id, 'live')).rejects.toMatchObject({
      code: 'WORKFLOW_SETUP_REQUIRED',
    })
    await setWorkflowStatus(draft.id, 'paused')
    expect(await setWorkflowStatus(draft.id, 'live')).toHaveProperty('resumeWarning')
    await setWorkflowStatus(draft.id, 'draft')
    await updateWorkflow(draft.id, { graph })
    await expect(setWorkflowStatus(draft.id, 'live')).resolves.toMatchObject({ status: 'live' })
    await setWorkflowStatus(draft.id, 'paused')
    expect(await setWorkflowStatus(draft.id, 'live')).not.toHaveProperty('resumeWarning')
  })

  it('ignores a connection that the workflow never follows', async () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: 'start', type: 'trigger' },
        { id: 'priority', type: 'action', action: { type: 'set_priority', priority: 'high' } },
        {
          id: 'assign',
          type: 'action',
          action: { type: 'assign_team', teamId: 'needs-setup-team' as TeamId },
        },
      ],
      edges: [
        { from: 'start', to: 'priority' },
        { from: 'start', to: 'assign', branch: 'extra' },
        { from: 'start', to: 'assign' },
      ],
    }
    const { id } = await createWorkflow({
      name: 'Extra connection',
      class: 'background',
      triggerType: 'conversation.created',
      graph,
    })
    await expect(setWorkflowStatus(id, 'live')).resolves.toMatchObject({ status: 'live' })
    await expect(updateWorkflow(id, { graph })).resolves.toMatchObject({ status: 'live' })
  })

  it.each([
    { nodes: [{ id: 'step', type: 'branch', branches: {} }] },
    { nodes: [{ id: 'step', type: 'reply_buttons', options: {} }] },
    {
      nodes: [
        { id: 'step', type: 'action', action: { type: 'set_priority', priority: 'high' } },
        { id: 'step', type: 'action', action: { type: 'assign_team', teamId: 'needs-setup-team' } },
      ],
    },
  ])('accepts an older saved graph %#', async ({ nodes }) => {
    const id = await savedStep({ type: 'wait', seconds: 60 })
    await db
      .update(workflows)
      .set({
        graph: {
          nodes: [{ id: 'start', type: 'trigger' }, ...nodes],
          edges: [{ from: 'start', to: 'step' }],
        },
      })
      .where(eq(workflows.id, id))
    await expect(setWorkflowStatus(id, 'live')).resolves.toMatchObject({ status: 'live' })
  })

  it.each([
    ['branch', { type: 'branch', branches: [{ key: 'path', condition: {} }] }, 'path'],
    [
      'reply_buttons',
      { type: 'reply_buttons', options: [{ key: 'path', label: 'Path' }], allowTyping: true },
      'path',
    ],
    ['request_csat', { type: 'request_csat', allowTypingInterrupt: true }, '5'],
    ['let_assistant_answer', { type: 'let_assistant_answer' }, 'escalated'],
    ['let_assistant_answer', { type: 'let_assistant_answer' }, undefined],
    ['wait', { type: 'wait', seconds: 60 }, undefined],
  ])('checks a step behind %s', async (_type, node, branch) => {
    const id = await savedStep(node)
    await db
      .update(workflows)
      .set({
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            { id: 'step', ...node },
            {
              id: 'assign',
              type: 'action',
              action: { type: 'assign_team', teamId: 'needs-setup-team' as TeamId },
            },
          ],
          edges: [
            { from: 'start', to: 'step' },
            { from: 'step', to: 'assign', ...(branch && { branch }) },
          ],
        },
      })
      .where(eq(workflows.id, id))
    await expect(setWorkflowStatus(id, 'live')).rejects.toMatchObject({
      code: 'WORKFLOW_SETUP_REQUIRED',
    })
  })

  it.each(['collect_reply', 'collect_data'])(
    'keeps real %s keys that resemble templates',
    async (type) => {
      const step = { type, body: { type: 'doc', content: [] }, fieldType: 'text', required: true }
      const other = await savedStep({ ...step, attributeKey: 'needs-setup-own-field' })
      await expect(setWorkflowStatus(other, 'live')).resolves.toMatchObject({ status: 'live' })
      const key = 'needs-setup-attribute'
      const id = await savedStep({ ...step, attributeKey: key })
      await expect(setWorkflowStatus(id, 'live')).rejects.toMatchObject({
        code: 'WORKFLOW_SETUP_REQUIRED',
      })
      await setWorkflowStatus(id, 'paused')
      expect(await setWorkflowStatus(id, 'live')).toMatchObject({
        resumeWarning: { choice: 'attribute', message: 'Choose where to save each answer.' },
      })
      await setWorkflowStatus(id, 'draft')
      await db
        .insert(conversationAttributeDefinitions)
        .values({ key, label: 'Address', fieldType: 'text' })
      await setWorkflowStatus(id, 'live')
      await db
        .update(conversationAttributeDefinitions)
        .set({ archivedAt: new Date() })
        .where(eq(conversationAttributeDefinitions.key, key))
      const fresh = await savedStep({ ...step, attributeKey: key })
      await expect(setWorkflowStatus(fresh, 'live')).rejects.toMatchObject({
        code: 'WORKFLOW_FIELD_ARCHIVED',
      })
    }
  )

  it.each([
    ['issue_type', 'Issue type'],
    ['assistant_escalation_reason', 'Escalation reason'],
    ['urgency', 'Urgency'],
    ['sentiment', 'Sentiment'],
  ])(
    'uses the default label for an unfinished %s choice before and after renaming',
    async (key, label) => {
      const attrs = conversationAttributeDefinitions
      await db.delete(attrs).where(eq(attrs.key, key))
      const condition = { field: 'conversation.attr.' + key, op: 'eq', value: '' }
      const id = await savedStep({ type: 'condition', condition })
      const error = {
        code: 'WORKFLOW_OPTION_REQUIRED',
        values: { field: label },
        message: `Choose an option for ${label} or use “is empty”.`,
      }
      await expect(setWorkflowStatus(id, 'live')).rejects.toMatchObject(error)

      await db
        .insert(attrs)
        .values({ key, label: 'Routing', fieldType: 'select' })
        .onConflictDoUpdate({ target: attrs.key, set: { fieldType: 'select' } })
      await expect(setWorkflowStatus(id, 'live')).rejects.toMatchObject(error)
      await db.update(attrs).set({ fieldType: 'text' }).where(eq(attrs.key, key))
      await expect(setWorkflowStatus(id, 'live')).resolves.toMatchObject({ status: 'live' })
    }
  )

  it.each([
    { fieldType: 'select', missing: 'Urgency' },
    { fieldType: 'text', missing: 'Escalation reason' },
  ] as const)(
    'reports the first missing dropdown when the first field is $fieldType',
    async ({ fieldType, missing }) => {
      const attrs = conversationAttributeDefinitions
      await db.delete(attrs).where(eq(attrs.key, 'assistant_escalation_reason'))
      await db
        .insert(attrs)
        .values({ key: 'urgency', label: 'Time sensitivity', fieldType })
        .onConflictDoUpdate({
          target: attrs.key,
          set: { label: 'Time sensitivity', fieldType },
        })
      const id = await savedStep({
        type: 'branch',
        branches: [
          { key: 'first', condition: { field: 'conversation.attr.urgency', op: 'eq', value: '' } },
          {
            key: 'second',
            condition: {
              field: 'conversation.attr.assistant_escalation_reason',
              op: 'eq',
              value: '',
            },
          },
        ],
      })
      await expect(setWorkflowStatus(id, 'live')).rejects.toMatchObject({
        code: 'WORKFLOW_OPTION_REQUIRED',
        values: { field: missing },
        message: `Choose an option for ${missing} or use “is empty”.`,
      })
    }
  )

  it('keeps explicit empty checks, grouped matches, fallback paths and custom fields', async () => {
    const attrs = conversationAttributeDefinitions
    await db
      .insert(attrs)
      .values([
        { key: 'issue_type', label: 'Issue type', fieldType: 'select' },
        { key: 'order_kind', label: 'Order', fieldType: 'select' },
      ])
      .onConflictDoUpdate({ target: attrs.key, set: { fieldType: 'select' } })
    const leaf = { field: 'conversation.attr.issue_type', op: 'eq', value: '' }
    const id = await savedStep({
      type: 'branch',
      branches: [
        { key: 'custom', condition: { ...leaf, field: 'conversation.attr.order_kind' } },
        { key: 'group', condition: { any: [leaf, { ...leaf, value: 'opt_bill' }] } },
        { key: 'unset', condition: { field: leaf.field, op: 'is_empty' } },
        { key: 'negative', condition: { ...leaf, op: 'neq' } },
        { key: 'legacy', condition: {} },
        { key: 'other', condition: leaf, otherwise: true },
      ],
    })
    await expect(setWorkflowStatus(id, 'live')).resolves.toMatchObject({ status: 'live' })
  })

  it('checks graph edits while live but allows an edited paused workflow to resume', async () => {
    const id = await savedStep(
      { type: 'action', action: { type: 'assign_team', teamId: 'needs-setup-team' } },
      'live'
    )
    const original = await getWorkflow(id)
    await setWorkflowStatus(id, 'live')
    await updateWorkflow(id, { name: 'Needs attention', sortOrder: 2 })
    expect(await getWorkflow(id)).toMatchObject({
      status: 'live',
      name: 'Needs attention',
      sortOrder: 2,
      graph: original?.graph,
    })
    const graph = {
      nodes: [
        { id: 'start', type: 'trigger' as const },
        {
          id: 'tag',
          type: 'action' as const,
          action: { type: 'add_tag' as const, tagId: 'needs-setup-tag' as ConversationTagId },
        },
      ],
      edges: [{ from: 'start', to: 'tag' }],
    }
    await expect(updateWorkflow(id, { graph })).rejects.toMatchObject({
      code: 'WORKFLOW_SETUP_REQUIRED',
    })
    await setWorkflowStatus(id, 'paused')
    await updateWorkflow(id, { graph })
    await expect(setWorkflowStatus(id, 'live')).resolves.toMatchObject({ status: 'live', graph })
  })

  it('returns the missing choice only on the transition from paused to live', async () => {
    const { setWorkflowStatusAction } = await import('../workflow-management')
    const editor = { principal: { id: createId('principal') }, permissions: [] }
    const id = await savedStep({
      type: 'action',
      action: { type: 'assign_team', teamId: 'needs-setup-team' },
    })
    await setWorkflowStatus(id, 'paused')
    const resume = () => setWorkflowStatusAction(editor, { id, status: 'live' })
    expect(await resume()).toMatchObject({
      status: 'live',
      resumeWarning: {
        code: 'WORKFLOW_SETUP_REQUIRED',
        choice: 'assign_team',
        message: 'Choose a team for each assignment.',
      },
    })
    expect((await getWorkflow(id))?.status).toBe('live')
    expect(await resume()).not.toHaveProperty('resumeWarning')
  })

  it('warns for an unfinished dropdown until the matching field is no longer a select', async () => {
    const attrs = conversationAttributeDefinitions
    await db.delete(attrs).where(eq(attrs.key, 'urgency'))
    const id = await savedStep({
      type: 'condition',
      condition: { field: 'conversation.attr.urgency', op: 'eq', value: '' },
    })
    await setWorkflowStatus(id, 'paused')
    expect(await setWorkflowStatus(id, 'live')).toMatchObject({
      status: 'live',
      resumeWarning: {
        code: 'WORKFLOW_OPTION_REQUIRED',
        message: 'Choose an option for Urgency or use “is empty”.',
        values: { field: 'Urgency' },
      },
    })
    await setWorkflowStatus(id, 'paused')
    await db.insert(attrs).values({ key: 'urgency', label: 'Urgency', fieldType: 'text' })
    expect(await setWorkflowStatus(id, 'live')).not.toHaveProperty('resumeWarning')
  })

  it('keeps the workflow live if checking for a warning fails', async () => {
    const id = await savedStep({
      type: 'action',
      action: { type: 'add_tag', tagId: 'needs-setup-tag' },
    })
    await setWorkflowStatus(id, 'paused')
    const walk = vi.spyOn(workflowGraph, 'possibleSuccessorIds').mockImplementationOnce(() => {
      throw new Error('Could not read the graph')
    })
    try {
      expect(await setWorkflowStatus(id, 'live')).not.toHaveProperty('resumeWarning')
      expect((await getWorkflow(id))?.status).toBe('live')
      await setWorkflowStatus(id, 'paused')
      expect(await setWorkflowStatus(id, 'live')).toMatchObject({
        resumeWarning: { choice: 'add_tag' },
      })
    } finally {
      walk.mockRestore()
    }
  })

  it('allows a paused workflow to resume even if it was paused as a draft', async () => {
    const id = await savedStep({
      type: 'action',
      action: { type: 'add_tag', tagId: 'needs-setup-tag' },
    })
    await setWorkflowStatus(id, 'paused')
    await expect(setWorkflowStatus(id, 'live')).resolves.toMatchObject({ status: 'live' })
  })

  it('creates with graph/settings defaults and reads back', async () => {
    const wf = await createWorkflow({
      name: 'Route billing',
      class: 'background',
      triggerType: 'conversation.created',
    })
    expect(wf.status).toBe('draft')
    expect(wf.graph).toEqual({ nodes: [], edges: [] })
    expect(wf.triggerSettings).toEqual({})
    expect((await getWorkflow(wf.id))?.id).toBe(wf.id)
  })

  it('rejects delayed saves and stale status changes in the same draft or after publication', async () => {
    const draft = await createWorkflow({
      name: 'Route mail',
      class: 'background',
      triggerType: 'conversation.created',
    })
    const original = { status: draft.status, updatedAt: draft.updatedAt.toISOString() }
    const edited = await updateWorkflow(draft.id, { name: 'Mail triage', revision: original })
    await expect(
      updateWorkflow(draft.id, { name: 'Old tab', revision: original })
    ).rejects.toMatchObject({ code: 'REVISION_MISMATCH' })
    await expect(setWorkflowStatus(draft.id, 'live', original)).rejects.toMatchObject({
      code: 'REVISION_MISMATCH',
    })
    const current = { status: edited.status, updatedAt: edited.updatedAt.toISOString() }
    const published = await setWorkflowStatus(draft.id, 'live', current)
    await expect(
      updateWorkflow(draft.id, { name: 'Delayed autosave', revision: current })
    ).rejects.toMatchObject({ code: 'REVISION_MISMATCH' })
    expect(await getWorkflow(draft.id)).toMatchObject({
      status: 'live',
      name: 'Mail triage',
      updatedAt: published.updatedAt,
    })
  })

  it('distinguishes an absent workflow from an unsatisfied revision', async () => {
    const draft = await createWorkflow({
      name: 'Deleted draft',
      class: 'background',
      triggerType: 'conversation.created',
    })
    const revision = { status: draft.status, updatedAt: draft.updatedAt.toISOString() }
    await softDeleteWorkflow(draft.id)
    await expect(updateWorkflow(draft.id, { name: 'Edited' })).rejects.toMatchObject({
      code: 'WORKFLOW_NOT_FOUND',
    })
    await expect(setWorkflowStatus(draft.id, 'live')).rejects.toMatchObject({
      code: 'WORKFLOW_NOT_FOUND',
    })
    await expect(updateWorkflow(draft.id, { name: 'Edited', revision })).rejects.toMatchObject({
      code: 'REVISION_MISMATCH',
    })
    await expect(setWorkflowStatus(draft.id, 'paused', revision)).rejects.toMatchObject({
      code: 'REVISION_MISMATCH',
    })
    expect(await getWorkflow(draft.id)).toBeNull()
  })

  it('updates the graph + settings and transitions lifecycle', async () => {
    const wf = await createWorkflow({
      name: 'Greet',
      class: 'customer_facing',
      triggerType: 'conversation.created',
    })
    const graph = {
      nodes: [{ id: 't', type: 'trigger' as const }],
      edges: [],
    }
    const updated = await updateWorkflow(wf.id, {
      graph,
      triggerSettings: { channels: ['messenger'] },
    })
    expect(updated.graph).toEqual(graph)
    expect(updated.triggerSettings).toEqual({ channels: ['messenger'] })

    const live = await setWorkflowStatus(wf.id, 'live')
    expect(live.status).toBe('live')
  })

  it('lists in drag order and hides soft-deleted', async () => {
    const a = await createWorkflow({
      name: 'A',
      class: 'background',
      triggerType: 'x',
      sortOrder: 2,
    })
    const b = await createWorkflow({
      name: 'B',
      class: 'background',
      triggerType: 'x',
      sortOrder: 1,
    })
    // Filtered to this test's own rows: listWorkflows is workspace-global and
    // this transaction reads the shared test database under READ COMMITTED, so
    // a workflow committed by a concurrently-running test file (frequency-cap-
    // race.test.ts commits one mid-run) would otherwise appear in the list and
    // flake an exact-equality assertion. The properties under test — drag
    // order and the soft-delete filter — hold on the filtered view unchanged.
    const ours = (list: { id: string }[]) =>
      list.map((w) => w.id).filter((id) => id === a.id || id === b.id)
    expect(ours(await listWorkflows())).toEqual([b.id, a.id]) // sortOrder asc

    await softDeleteWorkflow(a.id)
    expect(ours(await listWorkflows())).toEqual([b.id])
    expect(await getWorkflow(a.id)).toBeNull()
  })

  it('live-for-trigger excludes draft/paused/deleted and other triggers', async () => {
    const liveA = await createWorkflow({
      name: 'liveA',
      class: 'background',
      triggerType: 'msg',
      sortOrder: 1,
    })
    await setWorkflowStatus(liveA.id, 'live')
    const liveB = await createWorkflow({
      name: 'liveB',
      class: 'customer_facing',
      triggerType: 'msg',
      sortOrder: 0,
    })
    await setWorkflowStatus(liveB.id, 'live')
    const draft = await createWorkflow({ name: 'draft', class: 'background', triggerType: 'msg' })
    const otherTrigger = await createWorkflow({
      name: 'other',
      class: 'background',
      triggerType: 'assign',
    })
    await setWorkflowStatus(otherTrigger.id, 'live')

    const forMsg = await listLiveWorkflowsForTrigger('msg')
    // Only the two live 'msg' workflows, in sortOrder (liveB=0 before liveA=1).
    expect(forMsg.map((w) => w.id)).toEqual([liveB.id, liveA.id])
    expect(forMsg.some((w) => w.id === draft.id)).toBe(false)
    expect(forMsg.some((w) => w.id === otherTrigger.id)).toBe(false)
  })

  it('reorder hands the customer-facing first-match slot to the dragged workflow', async () => {
    const trigger = 'reorder.first-match'
    const made = []
    for (const [i, name] of ['Welcome tour', 'Billing triage', 'VIP escalation'].entries()) {
      const wf = await createWorkflow({
        name,
        class: 'customer_facing',
        triggerType: trigger,
        sortOrder: i,
      })
      await setWorkflowStatus(wf.id, 'live')
      made.push(wf)
    }
    const [first, second, third] = made
    const order = async () => (await listLiveWorkflowsForTrigger(trigger)).map((w) => w.id)
    expect(await order()).toEqual([first.id, second.id, third.id])

    // Drag the last one to the top: the dispatcher's first-match slot is
    // whatever this list returns first.
    await reorderWorkflows([third.id, first.id, second.id])
    expect(await order()).toEqual([third.id, first.id, second.id])
  })

  it.each(['customer_facing', 'background'] as const)(
    'persists one %s drag group across different triggers',
    async (group) => {
      const a = await createWorkflow({
        name: 'Start',
        class: group,
        triggerType: 'conversation.created',
        sortOrder: 0,
      })
      const b = await createWorkflow({
        name: 'Follow up',
        class: group,
        triggerType: 'conversation.customer_replied',
        sortOrder: 1,
      })
      await reorderWorkflows([b.id, a.id])
      expect((await getWorkflow(b.id))?.sortOrder).toBe(0)
      expect((await getWorkflow(a.id))?.sortOrder).toBe(1)
    }
  )

  it('rejects duplicate rows and rolls back mixed classes even when they have the same trigger', async () => {
    const a = await createWorkflow({
      name: 'A',
      class: 'customer_facing',
      triggerType: 'conversation.created',
      sortOrder: 4,
    })
    const b = await createWorkflow({
      name: 'B',
      class: 'background',
      triggerType: 'conversation.created',
      sortOrder: 8,
    })
    await expect(reorderWorkflows([a.id, a.id])).rejects.toMatchObject({
      code: 'DUPLICATE_WORKFLOW',
    })
    await expect(reorderWorkflows([b.id, a.id])).rejects.toMatchObject({
      code: 'WORKFLOW_CLASS_MISMATCH',
    })
    expect((await getWorkflow(a.id))?.sortOrder).toBe(4)
    expect((await getWorkflow(b.id))?.sortOrder).toBe(8)
  })

  it('rolls back the entire reorder when a row was removed and refuses a second delete', async () => {
    const a = await createWorkflow({
      name: 'A',
      class: 'background',
      triggerType: 'conversation.created',
      sortOrder: 5,
    })
    const removed = await createWorkflow({
      name: 'B',
      class: 'background',
      triggerType: 'conversation.created',
      sortOrder: 3,
    })
    await softDeleteWorkflow(removed.id)
    await expect(reorderWorkflows([a.id, removed.id])).rejects.toMatchObject({
      code: 'WORKFLOW_NOT_FOUND',
    })
    expect((await getWorkflow(a.id))?.sortOrder).toBe(5)
    await expect(softDeleteWorkflow(removed.id)).rejects.toMatchObject({
      code: 'WORKFLOW_NOT_FOUND',
    })
  })

  it('reorder leaves workflows outside the dragged group untouched', async () => {
    const other = await createWorkflow({
      name: 'Untouched',
      class: 'background',
      triggerType: 'reorder.other',
      sortOrder: 7,
    })
    const a = await createWorkflow({
      name: 'A',
      class: 'customer_facing',
      triggerType: 'reorder.group',
      sortOrder: 0,
    })
    const b = await createWorkflow({
      name: 'B',
      class: 'customer_facing',
      triggerType: 'reorder.group',
      sortOrder: 1,
    })
    await reorderWorkflows([b.id, a.id])
    expect((await getWorkflow(other.id))?.sortOrder).toBe(7)
    expect((await getWorkflow(b.id))?.sortOrder).toBe(0)
    expect((await getWorkflow(a.id))?.sortOrder).toBe(1)
    // The manager lists each row's last edit; priority is a property of the
    // group, not an edit of either workflow, so no timestamp moves.
    expect((await getWorkflow(a.id))?.updatedAt).toEqual(a.updatedAt)
  })

  it('getLiveWorkflowReferencedAttributeKeys reads only LIVE, non-deleted workflows', async () => {
    __resetLiveWorkflowReferencedAttributeKeysCache()

    const live = await createWorkflow({
      name: 'live with attr condition',
      class: 'background',
      triggerType: 'assistant.handed_off',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'g',
            type: 'condition',
            condition: { field: 'conversation.attr.issue_type', op: 'is_set' },
          },
        ],
        edges: [{ from: 't', to: 'g' }],
      },
    })
    await setWorkflowStatus(live.id, 'live')

    const draft = await createWorkflow({
      name: 'draft with attr condition',
      class: 'background',
      triggerType: 'assistant.handed_off',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'g',
            type: 'condition',
            condition: { field: 'conversation.attr.sentiment', op: 'is_set' },
          },
        ],
        edges: [{ from: 't', to: 'g' }],
      },
    })
    // Left in 'draft' — never transitioned live.
    void draft

    const deletedLive = await createWorkflow({
      name: 'deleted live with attr condition',
      class: 'background',
      triggerType: 'assistant.handed_off',
      graph: {
        nodes: [
          { id: 't', type: 'trigger' },
          {
            id: 'g',
            type: 'condition',
            condition: { field: 'conversation.attr.urgency', op: 'is_set' },
          },
        ],
        edges: [{ from: 't', to: 'g' }],
      },
    })
    await setWorkflowStatus(deletedLive.id, 'live')
    await softDeleteWorkflow(deletedLive.id)

    const keys = await getLiveWorkflowReferencedAttributeKeys()
    expect([...keys]).toEqual(['issue_type'])
  })

  describe('hasAnyLiveWorkflow (events/process.ts enqueue gate)', () => {
    // The cache is module-level state, so start each case cold: a value cached
    // by an earlier test (or by this suite's own CRUD tests above, whose
    // mutations invalidate but whose reads could populate it) must not leak in.
    beforeEach(invalidateHasLiveWorkflowCache)

    // Only the TRUE direction is asserted against the real DB. The query is
    // workspace-global and this suite's transaction reads the shared test
    // database under READ COMMITTED, so a live workflow COMMITTED by another
    // test file running in parallel (frequency-cap-race.test.ts commits one
    // for its dispatch window, then deletes it in afterAll) is visible here —
    // a `false` assertion would flake whenever the two files overlap.
    // "Our own live workflow makes it true" can't be falsified by foreign
    // rows; the false paths, caching, TTL, and per-mutation invalidation are
    // pinned deterministically in workflow.service.live-gate.test.ts with a
    // scripted db and query call-counting instead.
    it('sees a workflow this transaction just made live (real query path)', async () => {
      const wf = await createWorkflow({ name: 'Route', class: 'background', triggerType: 'x' })
      await setWorkflowStatus(wf.id, 'live')
      expect(await hasAnyLiveWorkflow()).toBe(true)
    })
  })
})
