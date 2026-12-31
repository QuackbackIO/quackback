/** Inbound delivery, the durable workflow consumer and the actual team
 * assignment share a transaction fixture. Stop only at external effects and
 * the queue boundary so we can simulate a delay, a retry or a failed enqueue. */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type ConversationId, type PrincipalId, type TeamId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy/types'
import { claimById, enqueueJob, failJob } from '@/lib/server/jobs/job-queue'
import type { WorkflowGraph } from '@/lib/shared/workflows/graph'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { SCOPED_PERMISSIONS } from '@/lib/server/__tests__/conversation-visibility-world'
import { mailSlugFor, withWorkspace } from '@/lib/server/__tests__/workspace-scope'
import {
  conversations,
  events,
  and,
  eq,
  principal,
  settings,
  teams,
  teamMembers,
  user,
  workflowRuns,
  workflows,
} from '@/lib/server/db'
import { createWorkflow, setWorkflowStatus, updateWorkflow } from '../../workflows/workflow.service'
import {
  runWorkflowDispatch,
  WORKFLOW_DISPATCH_QUEUE,
} from '../../workflows/workflow-dispatch-queue'
import {
  setInboundForwardingTarget,
  clearInboundForwarding,
} from '../../channel-accounts/channel-account.service'
import { ingestParsedEmail } from '../conversation.email-inbound.service'
import { inboundReplyToAddress } from '../conversation.email-channel'
import { parseInboundEmail } from '../conversation.email-inbound'
import { emitConversationCreated, emitMessageCreated } from '../conversation.webhooks'
import { assignTeam, restoreConversationFromSpam } from '../conversation.service'
import { routeConversation } from '../routing'
import { resumeWorkflowRun } from '../../workflows/workflow.engine'

vi.mock('@/lib/server/db', async (orig) => ({
  ...(await orig<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('../conversation.webhooks', async (orig) => ({
  ...(await orig<typeof import('../conversation.webhooks')>()),
  emitConversationCreated: vi.fn(async (_actor, _author, _thread, defer) => defer),
  emitMessageCreated: vi.fn(),
  emitConversationAssigned: vi.fn(),
  emitConversationStatusChanged: vi.fn(),
}))
vi.mock('../conversation.notify', () => ({ notifyVisitorMessage: vi.fn() }))
vi.mock('@/lib/server/realtime/conversation-channels', () => ({
  publishConversationEvent: vi.fn(),
  publishConversationMessage: vi.fn(),
  publishAgentConversationEvent: vi.fn(),
  publishConversationUpdate: vi.fn(),
}))
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBucket: vi.fn().mockResolvedValue({ count: 1 }),
  incrementBuckets: vi.fn().mockResolvedValue([1]),
  bucketRetryAfter: vi.fn().mockResolvedValue(60),
}))
vi.mock('../routing', async (orig) => ({
  ...(await orig<typeof import('../routing')>()),
  routeConversation: vi.fn().mockResolvedValue({ assignedPrincipalId: null }),
}))
const online = vi.hoisted(() => new Set<PrincipalId>())
vi.mock('@/lib/server/realtime/presence', async (orig) => ({
  ...(await orig<typeof import('@/lib/server/realtime/presence')>()),
  listOnlineAgentIds: async () => [...online],
  listAvailableAgentIds: async () => [...online],
}))

const WORKSPACE = 'live-t1'
const INBOX = `${mailSlugFor(WORKSPACE)}@tenaevexeo.resend.app`
const DOCS = 'docs@folio.example'
const STUDIO = 'studio@folio.example'
const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ address: conversations.inboundAddress }).from(conversations).limit(0)
  },
})
const asWorkspace = (fn: () => Promise<void>) => () => withWorkspace(WORKSPACE, fn)

