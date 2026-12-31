import { beforeEach, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import type { WorkflowEditor } from '@/lib/server/domains/workflows/workflow-management'
import * as workflows from '../workflows'
import * as macros from '@/routes/api/v1/macros/-handlers'
import * as sla from '../sla'
import { workflowOrder, workflowPatch } from '../workflows-contract'
import { macroPatch, macroTarget } from '../macro-contract'
import { slaPatch } from '../sla-contract'
import { personalContext } from './personal-context'

const service = vi.hoisted(() => ({
  visible: vi.fn(),
  listWorkflowsAction: vi.fn(),
  getWorkflowAction: vi.fn(),
  createWorkflowAction: vi.fn(),
  updateWorkflowAction: vi.fn(),
  createMacro: vi.fn(),
  listSlaPoliciesAction: vi.fn(),
  updateSlaPolicyAction: vi.fn(),
  setWorkflowStatusAction: vi.fn(),
  restoreWorkflowVersionAction: vi.fn(),
  runWorkflowManuallyAction: vi.fn(),
  previewWorkflowAction: vi.fn(),
  getMacro: vi.fn(),
  renderMacro: vi.fn(),
  buildMacroContext: vi.fn(),
  applyMacroActions: vi.fn(),
  assertMacroActionsAllowed: vi.fn(),
  removeConversationSlaAction: vi.fn(),
  archiveSlaPolicyAction: vi.fn(),
}))
vi.mock('@/lib/server/domains/conversation/conversation-visibility', () => ({
  assertConversationVisible: service.visible,
}))
vi.mock('@/lib/server/domains/workflows/workflow-management', () => service)
vi.mock('@/lib/server/domains/macros', () => service)
vi.mock('@/lib/server/domains/sla/sla-management', () => service)

const conversationId = createId('conversation')
const macroId = createId('macro')
const id = createId('workflow')
const version = createId('workflow_version')
const auth = personalContext(
  ['write:chat', 'write:settings'],
  P.CONVERSATION_VIEW,
  P.CONVERSATION_REPLY,
  P.WORKFLOW_MANAGE
)
const actor = expect.objectContaining({
  principalId: auth.principalId,
  scopePrincipalId: auth.scopePrincipalId,
})
const target = new URL(
  'https://workspace.example.test/api/v1/macros/' +
    macroId +
    '/preview?conversationId=' +
    conversationId
)
const summary = { id, name: 'Example', status: 'live' }
const workflow = {
  ...summary,
  graph: { nodes: [{ action: { type: 'send_webhook' } }] },
  triggerSettings: { url: 'https://example.test/hook' },
}
beforeEach(() => vi.resetAllMocks())

describe('automation targets', () => {
  it.each([
    ['workflow preview', () => workflows.preview(auth, id, conversationId)],
    ['workflow run', () => workflows.run(auth, id, { conversationId })],
    ['macro preview', () => macros.preview(auth, macroId, target)],
    ['macro apply', () => macros.apply(auth, macroId, { conversationId })],
    ['SLA removal', () => sla.removeSla(auth, conversationId)],
  ] as const)('requires a visible conversation before %s', async (_, perform) => {
    const refusal = new Error('Conversation not found')
    service.visible.mockRejectedValueOnce(refusal)
    await expect(perform()).rejects.toBe(refusal)
    expect(service.visible).toHaveBeenCalledWith(conversationId, actor)
    for (const call of [
      service.previewWorkflowAction,
      service.runWorkflowManuallyAction,
      service.getMacro,
      service.buildMacroContext,
      service.applyMacroActions,
      service.removeConversationSlaAction,
    ])
      expect(call).not.toHaveBeenCalled()
  })
  it.each(['not_live', 'locked', 'nothing_to_do'])(
    'maps %s to an actionable conflict',
    async (reason) => {
      service.runWorkflowManuallyAction.mockResolvedValueOnce({ ok: false, reason })
      await expect(workflows.run(auth, id, { conversationId })).rejects.toMatchObject({
        code: 'WORKFLOW_' + reason.toUpperCase(),
      })
      expect(service.runWorkflowManuallyAction).toHaveBeenCalledWith(
        {
          workflowId: id,
          conversationId,
        },
        actor
      )
    }
  )
  it('checks delegated actions on preview and only applies them on request, without sending a reply', async () => {
    const actions = [{ type: 'assign' }]
    service.getMacro.mockResolvedValue({ body: 'Hello', actions })
    service.renderMacro.mockReturnValue('Hello')
    service.applyMacroActions.mockResolvedValue({ ok: true })
    expect(await macros.preview(auth, macroId, target)).toEqual({
      body: 'Hello',
      conversationId,
      actions,
    })
    expect(service.assertMacroActionsAllowed).toHaveBeenCalledWith(actions, actor)
    expect(service.applyMacroActions).not.toHaveBeenCalled()
    const applied = await macros.apply(auth, macroId, { conversationId })
    expect(service.assertMacroActionsAllowed).toHaveBeenCalledTimes(2)
    expect(service.applyMacroActions).toHaveBeenCalledWith(conversationId, actions, actor)
    expect(applied).toMatchObject({ sent: false, body: 'Hello', applied: { ok: true } })
  })
  it('refuses unavailable macro actions before resolving the customer context', async () => {
    service.getMacro.mockResolvedValueOnce({ body: 'Hello', actions: [] })
    service.assertMacroActionsAllowed.mockImplementationOnce(() => {
      throw new Error('No assignment access')
    })
    await expect(macros.apply(auth, macroId, { conversationId })).rejects.toThrow(
      'No assignment access'
    )
    expect(service.buildMacroContext).not.toHaveBeenCalled()
    expect(service.applyMacroActions).not.toHaveBeenCalled()
  })
  it('keeps the reason for refusing to archive an in-use policy', async () => {
    service.archiveSlaPolicyAction.mockResolvedValueOnce({ ok: false, code: 'SLA_IN_USE' })
    await expect(sla.archivePolicy(createId('sla_policy'))).rejects.toMatchObject({
      code: 'SLA_IN_USE',
      message: expect.stringMatching(/live workflows/),
    })
  })
})
describe('automation edits', () => {
  it('requires an actual patch and a typed conversation ID', () => {
    const revision = { updatedAt: '2026-01-01T00:00:00Z', status: 'draft' }
    expect(workflowPatch.safeParse({}).success).toBe(false)
    expect(workflowPatch.safeParse({ revision }).success).toBe(false)
    expect(workflowPatch.safeParse({ revision, name: 'Follow up' }).success).toBe(true)
    expect(slaPatch.safeParse({}).success).toBe(false)
    expect(slaPatch.safeParse({ name: 'Support' }).success).toBe(true)
    expect(macroPatch.safeParse({}).success).toBe(false)
    expect(macroPatch.safeParse({ body: 'Thanks' }).success).toBe(true)
    expect(macroTarget.safeParse({ conversationId: macroId }).success).toBe(false)
    expect(macroTarget.safeParse({ conversationId }).success).toBe(true)
  })

  it('accepts up to 500 workflow positions', () => {
    const ids = Array.from({ length: 500 }, () => createId('workflow'))
    expect(workflowOrder.safeParse({ ids: [] }).success).toBe(false)
    expect(workflowOrder.safeParse({ ids }).success).toBe(true)
    expect(workflowOrder.safeParse({ ids: [...ids, id] }).success).toBe(false)
  })

  it('keeps the API principal on macro creation', async () => {
    const input = { name: 'Review', body: 'Thanks', scope: 'support' as const, actions: [] }
    await macros.create(auth, input)
    expect(service.createMacro).toHaveBeenCalledWith({
      ...input,
      createdByPrincipalId: auth.principalId,
    })
  })
  it('reports missing workflow and SLA records and preserves a refused SLA edit', async () => {
    const policy = createId('sla_policy')
    service.getWorkflowAction.mockResolvedValueOnce(null)
    await expect(workflows.get(id)).rejects.toMatchObject({ code: 'WORKFLOW_NOT_FOUND' })
    service.listSlaPoliciesAction.mockResolvedValueOnce([{ id: createId('sla_policy') }])
    await expect(sla.getPolicy(policy)).rejects.toMatchObject({ code: 'SLA_POLICY_NOT_FOUND' })
    const conflict = { code: 'SLA_IN_USE', message: 'An active workflow uses this policy.' }
    service.updateSlaPolicyAction.mockResolvedValueOnce({ ok: false, ...conflict })
    await expect(sla.editPolicy(policy, { name: 'Renamed' })).rejects.toMatchObject(conflict)
    expect(service.listSlaPoliciesAction).toHaveBeenCalledOnce()
  })
})

describe('workflow outputs', () => {
  it('omits graphs and trigger details from creation and edit results', async () => {
    service.createWorkflowAction.mockResolvedValueOnce(workflow)
    service.updateWorkflowAction.mockResolvedValueOnce(workflow)
    expect(
      await workflows.create(auth, {
        name: summary.name,
        class: 'background',
        triggerType: 'conversation.created',
      })
    ).toEqual(summary)
    expect(await workflows.edit(auth, id, { name: summary.name })).toEqual(summary)
  })

  it.each([
    {
      scope: 'write:settings',
      granted: P.WEBHOOK_MANAGE,
      step: 'send_webhook',
      denied: P.INTEGRATION_MANAGE,
      blocked: 'post_to_chat',
    },
    {
      scope: 'write:feedback',
      granted: P.INTEGRATION_MANAGE,
      step: 'post_to_chat',
      denied: P.WEBHOOK_MANAGE,
      blocked: 'send_webhook',
    },
  ] as const)(
    'limits the editor to the permissions covered by write:chat and $scope',
    async ({ scope, granted, step, denied, blocked }) => {
      const owner = personalContext(
        ['write:chat', scope],
        P.WORKFLOW_MANAGE,
        P.CONVERSATION_REPLY,
        P.WEBHOOK_MANAGE,
        P.INTEGRATION_MANAGE
      )
      service.updateWorkflowAction.mockImplementationOnce((editor: WorkflowEditor) => {
        expect(editor.permissions).toContain(P.CONVERSATION_REPLY)
        expect(editor.permissions).toContain(granted)
        expect(editor.permissions).not.toContain(denied)
        expect(editor.permissions).not.toContain(P.CONVERSATION_VIEW_ALL)
        expect(() => editor.checkSteps!([step])).not.toThrow()
        expect(() => editor.checkSteps!([blocked])).toThrow()
        return workflow
      })
      await workflows.edit(owner, id, { name: 'Changed' })
      expect(service.updateWorkflowAction).toHaveBeenCalledOnce()
    }
  )

  it('limits graphs and trigger settings to detail responses on reads, activation and restoration', async () => {
    service.listWorkflowsAction.mockResolvedValueOnce([workflow])
    service.getWorkflowAction.mockResolvedValueOnce(workflow)
    service.setWorkflowStatusAction.mockResolvedValueOnce(workflow)
    service.restoreWorkflowVersionAction.mockResolvedValueOnce(workflow)
    expect(await workflows.get(id)).toEqual(workflow)
    expect(await workflows.list()).toEqual([summary])
    expect(await workflows.status(auth, id, { status: 'live' })).toEqual(summary)
    expect(await workflows.restore(auth, id, version)).toEqual(summary)
  })
  it.each(['send_webhook', 'post_to_chat'])(
    'passes the editor and checks %s for both activation and version restore',
    async (step) => {
      function validate(editor: WorkflowEditor) {
        expect(editor.principal.id).toBe(auth.principalId)
        editor.checkSteps!([step])
        return workflow
      }
      service.setWorkflowStatusAction.mockImplementation(validate)
      service.restoreWorkflowVersionAction.mockImplementation(validate)
      await expect(workflows.status(auth, id, { status: 'live' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
      await expect(workflows.restore(auth, id, version)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
      const granted = personalContext(
        ['write:chat', 'write:settings', 'write:feedback'],
        P.WORKFLOW_MANAGE,
        P.INTEGRATION_MANAGE,
        P.WEBHOOK_MANAGE
      )
      service.restoreWorkflowVersionAction.mockImplementationOnce((editor: WorkflowEditor) => {
        editor.checkSteps!([step])
        return workflow
      })
      expect(await workflows.restore(granted, id, version)).toEqual(summary)
    }
  )
})
