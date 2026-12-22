/** Exercise the publication guard through the same actions used by the editor.
 * A draft may be incomplete. A rejected edit must leave the live graph in use. */
import type { APIRequestContext } from '@playwright/test'
import { WORKFLOW_TEMPLATES } from '../../../src/components/admin/automation/workflow-templates'
import {
  NEEDS_SETUP_TEAM,
  countSetupIssues,
  graphToTree,
  validateGraph,
  type GraphCondition,
} from '../../../src/components/admin/automation/workflow-graph'
import type {
  WorkflowDTO,
  WorkflowVersionDTO,
} from '../../../src/lib/server/domains/workflows/workflow-management'
import { runsFor, waitForRun } from '../../support/automation'
import { pollFor, supportDb } from '../../support/db'
import { fakeAi } from '../../support/fake-ai-client'
import { expect, test } from '../../support/fixtures'
import { RecoveryApp } from '../../support/recovery-app'
import {
  assignmentNotices,
  clearAllPresence,
  conversationState,
  createCustomer,
  customerSays,
} from '../../support/routing'
import { callFn, fnOk } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'

const app = new RecoveryApp({ manualWorkflowSweep: true })
test.beforeEach(() => app.setup())
test.afterEach(() => app.teardown())

function revision({ status, updatedAt }: WorkflowDTO) {
  return { status, updatedAt }
}

function missingChoices(draft: WorkflowDTO) {
  const graph = validateGraph(draft.graph)
  if (!graph.ok) throw new Error('Invalid workflow graph')
  const tree = graphToTree(graph.value)
  if (!tree.ok) throw new Error('Cannot open workflow in the editor')
  const audience = draft.triggerSettings?.audience as GraphCondition | undefined
  const issues = countSetupIssues(tree.value, draft.class, audience ? { audience } : undefined)
  return issues.branchOptions + issues.other
}

function readWorkflow(api: APIRequestContext, id: string) {
  return fnOk<WorkflowDTO>(api, 'getWorkflowFn', { id }, { method: 'GET' })
}

function versions(api: APIRequestContext, workflowId: string) {
  return fnOk<WorkflowVersionDTO[]>(
    api,
    'listWorkflowVersionsFn',
    { workflowId },
    { method: 'GET' }
  )
}

test('the server and the gallery agree which templates can go live', async ({
  request,
  playwright,
  newTeammate,
}) => {
  await app.start(request)
  const api = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    const ready: string[] = []
    for (const { id: slug, payload } of WORKFLOW_TEMPLATES) {
      await test.step(slug, async () => {
        const draft = await fnOk<WorkflowDTO>(api, 'createWorkflowFn', payload)
        try {
          expect(draft.status).toBe('draft')
          expect(draft.class).toBe(payload.class)
          const complete = missingChoices(draft) === 0
          if (complete) ready.push(slug)
          const result = await callFn(api, 'setWorkflowStatusFn', {
            id: draft.id,
            status: 'live',
            revision: revision(draft),
          })
          const current = await readWorkflow(api, draft.id)
          expect.soft(result.ok, slug).toBe(complete)
          expect.soft(current.status, slug).toBe(complete ? 'live' : 'draft')
          expect(current.graph).toEqual(draft.graph)
          if (!complete) expect.soft(current.updatedAt, slug).toBe(draft.updatedAt)
        } finally {
          await fnOk(api, 'deleteWorkflowFn', { id: draft.id })
        }
      })
    }
    expect(ready.sort()).toEqual([
      'auto-close-idle',
      'close-the-loop-ticket',
      'post-resolution-follow-up',
    ])
  } finally {
    await api.dispose()
  }
})

// Fill every team and both issue types, leaving the explicit fallback intact.
async function issueRouting(marker: string) {
  const template = WORKFLOW_TEMPLATES.find((t) => t.id === 'route-by-issue-type')!
  const graph = structuredClone(template.payload.graph)
  const [attr] =
    await supportDb()`SELECT options FROM conversation_attribute_definitions WHERE key='issue_type'`
  const options = attr.options as { id: string; label: string }[]
  const billing = options.find((o) => o.label === 'Billing')!.id
  const bug = options.find((o) => o.label === 'Bug report')!.id
  const team = await createTeam('Billing ' + marker)
  const fallback = await createTeam('Other ' + marker)
  for (const node of graph.nodes) {
    if (node.type === 'action' && node.action.type === 'assign_team') {
      node.action.teamId = node.id === 'assign_billing' ? team.id : fallback.id
    }
    if (node.type === 'branch') {
      for (const path of node.branches) {
        if ('field' in path.condition) path.condition.value = path.key === 'billing' ? billing : bug
      }
    }
  }
  return { template, graph, team, billing }
}