async function setup(method: 'manual' | 'round_robin' = 'manual') {
  const [support] = await testDb.select().from(teams).where(eq(teams.isDefault, true))
  const [docs, studio] = await testDb
    .insert(teams)
    .values([
      { name: 'Docs', assignmentMethod: 'manual' },
      { name: 'Studio', assignmentMethod: method },
    ])
    .returning()
  const [agent] = await testDb
    .insert(user)
    .values({ id: createId('user'), name: 'Anna' })
    .returning()
  const [person] = await testDb
    .insert(principal)
    .values({
      id: createId('principal'),
      userId: agent.id,
      type: 'user',
      role: 'admin',
      createdAt: new Date(),
    })
    .returning()
  await testDb.insert(teamMembers).values({ teamId: studio.id, principalId: person.id })
  online.add(person.id)
  const actor: Actor = {
    principalId: person.id,
    role: 'admin',
    principalType: 'user',
    segmentIds: new Set(),
  }
  for (const address of [DOCS, STUDIO]) {
    await setInboundForwardingTarget({
      owningTeamId: support.id,
      forwardingTarget: address,
      previous: null,
    })
  }
  const graph: WorkflowGraph = {
    nodes: [
      { type: 'trigger', id: 'trigger' },
      {
        type: 'branch',
        id: 'address',
        branches: [
          {
            key: 'docs',
            condition: { field: 'conversation.inbound_address', op: 'eq', value: DOCS },
          },
          {
            key: 'studio',
            condition: { field: 'conversation.inbound_address', op: 'eq', value: STUDIO },
          },
          { key: 'otherwise', condition: {}, otherwise: true },
        ],
      },
      ...[docs, studio, support].map((team, i) => ({
        type: 'action' as const,
        id: 'a' + i,
        action: { type: 'assign_team' as const, teamId: team.id },
      })),
    ],
    edges: [
      { from: 'trigger', to: 'address' },
      ...['docs', 'studio', 'otherwise'].map((branch, i) => ({
        from: 'address',
        to: 'a' + i,
        branch,
      })),
    ],
  }
  const draft = await createWorkflow({
    name: 'Route support email',
    triggerType: 'conversation.created',
    triggerSettings: { channels: ['email'] },
    class: 'background',
    graph,
  })
  return { docs, studio, support, actor, graph, draft }
}

async function deliver(to: string, cc = '', quarantine = false) {
  const result = await ingestParsedEmail(
    parseInboundEmail({
      from: 'customer@acme.com',
      text: 'How do I share the document?',
      subject: 'Sharing',
      to,
      cc,
      headers: {
        'Message-ID': `<${crypto.randomUUID()}@acme.com>`,
        'Authentication-Results': `mx; dmarc=${quarantine ? 'fail' : 'pass'} (p=reject) header.from=acme.com`,
      },
    })
  )
  expect(result.status).toBe(quarantine ? 'quarantined' : 'ingested')
  if (result.status !== 'ingested' && result.status !== 'quarantined')
    throw new Error(result.status)
  return result.conversationId
}
async function thread(id: ConversationId) {
  const [row] = await testDb.select().from(conversations).where(eq(conversations.id, id))
  return row
}
async function dispatch(id: ConversationId) {
  const { visitorPrincipalId } = await thread(id)
  const event = {
    type: 'conversation.created',
    actor: { type: 'anonymous' },
    data: {
      conversation: { id, visitorPrincipalId },
      routeAfterWorkflows: true,
    },
  }
  const { jobId } = await enqueueJob({
    queue: WORKFLOW_DISPATCH_QUEUE,
    payload: { event },
    maxAttempts: 3,
    executor: testDb,
  })
  return runAttempt(jobId)
}

async function runAttempt(jobId: string) {
  const job = await claimById(jobId, 60_000)
  if (!job) throw new Error('Expected a runnable dispatch')
  await runWorkflowDispatch(job)
  return job
}

