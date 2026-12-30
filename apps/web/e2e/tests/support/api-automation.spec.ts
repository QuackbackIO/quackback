/** REST workflows, macros and SLA policies (API-94..98). */
import type { APIRequestContext } from '@playwright/test'
import { test as base, expect } from '../../support/fixtures'
import { supportDb } from '../../support/db'
import { restrictAssignee } from '../../support/access'
import {
  apiFor,
  clientIp,
  createKey,
  createKeys,
  disposeKeys,
  eventsFor,
  expectJson,
  seedConv,
  seedTag,
  uuidOf,
} from '../../support/api-client'
import {
  conversationRow,
  doc,
  markerChain,
  messagesOf,
  runEventKinds,
  runsFor,
  waitForRun,
  widgetSend,
  widgetStartConversation,
  withWorkflows,
} from '../../support/automation'
import { slaEventsFor, slaStampOf, waitForWorkflowDispatch } from '../../support/sla-csat'

const workflows = '/api/v1/workflows'
const policies = '/api/v1/sla-policies'
const macros = '/api/v1/macros'
const scopes = ['read:chat', 'write:chat', 'read:settings', 'write:settings']

const test = base.extend<{ api: APIRequestContext; tagId: string }>({
  api: async ({ people, playwright, baseURL }, use) => {
    const { key } = createKey({ creatorEmail: people.people.admin.email, scopes })
    const api = await apiFor(playwright, baseURL, key)
    await use(api)
    await disposeKeys(api)
  },
  tagId: async ({ marker }, use) => {
    const id = await seedTag(marker)
    await use(id)
    await supportDb()`DELETE FROM conversation_tags WHERE id = ${uuidOf(id)}`
  },
})

test.describe.configure({ timeout: 90_000 })

for (const reason of ['blocked', 'without conversation access'] as const) {
  test(
    `API-94 a live workflow stops at assignment to a teammate now ${reason}`,
    { tag: '@core' },
    async ({ page, api, marker, newTeammate }) => {
      const target = await newTeammate({ roleKey: 'support_lead' })
      const graph = markerChain(marker, [
        {
          id: 'assign',
          type: 'action',
          action: { type: 'assign_agent', principalId: target.principalId },
        },
        { id: 'confirm', type: 'message', body: doc('Your request has been assigned.') },
        { id: 'close', type: 'action', action: { type: 'close' } },
      ])
      const { data: draft } = await expectJson(
        await api.post(workflows, {
          data: { name: marker, class: 'customer_facing', triggerType: 'message.created', graph },
        }),
        201
      )
      const path = `${workflows}/${draft.id}`
      try {
        await expectJson(await api.put(`${path}/status`, { data: { status: 'live' } }), 200)
        await restrictAssignee(target.principalId, reason)
        await page.setExtraHTTPHeaders({ 'x-e2e-client-ip': clientIp() })
        const chat = await widgetStartConversation(page, marker)
        const run = await waitForRun(chat, draft.id, ['done', 'interrupted'])
        await waitForWorkflowDispatch(marker, 'message.created')
        expect(run.state).toBe('interrupted')
        expect(await runEventKinds(run.id)).toEqual(['started', 'action_failed:assign_agent'])
        expect(await runsFor(chat, draft.id)).toHaveLength(1)
        expect(await conversationRow(chat)).toMatchObject({
          status: 'open',
          assigned_agent_principal_id: null,
        })
        expect(await eventsFor(chat, ['conversation.assigned'])).toEqual([])
        expect((await messagesOf(chat)).map((m) => m.content)).toEqual([marker])
      } finally {
        await expectJson(await api.delete(path), 200)
      }
    }
  )
}