for (const missing of ['team', 'issue type'] as const) {
  test(`clearing the ${missing} leaves the live Billing handoff running on its saved path`, async ({
    request,
    playwright,
    newTeammate,
    marker,
  }) => {
    await clearAllPresence()
    await app.start(request, { pauseDispatch: true })
    const api = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
    const visitor = await (await createCustomer(marker)).api(playwright)
    await fakeAi.script({ marker, status: 400 })
    try {
      await fnOk(api, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
      const { template, graph, team, billing } = await issueRouting(marker)
      const draft = await fnOk<WorkflowDTO>(api, 'createWorkflowFn', { ...template.payload, graph })
      try {
        expect(missingChoices(draft)).toBe(0)
        const live = await fnOk<WorkflowDTO>(api, 'setWorkflowStatusFn', {
          id: draft.id,
          status: 'live',
          revision: revision(draft),
        })
        const history = await versions(api, live.id)
        if (missing === 'team') {
          const route = graph.nodes.find((n) => n.id === 'assign_billing')
          if (route?.type !== 'action' || route.action.type !== 'assign_team')
            throw new Error('Expected Billing assignment')
          route.action.teamId = NEEDS_SETUP_TEAM
        } else {
          // Every resource ID is valid. Only the select comparison is empty.
          // If the edit sticks, the run finishes on the wrong path.
          const branch = graph.nodes.find((n) => n.type === 'branch')!
          const condition = branch.branches.find((p) => p.key === 'billing')!.condition
          if (!('field' in condition)) throw new Error('Expected a Billing condition')
          condition.value = ''
        }
        const edit = await callFn(api, 'updateWorkflowFn', {
          id: live.id,
          revision: revision(live),
          graph,
        })
        expect.soft(edit.ok).toBe(false)
        expect.soft((await readWorkflow(api, live.id)).updatedAt).toBe(live.updatedAt)
        expect.soft(await versions(api, live.id)).toEqual(history)

        // The visitor opened the chat while the provider was unavailable. Hold
        // handoff dispatch until a teammate has classified the issue.
        const { conversationId: chat } = await customerSays(
          visitor,
          'Can I get a receipt? ' + marker
        )
        await pollFor(
          'queued handoff',
          async () => {
            const [row] = await supportDb()`SELECT job_id FROM job_queue
          WHERE queue='workflow-dispatch' AND status='pending'
            AND payload#>>'{event,type}'='assistant.handed_off'
            AND payload#>>'{event,data,conversationId}'=${chat}`
            return row
          },
          { timeoutMs: 30000 }
        )
        await fnOk(api, 'setConversationAttributeValueFn', {
          conversationId: chat,
          key: 'issue_type',
          value: billing,
        })
        await app.crash()
        await app.start(request)
        const run = await waitForRun(chat, live.id, ['done', 'interrupted'])
        expect.soft(run.state).toBe('done')
        expect(await runsFor(chat, live.id)).toHaveLength(1)
        expect.soft(await assignmentNotices(chat)).toHaveLength(1)
        expect((await conversationState(chat)).assignedTeam).toBe(team.id)
      } finally {
        await fnOk(api, 'deleteWorkflowFn', { id: draft.id })
      }
    } finally {
      await fakeAi.clear(marker)
      await visitor.dispose()
      await api.dispose()
    }
  })
}

test('an unfinished version can be restored while paused and completed before reactivation', async ({
  request,
  playwright,
  newTeammate,
  marker,
}) => {
  await app.start(request)
  const api = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    const { template, graph } = await issueRouting(marker)
    const draft = await fnOk<WorkflowDTO>(api, 'createWorkflowFn', template.payload)
    const id = draft.id
    try {
      const [first] = await versions(api, id)
      const saved = await fnOk<WorkflowDTO>(api, 'updateWorkflowFn', {
        id,
        graph,
        revision: revision(draft),
      })
      const [complete] = await versions(api, id)
      expect(complete.id).not.toBe(first.id)
      const live = await fnOk<WorkflowDTO>(api, 'setWorkflowStatusFn', {
        id,
        status: 'live',
        revision: revision(saved),
      })
      const restore = (versionId: string, target: WorkflowDTO) => ({
        workflowId: id,
        versionId,
        revision: revision(target),
      })
      const result = await callFn(api, 'restoreWorkflowVersionFn', restore(first.id, live))
      expect.soft(result.ok).toBe(false)
      const current = await readWorkflow(api, id)
      expect.soft(current.updatedAt).toBe(live.updatedAt)
      expect.soft(current.graph).toEqual(saved.graph)
      const paused = await fnOk<WorkflowDTO>(api, 'setWorkflowStatusFn', {
        id,
        status: 'paused',
        revision: revision(current),
      })
      const unfinished = await fnOk<WorkflowDTO>(
        api,
        'restoreWorkflowVersionFn',
        restore(first.id, paused)
      )
      expect(unfinished.graph).toEqual(draft.graph)
      expect(unfinished.status).toBe('paused')
      const resume = await callFn(api, 'setWorkflowStatusFn', {
        id,
        status: 'live',
        revision: revision(unfinished),
      })
      expect(resume.ok).toBe(false)
      expect((await readWorkflow(api, id)).status).toBe('paused')
      const restored = await fnOk<WorkflowDTO>(
        api,
        'restoreWorkflowVersionFn',
        restore(complete.id, unfinished)
      )
      const resumed = await fnOk<WorkflowDTO>(api, 'setWorkflowStatusFn', {
        id,
        status: 'live',
        revision: revision(restored),
      })
      expect(resumed.class).toBe(draft.class)
      expect(resumed.graph).toEqual(saved.graph)
    } finally {
      await fnOk(api, 'deleteWorkflowFn', { id })
    }
  } finally {
    await api.dispose()
  }
})
