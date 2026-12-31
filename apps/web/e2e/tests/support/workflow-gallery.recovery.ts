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
import { callFn, createSlaPolicy, fnOk, uuidOf } from '../../support/sla-csat'
import { createTeam } from '../../support/teammates'
import { waitForHydration, waitForToast } from '../../utils/helpers'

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

test('restoring a blank reason cannot replace the route for the first AI handoff', async ({
  request,
  playwright,
  newTeammate,
  marker,
}) => {
  const sql = supportDb()
  const key = 'assistant_escalation_reason'
  await clearAllPresence()
  await app.start(request)
  const api = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const visitor = await (await createCustomer(marker)).api(playwright)
  await fakeAi.script({ marker, status: 400 })
  try {
    await fnOk(api, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
    const template = WORKFLOW_TEMPLATES.find((t) => t.id === 'handoff-triage')!
    const graph = structuredClone(template.payload.graph)
    const team = await createTeam('Escalations ' + marker)
    const policy = await createSlaPolicy(api, {
      name: 'Urgent ' + marker,
      firstResponseTargetSecs: 3600,
      nextResponseTargetSecs: 3600,
      timeToCloseTargetSecs: 7200,
      timeToResolveTargetSecs: 10800,
    })
    try {
      const [sentiment] =
        await sql`SELECT options FROM conversation_attribute_definitions WHERE key='sentiment'`
      for (const node of graph.nodes) {
        if (node.type === 'action' && node.action.type === 'assign_team')
          node.action.teamId = team.id
        if (node.type === 'action' && node.action.type === 'apply_sla')
          node.action.policyId = policy.id
      }
      const branch = graph.nodes.find((n) => n.type === 'branch')!
      const reason = branch.branches.find((p) => p.key === 'platform_error')!.condition
      const mood = branch.branches.find((p) => p.key === 'frustrated')!.condition
      if (!('field' in reason && 'field' in mood)) throw new Error('Expected handoff conditions')
      mood.value = (sentiment.options as { id: string }[])[0].id
      const draft = await fnOk<WorkflowDTO>(api, 'createWorkflowFn', { ...template.payload, graph })
      try {
        // A workspace only creates the reason dropdown on its first handoff.
        // Another recovery case may already have triggered one in this database.
        const [prior] = await sql`UPDATE conversation_attribute_definitions
          SET key='before_' || replace(id::text,'-','') WHERE key=${key} RETURNING id`
        try {
          expect(
            await sql`SELECT id FROM conversation_attribute_definitions WHERE key=${key}`
          ).toHaveLength(0)
          const [unfinished] = await versions(api, draft.id)
          reason.value = 'system_error'
          const saved = await fnOk<WorkflowDTO>(api, 'updateWorkflowFn', {
            id: draft.id,
            graph,
            revision: revision(draft),
          })
          const live = await fnOk<WorkflowDTO>(api, 'setWorkflowStatusFn', {
            id: draft.id,
            status: 'live',
            revision: revision(saved),
          })
          const restore = await callFn(api, 'restoreWorkflowVersionFn', {
            workflowId: live.id,
            versionId: unfinished.id,
            revision: revision(live),
          })
          expect.soft(restore.ok).toBe(false)
          expect.soft(restore.code).toBe('WORKFLOW_OPTION_REQUIRED')
          expect.soft((await readWorkflow(api, live.id)).graph).toEqual(live.graph)
        } finally {
          if (prior)
            await sql`UPDATE conversation_attribute_definitions SET key=${key} WHERE id=${prior.id}`
        }
        const { conversationId: chat } = await customerSays(
          visitor,
          'Please find my bill. ' + marker
        )
        await pollFor(
          'the first handoff to finish dispatching',
          async () =>
            (
              await sql`SELECT 1 FROM job_queue WHERE queue='workflow-dispatch' AND status='succeeded'
            AND payload#>>'{event,type}'='assistant.handed_off'
            AND payload#>>'{event,data,conversationId}'=${chat}`
            )[0],
          { timeoutMs: 30000 }
        )
        expect.soft((await conversationState(chat)).assignedTeam).toBe(team.id)
        const [row] = await sql`SELECT priority FROM conversations WHERE id=${uuidOf(chat)}`
        expect.soft(row.priority).toBe('urgent')
        expect((await runsFor(chat, draft.id)).map((r) => r.state)).toEqual(['done'])
      } finally {
        await fnOk(api, 'deleteWorkflowFn', { id: draft.id })
      }
    } finally {
      await fnOk(api, 'archiveSlaPolicyFn', { id: policy.id })
    }
  } finally {
    await fakeAi.clear(marker)
    await visitor.dispose()
    await api.dispose()
  }
})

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

test('a version restored while paused warns on resume until setup is complete', async ({
  request,
  browser,
  playwright,
  newTeammate,
  marker,
}) => {
  await clearAllPresence()
  await app.start(request)
  const api = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  const visitor = await (await createCustomer(marker)).api(playwright)
  try {
    const { template, graph, team, billing } = await issueRouting(marker)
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
      const page = await browser.newPage({ storageState: await api.storageState() })
      const activate = page.getByRole('button', { name: 'Set live', exact: true })
      let restored: WorkflowDTO
      try {
        await page.goto('/admin/settings/workflows/' + id, { waitUntil: 'domcontentloaded' })
        await waitForHydration(activate)
        await activate.click()
        await page.getByRole('alertdialog').getByRole('button', { name: 'Set live' }).click()
        const warning = await waitForToast(page, 'Choose a team for each assignment.')
        await expect(warning).toContainText('Live')
        const active = await readWorkflow(api, id)
        expect(active.status).toBe('live')
        const pausedAgain = await fnOk<WorkflowDTO>(api, 'setWorkflowStatusFn', {
          id,
          status: 'paused',
          revision: revision(active),
        })
        restored = await fnOk<WorkflowDTO>(
          api,
          'restoreWorkflowVersionFn',
          restore(complete.id, pausedAgain)
        )
        await page.reload({ waitUntil: 'domcontentloaded' })
        await waitForHydration(activate)
      } finally {
        await page.close()
      }
      const resumed = await fnOk<WorkflowDTO>(api, 'setWorkflowStatusFn', {
        id,
        status: 'live',
        revision: revision(restored),
      })
      expect(resumed).not.toHaveProperty('resumeWarning')
      expect(resumed.class).toBe(draft.class)
      expect(resumed.graph).toEqual(saved.graph)

      await fnOk(api, 'updateWidgetAssistantDeploymentFn', { enabled: true, respond: true })
      await fakeAi.script({ marker, status: 400, holdAnswer: true })
      const { conversationId: chat } = await customerSays(
        visitor,
        'Please check my bill. ' + marker
      )
      await fakeAi.waitForHeldAnswer(marker)
      await fnOk(api, 'setConversationAttributeValueFn', {
        conversationId: chat,
        key: 'issue_type',
        value: billing,
      })
      await fakeAi.releaseAnswer(marker)
      await waitForRun(chat, id, 'done')
      expect((await conversationState(chat)).assignedTeam).toBe(team.id)
    } finally {
      await fnOk(api, 'deleteWorkflowFn', { id })
    }
  } finally {
    await fakeAi.clear(marker)
    await visitor.dispose()
    await api.dispose()
  }
})