test(
  'API-95 a macro preview does nothing and applying the edit leaves the reply for review',
  { tag: '@core' },
  async ({ page, api, marker, tagId }) => {
    await page.setExtraHTTPHeaders({ 'x-e2e-client-ip': clientIp() })
    const conversationId = await widgetStartConversation(page, marker)
    await waitForWorkflowDispatch(marker, 'message.created')
    const thread = `/api/v1/conversations/${conversationId}`
    const tags = () => supportDb()`SELECT conversation_tag_id FROM conversation_tag_assignments
      WHERE conversation_id = ${uuidOf(conversationId)}`
    const fields = {
      name: marker,
      body: 'Question: {conversationTitle}',
      scope: 'support',
      actions: [{ type: 'set_priority', priority: 'low' }],
    }
    const { data: macro } = await expectJson(await api.post(macros, { data: fields }), 201)
    const path = `${macros}/${macro.id}`
    try {
      expect(macro).toEqual({ id: expect.stringMatching(/^macro_/), ...fields })
      expect((await expectJson(await api.get(path), 200)).data).toEqual(macro)
      const actions = [
        { type: 'set_priority', priority: 'urgent' },
        { type: 'add_tag', tagId },
      ]
      const edit = { body: 'Checking on {conversationTitle}', actions }
      const updated = await expectJson(await api.patch(path, { data: edit }), 200)
      expect(updated.data).toEqual({ ...macro, ...edit })
      const preview = await expectJson(
        await api.get(`${path}/preview?conversationId=${conversationId}`),
        200
      )
      expect(preview.data).toEqual({ conversationId, body: `Checking on ${marker}`, actions })
      expect((await expectJson(await api.get(thread), 200)).data.priority).toBe('none')
      expect(await eventsFor(conversationId, ['conversation.priority_changed'])).toEqual([])
      expect(await tags()).toEqual([])

      const applied = await expectJson(
        await api.post(`${path}/apply`, { data: { conversationId } }),
        200
      )
      expect(applied.data).toEqual({
        ...preview.data,
        applied: ['priority urgent', 'tagged'],
        sent: false,
      })
      expect((await expectJson(await api.get(thread), 200)).data.priority).toBe('urgent')
      expect(await eventsFor(conversationId, ['conversation.priority_changed'])).toHaveLength(1)
      expect(await tags()).toEqual([{ conversation_tag_id: uuidOf(tagId) }])
      expect(
        (await messagesOf(conversationId)).filter((m) => !m.is_internal).map((m) => m.content)
      ).toEqual([marker])

      await expectJson(
        await api.post(`${thread}/reply`, { data: { content: applied.data.body } }),
        201
      )
      await expect(page.getByText(applied.data.body, { exact: true })).toBeVisible({
        timeout: 15_000,
      })
      const messages = await expectJson(await api.get(`${thread}/messages`), 200)
      expect(messages.data).toMatchObject([
        { senderType: 'visitor', content: marker },
        { senderType: 'agent', content: applied.data.body, isInternal: false },
      ])
    } finally {
      const removed = await expectJson(await api.delete(path), 200)
      expect(removed.data).toEqual({ id: macro.id, deleted: true })
      expect((await expectJson(await api.get(path), 404)).error.code).toBe('NOT_FOUND')
    }
  }
)