describe.skipIf(!fixture.available)('email address routing', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    online.clear()
    vi.stubEnv('BASE_URL', 'https://quackback.test')
    vi.stubEnv('EMAIL_INBOUND_DOMAIN', 'tenaevexeo.resend.app')
    vi.stubEnv('EMAIL_INBOUND_SIGNING_SECRET', 'whsec_dGVzdHNlY3JldA==')
    await fixture.begin()
    await testDb.insert(settings).values({ name: 'Folio', slug: WORKSPACE, createdAt: new Date() })
  })
  afterEach(async () => {
    await fixture.rollback()
    vi.unstubAllEnvs()
  })
  afterAll(fixture.close)

  it(
    'routes the first configured To before any Cc, including display names and case',
    asWorkspace(async () => {
      const { studio, draft } = await setup()
      await setWorkflowStatus(draft.id, 'live')
      const id = await deliver(
        'Elsewhere <other@outside.example>, "Studio, Team" <STUDIO@folio.example>, ' + DOCS,
        DOCS
      )
      expect(await thread(id)).toMatchObject({ inboundAddress: STUDIO, assignedTeamId: null })
      expect(emitConversationCreated).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ id }),
        true
      )
      expect(routeConversation).not.toHaveBeenCalled()
      await dispatch(id)
      expect(await thread(id)).toMatchObject({
        inboundAddress: STUDIO,
        assignedTeamId: studio.id,
        assignedAgentPrincipalId: null,
      })
      expect(routeConversation).not.toHaveBeenCalled()
    })
  )

  it(
    'keeps the original recipient and team on a signed reply copied to another product',
    asWorkspace(async () => {
      const { docs, draft } = await setup()
      await setWorkflowStatus(draft.id, 'live')
      const id = await deliver(DOCS)
      await dispatch(id)
      const replyTo = inboundReplyToAddress(id, mailSlugFor(WORKSPACE))
      expect(replyTo).toBeTruthy()
      const reply = await deliver(replyTo!, STUDIO)
      expect(reply).toBe(id)
      expect(await thread(id)).toMatchObject({ assignedTeamId: docs.id, inboundAddress: DOCS })
      expect(emitConversationCreated).toHaveBeenCalledTimes(1)
      // Cold intake emits after commit. The signed reply goes through
      // the visitor send transaction and its own durable event.
      expect(emitMessageCreated).toHaveBeenCalledTimes(1)
      const replies = await testDb
        .select({ payload: events.payload })
        .from(events)
        .where(and(eq(events.entityId, id), eq(events.type, 'message.created')))
      expect(replies).toMatchObject([
        {
          payload: {
            isFirstMessage: false,
            message: { senderType: 'visitor', conversationId: id },
          },
        },
      ])
      expect(routeConversation).not.toHaveBeenCalled()
    })
  )

  it(
    'uses Cc ahead of the delivery envelope and distributes to a team member',
    asWorkspace(async () => {
      const { studio, actor, draft } = await setup('round_robin')
      await setWorkflowStatus(draft.id, 'live')
      const id = await deliver(INBOX, 'Studio <' + STUDIO + '>, ' + DOCS)
      await dispatch(id)
      expect(await thread(id)).toMatchObject({
        inboundAddress: STUDIO,
        assignedTeamId: studio.id,
        assignedAgentPrincipalId: actor.principalId,
      })
      expect(routeConversation).not.toHaveBeenCalled()
    })
  )

  it(
    'uses Otherwise for the platform inbox and respects a manual move on retry',
    asWorkspace(async () => {
      const { support, docs, draft, actor } = await setup()
      await setWorkflowStatus(draft.id, 'live')
      const id = await deliver(INBOX, 'other@outside.example')
      const job = await dispatch(id)
      expect(await thread(id)).toMatchObject({ inboundAddress: INBOX, assignedTeamId: support.id })
      expect(await failJob(job, 'Missing acknowledgement', { backoffMs: 0 })).toBe('retrying')
      await assignTeam(id, docs.id, actor)
      const retry = await runAttempt(job.jobId)
      expect(retry.attempts).toBe(2)
      expect(retry.leaseToken).not.toBe(job.leaseToken)
      expect(await thread(id)).toMatchObject({ inboundAddress: INBOX, assignedTeamId: docs.id })
      expect(routeConversation).not.toHaveBeenCalled()
    })
  )

  async function parkBeforeRoute() {
    const fixture = await setup()
    const routes = fixture.graph.nodes.filter((node) => node.type !== 'trigger')
    const waiting = await createWorkflow({
      name: 'Ask, then route',
      triggerType: 'conversation.created',
      triggerSettings: { channels: ['email'] },
      class: 'background',
      graph: {
        nodes: [
          { type: 'trigger', id: 'trigger' },
          { type: 'wait', id: 'wait', seconds: 60 },
          ...routes,
        ],
        edges: [
          { from: 'trigger', to: 'wait' },
          { from: 'wait', to: 'address' },
          ...fixture.graph.edges.filter((edge) => edge.from !== 'trigger'),
        ],
      },
    })
    await setWorkflowStatus(waiting.id, 'live')
    const id = await deliver(DOCS)
    // The run parks, so the fallback routes the conversation to an agent.
    vi.mocked(routeConversation).mockResolvedValueOnce({
      assignedPrincipalId: fixture.actor.principalId,
    } as Awaited<ReturnType<typeof routeConversation>>)
    await dispatch(id)
    const [run] = await testDb
      .select()
      .from(workflowRuns)
      .where(eq(workflowRuns.conversationId, id))
    expect(run.state).toBe('waiting')
    expect(await thread(id)).toMatchObject({
      assignedTeamId: null,
      assignedAgentPrincipalId: fixture.actor.principalId,
    })
    return { ...fixture, id, run }
  }

  it(
    'applies a team assignment reached after a wait, even once the fallback has assigned someone',
    asWorkspace(async () => {
      const { docs, actor, id, run } = await parkBeforeRoute()
      await resumeWorkflowRun(run.id, { expectedWaitSeq: 1 })
      expect(await thread(id)).toMatchObject({
        assignedTeamId: docs.id,
        assignedAgentPrincipalId: actor.principalId,
      })
    })
  )

  it(
    'keeps a team a teammate chose while the routing rule waited',
    asWorkspace(async () => {
      const { studio, actor, id, run } = await parkBeforeRoute()
      await assignTeam(id, studio.id, actor)
      await resumeWorkflowRun(run.id, { expectedWaitSeq: 1 })
      expect(await thread(id)).toMatchObject({ assignedTeamId: studio.id })
    })
  )

  it(
    'keeps immediate routing for drafts and a failed outbox, falls back when paused in flight',
    asWorkspace(async () => {
      const { draft } = await setup()
      await deliver(DOCS)
      expect(routeConversation).toHaveBeenCalledTimes(1)
      await setWorkflowStatus(draft.id, 'live')
      vi.mocked(emitConversationCreated).mockResolvedValueOnce(false)
      await deliver(DOCS)
      expect(routeConversation).toHaveBeenCalledTimes(2)
      const id = await deliver(DOCS)
      expect(routeConversation).toHaveBeenCalledTimes(2)
      await setWorkflowStatus(draft.id, 'paused')
      await dispatch(id)
      expect(routeConversation).toHaveBeenCalledTimes(3)
    })
  )

  it(
    'does not return another team’s details to a scoped teammate who released an email',
    asWorkspace(async () => {
      const { actor, docs, draft } = await setup()
      const teammate: Actor = {
        ...actor,
        role: 'member',
        permissions: new Set(SCOPED_PERMISSIONS),
      }
      await setWorkflowStatus(draft.id, 'live')
      const id = await deliver(DOCS, '', true)
      const restored = await restoreConversationFromSpam(id, teammate)
      expect(restored).toMatchObject({ status: 'open', assignedTeamId: null })
      expect(await thread(id)).toMatchObject({ assignedTeamId: docs.id })
      await expect(restoreConversationFromSpam(id, teammate)).rejects.toMatchObject({
        code: 'CONVERSATION_NOT_FOUND',
      })
    })
  )

  it(
    'holds spam, then runs only team routing on first release',
    asWorkspace(async () => {
      const { actor, studio, draft, graph } = await setup()
      await setWorkflowStatus(draft.id, 'live')
      const unsafe = await createWorkflow({
        name: 'Other actions',
        triggerType: 'conversation.created',
        class: 'background',
        graph: {
          ...graph,
          nodes: [
            ...graph.nodes,
            { type: 'action', id: 'extra', action: { type: 'set_priority', priority: 'urgent' } },
          ],
        },
      })
      await setWorkflowStatus(unsafe.id, 'live')
      const id = await deliver(STUDIO, '', true)
      expect(await thread(id)).toMatchObject({
        inboundRoutingHeld: true,
        assignedTeamId: null,
        endReason: 'spam',
      })
      expect(emitConversationCreated).not.toHaveBeenCalled()
      expect(emitMessageCreated).not.toHaveBeenCalled()
      expect(routeConversation).not.toHaveBeenCalled()
      await restoreConversationFromSpam(id, actor)
      expect(await thread(id)).toMatchObject({
        inboundRoutingHeld: false,
        assignedTeamId: studio.id,
        status: 'open',
      })
      const runs = await testDb
        .select()
        .from(workflowRuns)
        .where(eq(workflowRuns.conversationId, id))
      expect(runs.map((r) => r.workflowId)).toEqual([draft.id])
      await expect(restoreConversationFromSpam(id, actor)).rejects.toThrow()
      expect(emitConversationCreated).not.toHaveBeenCalled()
      expect(emitMessageCreated).not.toHaveBeenCalled()
    })
  )

  it(
    'keeps incomplete drafts editable but rejects stale or ambiguous routes on publish and live edit',
    asWorkspace(async () => {
      const { draft, graph, support } = await setup()
      const branch = graph.nodes[1]
      if (branch.type !== 'branch') throw new Error('Missing branch')
      const invalid = structuredClone(graph)
      invalid.nodes[1] = {
        ...branch,
        branches: [branch.branches[0], { key: 'studio', condition: branch.branches[0].condition }],
      }
      await updateWorkflow(draft.id, { graph: invalid })
      await expect(setWorkflowStatus(draft.id, 'live')).rejects.toMatchObject({
        code: 'DUPLICATE_INBOUND_ADDRESS',
      })
      invalid.nodes[1] = branch
      invalid.nodes[2] = {
        id: 'a0',
        type: 'action',
        action: { type: 'assign_team', teamId: 'needs-setup-team' as TeamId },
      }
      await updateWorkflow(draft.id, { graph: invalid })
      await expect(setWorkflowStatus(draft.id, 'live')).rejects.toMatchObject({
        code: 'INVALID_ROUTING_TEAM',
      })
      await updateWorkflow(draft.id, { graph })
      await setWorkflowStatus(draft.id, 'live')
      await expect(updateWorkflow(draft.id, { graph: invalid })).rejects.toMatchObject({
        code: 'INVALID_ROUTING_TEAM',
      })
      const [row] = await testDb.select().from(workflows).where(eq(workflows.id, draft.id))
      expect(row.graph).toEqual(graph)
      await setWorkflowStatus(draft.id, 'paused')
      await clearInboundForwarding(support.id, DOCS)
      await expect(setWorkflowStatus(draft.id, 'live')).rejects.toMatchObject({
        code: 'INVALID_INBOUND_ADDRESS',
      })
    })
  )
})