test('the handoff template offers real choices before the first AI handoff', async ({
  request,
  browser,
  playwright,
  newTeammate,
}) => {
  await app.start(request, { pauseDispatch: true })
  const sql = supportDb()
  const key = 'assistant_escalation_reason'
  const api = await (await newTeammate({ roleKey: 'admin' })).api(playwright)
  try {
    const template = WORKFLOW_TEMPLATES.find((t) => t.id === 'handoff-triage')!
    const draft = await fnOk<WorkflowDTO>(api, 'createWorkflowFn', template.payload)
    try {
      const [prior] = await sql`UPDATE conversation_attribute_definitions
        SET key='before_' || replace(id::text,'-','') WHERE key=${key} RETURNING id`
      try {
        const page = await browser.newPage({ storageState: await api.storageState() })
        try {
          await page.goto('/admin/settings/workflows/' + draft.id, {
            waitUntil: 'domcontentloaded',
          })
          await waitForHydration(page.getByRole('button', { name: 'Workflow options' }))
          await page.locator('.wf-path').first().click()
          const rule = page.locator('.wf-path-editor > section').first()
          const field = rule.getByRole('combobox', { name: 'Choose a field' })
          await expect(field).toHaveText('Escalation reason')
          const choice = rule.getByRole('combobox').nth(2)
          await expect(choice).toHaveText('None')
          await choice.click()
          await expect(page.getByRole('option')).toHaveCount(9)
          expect((await readWorkflow(api, draft.id)).updatedAt).toBe(draft.updatedAt)
          await page.getByRole('option', { name: 'AI agent hit an error' }).click()
          await expect
            .poll(async () => {
              const saved = await readWorkflow(api, draft.id)
              const graph = validateGraph(saved.graph)
              if (!graph.ok) return
              const branch = graph.value.nodes.find((node) => node.type === 'branch')
              const condition = branch?.branches.find(
                (path) => path.key === 'platform_error'
              )?.condition
              return condition && 'field' in condition ? condition.value : undefined
            })
            .toBe('system_error')
          await page.reload({ waitUntil: 'domcontentloaded' })
          await waitForHydration(page.getByRole('button', { name: 'Workflow options' }))
          await page.locator('.wf-path').first().click()
          await expect(choice).toHaveText('AI agent hit an error')
          expect(
            await sql`SELECT id FROM conversation_attribute_definitions WHERE key=${key}`
          ).toHaveLength(0)
        } finally {
          await page.close()
        }
      } finally {
        if (prior)
          await sql`UPDATE conversation_attribute_definitions SET key=${key} WHERE id=${prior.id}`
      }
    } finally {
      await fnOk(api, 'deleteWorkflowFn', { id: draft.id })
    }
  } finally {
    await api.dispose()
  }
})