test(
  'API-96 a workflow preview matches the live reply and SLA, then pause stops the next message',
  { tag: '@core' },
  async ({ page, api, marker, tagId }) => {
    await page.setExtraHTTPHeaders({ 'x-e2e-client-ip': clientIp() })
    const opening = `Order inquiry ${marker}`
    const chat = await widgetStartConversation(page, opening)
    const conversationUuid = uuidOf(chat)
    await waitForWorkflowDispatch(opening, 'message.created')
    await expectJson(await api.post(`/api/v1/conversations/${chat}/tags`, { data: { tagId } }), 200)

    const targets = { name: `Orders ${marker}`, firstResponseTargetSecs: 900 }
    const { data: policy } = await expectJson(await api.post(policies, { data: targets }), 201)
    const policyPath = `${policies}/${policy.id}`
    let path: string | undefined
    try {
      expect(policy).toMatchObject({ ...targets, archivedAt: null, usedByWorkflows: [] })
      expect((await expectJson(await api.get(policyPath), 200)).data).toEqual(policy)
      const edited = await expectJson(
        await api.patch(policyPath, { data: { firstResponseTargetSecs: 1800 } }),
        200
      )
      expect(edited.data).toMatchObject({ id: policy.id, firstResponseTargetSecs: 1800 })

      const draft = { name: marker, class: 'customer_facing', triggerType: 'message.created' }
      const { data: created } = await expectJson(await api.post(workflows, { data: draft }), 201)
      path = `${workflows}/${created.id}`
      expect(created).toMatchObject({ ...draft, status: 'draft' })
      const answer = `We are checking your order ${marker}`
      const name = `Order help ${marker}`
      const graph = {
        nodes: [
          { id: 'start', type: 'trigger' },
          {
            id: 'orders',
            type: 'condition',
            condition: { field: 'conversation.tags', op: 'includes_any', value: [tagId] },
          },
          { id: 'sla', type: 'action', action: { type: 'apply_sla', policyId: policy.id } },
          { id: 'reply', type: 'message', body: doc(answer) },
        ],
        edges: [
          { from: 'start', to: 'orders' },
          { from: 'orders', to: 'sla' },
          { from: 'sla', to: 'reply' },
        ],
      }
      const revision = { status: created.status, updatedAt: created.updatedAt }
      const updated = await expectJson(
        await api.patch(path, { data: { name, graph, revision } }),
        200
      )
      expect(updated.data).toMatchObject({ id: created.id, name, status: 'draft' })
      expect(updated.data).not.toHaveProperty('graph')
      expect((await expectJson(await api.get(path), 200)).data).toMatchObject({
        ...updated.data,
        graph,
      })
      const versions = await expectJson(await api.get(`${path}/versions`), 200)
      expect(versions.data).toMatchObject([
        { name, workflowId: created.id, nodeCount: 4, edgeCount: 3 },
        { name: marker, workflowId: created.id },
      ])
      const statusPath = `${path}/status`
      const stale = await expectJson(
        await api.put(statusPath, { data: { status: 'live', revision } }),
        412
      )
      expect(stale.error.code).toBe('REVISION_MISMATCH')

      const before = await slaStampOf(conversationUuid)
      const preview = await expectJson(await api.get(`${path}/preview/${chat}`), 200)
      expect(preview.data).toEqual({
        workflowId: created.id,
        workflowStatus: 'draft',
        audienceConfigured: false,
        audienceMatched: true,
        trace: [
          { nodeId: 'start', kind: 'trigger', summary: 'Trigger fires', outcome: 'planned' },
          { nodeId: 'orders', kind: 'condition', summary: 'Condition met', outcome: 'planned' },
          { nodeId: 'sla', kind: 'action', summary: 'Action: Apply Sla', outcome: 'planned' },
          { nodeId: 'reply', kind: 'message', summary: 'Send message', outcome: 'end' },
        ],
        finalStatus: 'completed',
      })
      expect(await slaStampOf(conversationUuid)).toEqual(before)
      expect(await runsFor(chat, created.id)).toEqual([])
      const transcript = async () =>
        (await messagesOf(chat)).filter((m) => !m.is_internal).map((m) => m.content)
      expect(await transcript()).toEqual([opening])

      const live = await expectJson(await api.put(statusPath, { data: { status: 'live' } }), 200)
      expect(live.data).toMatchObject({ id: created.id, status: 'live' })
      const inUse = await expectJson(await api.get(policyPath), 200)
      expect(inUse.data.usedByWorkflows).toEqual([{ id: created.id, name, status: 'live' }])
      expect((await expectJson(await api.delete(policyPath), 409)).error).toMatchObject({
        code: 'CONFLICT',
        details: { reason: 'SLA_IN_USE' },
      })

      const question = `Any news ${marker}?`
      await widgetSend(page, question)
      await waitForWorkflowDispatch(question, 'message.created')
      const run = await waitForRun(chat, created.id, 'done')
      await expect(page.getByText(answer, { exact: true })).toBeVisible({ timeout: 15_000 })
      expect(await transcript()).toEqual([opening, question, answer])
      const stamp = await slaStampOf(conversationUuid)
      expect(stamp).toMatchObject({ policyId: policy.id, policyName: targets.name })
      expect(
        Date.parse(String(stamp?.firstResponseDueAt)) - Date.parse(String(stamp?.appliedAt))
      ).toBe(1_800_000)

      const paused = await expectJson(
        await api.put(statusPath, { data: { status: 'paused' } }),
        200
      )
      expect(paused.data).toMatchObject({ id: created.id, status: 'paused' })
      const followup = `Still waiting ${marker}`
      // A second rule must still run for this exact message after the pause.
      await withWorkflows(
        [
          {
            name: followup,
            class: 'background',
            triggerType: 'message.created',
            live: true,
            graph: markerChain(followup, [
              { id: 'flag', type: 'action', action: { type: 'set_priority', priority: 'high' } },
            ]),
          },
        ],
        async ([control]) => {
          await widgetSend(page, followup)
          await waitForWorkflowDispatch(followup, 'message.created')
          expect(await runsFor(chat, control)).toMatchObject([{ state: 'done' }])
          expect((await conversationRow(chat)).priority).toBe('high')
        }
      )
      expect(await runsFor(chat, created.id)).toEqual([run])
      expect(await transcript()).toEqual([opening, question, answer, followup])
      const applied = await slaEventsFor({ conversationUuid }, 'applied')
      expect(applied.filter((e) => e.policy_id === uuidOf(policy.id))).toHaveLength(1)
      const refused = await expectJson(
        await api.post(`${path}/run`, { data: { conversationId: chat } }),
        409
      )
      expect(refused.error).toMatchObject({
        code: 'CONFLICT',
        details: { reason: 'WORKFLOW_NOT_LIVE' },
      })

      const removed = await expectJson(await api.delete(path), 200)
      expect(removed.data).toEqual({ id: created.id })
      const missing = await expectJson(await api.get(path), 404)
      path = undefined
      expect(missing.error).toMatchObject({
        code: 'NOT_FOUND',
        details: { reason: 'WORKFLOW_NOT_FOUND' },
      })
      expect(await runsFor(chat, created.id)).toEqual([run])
    } finally {
      if (path) await api.delete(path)
      const archived = await expectJson(await api.delete(policyPath), 200)
      expect(archived.data).toEqual({ id: policy.id, archived: true })
      const read = await expectJson(await api.get(policyPath), 200)
      expect(read.data.archivedAt).toEqual(expect.any(String))
    }
  }
)

test(
  'API-97 workflows, macros and SLA policies enforce scope, permission and input checks',
  { tag: '@core' },
  async ({ playwright, baseURL, people, marker, newTeammate }) => {
    const creatorEmail = people.people.admin.email
    const agent = await newTeammate({ roleKey: 'e2e_scoped_agent' })
    const [admin, reader, limited] = createKeys([
      { creatorEmail, scopes },
      { creatorEmail, scopes: ['read:chat'] },
      { creatorEmail: agent.email, scopes },
    ])
    const api = await apiFor(playwright, baseURL, admin.key)
    const readOnly = await apiFor(playwright, baseURL, reader.key)
    const writer = await apiFor(playwright, baseURL, limited.key)
    try {
      for (const [path, permission, fields, invalid] of [
        [
          workflows,
          'workflow.manage',
          { class: 'background', triggerType: 'message.created' },
          { triggerType: 'unknown' },
        ],
        [
          macros,
          'conversation.manage',
          { body: 'Thanks for writing.' },
          { actions: [{ type: 'set_priority', priority: 'unknown' }] },
        ],
        [policies, 'sla.manage', { firstResponseTargetSecs: 900 }, { firstResponseTargetSecs: -1 }],
      ] as const) {
        const data = { name: marker, ...fields }
        const scope = await expectJson(await readOnly.post(path, { data }), 403)
        expect(scope.error).toMatchObject({
          code: 'FORBIDDEN',
          details: { requiredScope: 'write:chat', requiredPermission: permission },
        })
        const denied = await expectJson(await writer.post(path, { data }), 403)
        expect(denied.error).toMatchObject({
          code: 'FORBIDDEN',
          message: `Requires the '${permission}' permission`,
          details: { requiredPermission: permission },
        })
        const bad = await expectJson(await api.post(path, { data: { ...data, ...invalid } }), 400)
        expect(bad.error.code).toBe('VALIDATION_ERROR')
        const list = await expectJson(await api.get(path), 200)
        expect(list.data.filter((row: { name: string }) => row.name === marker)).toEqual([])
      }
    } finally {
      await disposeKeys(api, readOnly, writer)
    }
  }
)

test(
  'API-98 restoring a live workflow needs settings access and a manual run uses the restored version',
  { tag: '@core' },
  async ({ marker, people, playwright, baseURL, tagId }) => {
    const creatorEmail = people.people.admin.email
    const [admin, chatOnly] = createKeys([
      { creatorEmail, scopes },
      { creatorEmail, scopes: ['read:chat', 'write:chat'] },
    ])
    const api = await apiFor(playwright, baseURL, admin.key)
    const chat = await apiFor(playwright, baseURL, chatOnly.key)
    try {
      const { conversationId } = await seedConv(marker)
      await expectJson(
        await api.post(`/api/v1/conversations/${conversationId}/tags`, { data: { tagId } }),
        200
      )
      const graph = (priority: string) => ({
        nodes: [
          { id: 'start', type: 'trigger' },
          {
            id: 'tag',
            type: 'condition',
            condition: { field: 'conversation.tags', op: 'includes_any', value: [tagId] },
          },
          { id: 'priority', type: 'action', action: { type: 'set_priority', priority } },
        ],
        edges: [
          { from: 'start', to: 'tag' },
          { from: 'tag', to: 'priority' },
        ],
      })
      const { data: draft } = await expectJson(
        await api.post(workflows, {
          data: {
            name: marker,
            class: 'background',
            triggerType: 'message.created',
            graph: graph('high'),
          },
        }),
        201
      )
      const path = `${workflows}/${draft.id}`
      try {
        const read = await expectJson(await chat.get(path), 403)
        expect(read.error).toMatchObject({
          code: 'FORBIDDEN',
          details: { requiredScope: 'read:settings' },
        })
        const { data: versions } = await expectJson(await api.get(`${path}/versions`), 200)
        expect(versions).toHaveLength(1)
        await expectJson(await api.patch(path, { data: { graph: graph('low') } }), 200)
        await expectJson(await api.put(`${path}/status`, { data: { status: 'live' } }), 200)
        const restore = `${path}/versions/${versions[0].id}/restore`
        const denied = await expectJson(await chat.post(restore), 403)
        expect(denied.error).toMatchObject({
          code: 'FORBIDDEN',
          details: { requiredScope: 'write:settings' },
        })
        expect((await expectJson(await api.get(path), 200)).data.graph).toEqual(graph('low'))
        const restored = await expectJson(await api.post(restore), 200)
        expect(restored.data).toMatchObject({ id: draft.id, status: 'live' })
        const manual = await expectJson(
          await chat.post(`${path}/run`, { data: { conversationId } }),
          200
        )
        expect(manual.data).toEqual({
          ok: true,
          state: 'done',
          runId: expect.stringMatching(/^workflow_run_/),
        })
        expect(await runsFor(conversationId, draft.id)).toMatchObject([
          { id: uuidOf(manual.data.runId), state: 'done' },
        ])
        expect((await conversationRow(conversationId)).priority).toBe('high')
        expect(await eventsFor(conversationId, ['conversation.priority_changed'])).toHaveLength(1)
      } finally {
        await expectJson(await api.delete(path), 200)
      }
    } finally {
      await disposeKeys(api, chat)
    }
  }
)
