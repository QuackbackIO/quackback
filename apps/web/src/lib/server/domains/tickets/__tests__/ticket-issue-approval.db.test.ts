import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createId } from '@quackback/ids'
import {
  fixture,
  seedActor,
  seedSettings,
  seedDefaultStatus,
  seedGitHubIntegration,
  makeTicket,
  suffix,
} from './ticket-issue-fixture'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, integrations, principal, tickets, integrationSyncOperations } from '@/lib/server/db'
import { createIssueForTicket } from '../ticket-external-links.service'
import type { Actor } from '@/lib/server/policy/types'
import { runIntegrationSync } from '@/lib/server/integrations/sync/worker'
import { syncTestJob } from '@/lib/server/integrations/sync/__tests__/job'
describe.skipIf(!fixture.available)('Reviewed issue jobs from personal keys', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  async function prepare(message: 'include' | 'omit', paired = false) {
    await seedSettings()
    await seedDefaultStatus()
    const integration = await seedGitHubIntegration({})
    await testDb
      .update(integrations)
      .set({ secrets: 'encrypted-blob' })
      .where(eq(integrations.id, integration.id))
    const admin = await seedActor(),
      ticketId = await makeTicket(admin)
    const { conversationMessages, roles, rolePermissions, permissions, principalRoleAssignments } =
      await import('@/lib/server/db')
    const who = await seedActor()
    const id = who.principalId!
    await testDb.update(principal).set({ role: 'member' }).where(eq(principal.id, id))
    const role = createId('role')
    await testDb
      .insert(roles)
      .values({ id: role, key: 'assignee_' + suffix(), name: role, isSystem: false })
    const grants = [
      'ticket.view',
      'ticket.assign',
      ...(paired ? ['conversation.view' as const] : []),
    ] as const
    for (const key of grants) {
      const [p] = await testDb.select().from(permissions).where(eq(permissions.key, key))
      await testDb.insert(rolePermissions).values({ roleId: role, permissionId: p.id })
    }
    await testDb.insert(principalRoleAssignments).values({ principalId: id, roleId: role })
    await testDb.update(tickets).set({ assigneePrincipalId: id }).where(eq(tickets.id, ticketId))
    const pair = createId('conversation')
    if (paired) {
      const { conversations, ticketConversations } = await import('@/lib/server/db')
      await testDb.insert(conversations).values({
        id: pair,
        visitorPrincipalId: admin.principalId!,
        assignedAgentPrincipalId: id,
        channel: 'messenger',
      })
      await testDb
        .insert(ticketConversations)
        .values({ ticketId, conversationId: pair, ticketType: 'customer' })
    }
    await testDb.insert(conversationMessages).values([
      { ticketId, principalId: id, senderType: 'agent', isInternal: true, content: 'Team only' },
      {
        ...(paired ? { conversationId: pair } : { ticketId }),
        principalId: id,
        senderType: 'visitor',
        isInternal: false,
        content: 'Customer text',
      },
    ])
    const { keyInitiator } = await import('../../api-keys/continued-authority')
    const { createApiKey } = await import('../../api-keys/api-key.service')
    const { reviewIssue } = await import('../issue-review')
    const { apiKey } = await createApiKey(
      { name: 'Agent', scopes: ['write:chat', 'write:account'] },
      id
    )
    const actor: Actor = {
      principalId: apiKey.principalId,
      scopePrincipalId: id,
      role: 'member',
      principalType: 'service',
      segmentIds: new Set(),
      apiKeyScopes: apiKey.scopes,
      permissions: new Set(grants),
    }
    const preview = await reviewIssue(ticketId, integration, message, actor)
    const approval = { who: keyInitiator(apiKey), message, revision: preview.revision }
    return { ticketId, preview, apiKey, id, integration, role, approval, actor, pair }
  }
  async function queued(message: 'include' | 'omit', paired = false) {
    const ctx = await prepare(message, paired)
    const queued = await createIssueForTicket(ctx.ticketId, 'github', ctx.actor, ctx.approval)
    const [operation] = await testDb
      .select()
      .from(integrationSyncOperations)
      .where(eq(integrationSyncOperations.id, queued.operationId))
    return {
      ...ctx,
      operation: operation!,
      run: async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
          async () =>
            new Response(
              JSON.stringify({
                number: 77,
                html_url: 'https://github.com/acme/widgets/issues/77',
              }),
              { status: 201, headers: { 'Content-Type': 'application/json' } }
            )
        )
        try {
          await runIntegrationSync(syncTestJob(queued.operationId))
          const op = await testDb.query.integrationSyncOperations.findFirst({
            where: eq(integrationSyncOperations.id, queued.operationId),
          })
          return {
            op,
            messages: fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body))),
          }
        } finally {
          fetchSpy.mockRestore()
        }
      },
    }
  }
  it('checks the selected conversation separately from the ticket', async () => {
    const { reviewIssue } = await import('../issue-review')
    const { ticketId, integration, actor, pair, preview } = await prepare('include', true)
    expect(preview.bodyMarkdown).toContain('Customer text')
    expect(preview.bodyMarkdown).not.toContain('Team only')
    const ticketOnly: Actor = { ...actor, permissions: new Set(['ticket.view', 'ticket.assign']) }
    await expect(reviewIssue(ticketId, integration, 'include', ticketOnly)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    const { conversations } = await import('@/lib/server/db')
    await testDb
      .update(conversations)
      .set({ assignedAgentPrincipalId: (await seedActor()).principalId! })
      .where(eq(conversations.id, pair))
    await expect(reviewIssue(ticketId, integration, 'include', actor)).rejects.toMatchObject({
      code: 'CONVERSATION_NOT_FOUND',
    })
    const summary = await reviewIssue(ticketId, integration, 'omit', ticketOnly)
    expect(summary.bodyMarkdown).not.toContain('Customer text')
  })

  it('cancels dispatch if a linked conversation moved after approval', async () => {
    const ctx = await queued('include', true)
    const { conversations } = await import('@/lib/server/db')
    await testDb
      .update(conversations)
      .set({ assignedAgentPrincipalId: (await seedActor()).principalId! })
      .where(eq(conversations.id, ctx.pair))
    const result = await ctx.run()
    expect(result.messages).toEqual([])
    expect(result.op).toMatchObject({ state: 'cancelled', errorCode: 'source_unavailable' })
  })
  it('always checks visibility of the ticket, even with no attached message', async () => {
    const { reviewIssue } = await import('../issue-review')
    const { ticketId, integration, actor } = await prepare('omit')
    await testDb
      .update(tickets)
      .set({ assigneePrincipalId: (await seedActor()).principalId! })
      .where(eq(tickets.id, ticketId))
    await expect(reviewIssue(ticketId, integration, 'omit', actor)).rejects.toMatchObject({
      code: 'TICKET_NOT_FOUND',
    })
  })
  it('binds the review to the repository as well as the installation', async () => {
    const { checkIssueApproval } = await import('../issue-review')
    const { ticketId, integration, approval, actor } = await prepare('omit')
    const moved = { ...integration, config: { ...integration.config, channelId: 'acme/elsewhere' } }
    await expect(checkIssueApproval(ticketId, moved, approval, actor)).rejects.toMatchObject({
      code: 'STALE_REVIEW',
    })
  })
  it('does not queue on a different approval or an edited ticket', async () => {
    const { ticketId, actor, approval } = await prepare('include')
    const other = {
      ...approval,
      who: { ...approval.who, principalId: (await seedActor()).principalId! },
    }
    await expect(createIssueForTicket(ticketId, 'github', actor, other)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await testDb
      .update(tickets)
      .set({ title: 'Edited after review' })
      .where(eq(tickets.id, ticketId))
    await expect(createIssueForTicket(ticketId, 'github', actor, approval)).rejects.toMatchObject({
      code: 'STALE_REVIEW',
    })
    expect(
      await testDb.select({ id: integrationSyncOperations.id }).from(integrationSyncOperations)
    ).toEqual([])
  })
  it('rejects a ticket approval attached to a different source before reading the ticket', async () => {
    const { executeManualCreate } = await import('@/lib/server/integrations/sync/manual-create')
    const review = await import('../issue-review')
    const { operation, integration, approval } = await queued('omit')
    const read = vi.spyOn(review, 'approvedIssueData').mockResolvedValue(null)
    try {
      expect(
        await executeManualCreate(
          { operation: { ...operation, sourceType: 'conversation' }, token: 'test-claim' },
          integration,
          { approval }
        )
      ).toEqual({ state: 'cancelled' })
      expect(read).not.toHaveBeenCalled()
    } finally {
      read.mockRestore()
    }
  })

  it('requires a delegated key and the original requester when collecting the reviewed content', async () => {
    const { approvedIssueData } = await import('../issue-review')
    const { operation, integration, approval, id, preview } = await queued('omit')
    expect(await approvedIssueData(operation, integration, approval)).toMatchObject({
      title: preview.title,
    })
    expect(
      await approvedIssueData(operation, integration, { ...approval, who: { principalId: id } })
    ).toBeNull()
    const other = { ...operation, requestedBy: (await seedActor()).principalId! }
    expect(await approvedIssueData(other, integration, approval)).toBeNull()
  })
  it.each(['write:account', 'write:chat'])(
    'requires %s again before handing data to a worker',
    async (missing) => {
      const { approvedIssueData } = await import('../issue-review')
      const { apiKey, operation, integration, approval } = await queued('omit')
      const { apiKeys } = await import('@/lib/server/db')
      const scopes = ['write:account', 'write:chat'].filter((s) => s !== missing)
      await testDb
        .update(apiKeys)
        .set({ scopes: JSON.stringify(scopes) })
        .where(eq(apiKeys.id, apiKey.id))
      expect(await approvedIssueData(operation, integration, approval)).toBeNull()
    }
  )
  it.each(['ticket.view', 'ticket.assign'])(
    'requires the reviewer to retain %s',
    async (missing) => {
      const { approvedIssueData } = await import('../issue-review')
      const { role, operation, integration, approval } = await queued('omit')
      const { and, permissions, rolePermissions } = await import('@/lib/server/db')
      const [removed] = await testDb.select().from(permissions).where(eq(permissions.key, missing))
      await testDb
        .delete(rolePermissions)
        .where(and(eq(rolePermissions.roleId, role), eq(rolePermissions.permissionId, removed!.id)))
      expect(await approvedIssueData(operation, integration, approval)).toBeNull()
    }
  )
  it.each(['omit', 'include'] as const)(
    'delivers exactly the approved message choice (%s) once',
    async (choice) => {
      const { preview, run } = await queued(choice)
      const { op, messages } = await run()
      expect(op?.state).toBe('succeeded')
      expect(messages).toMatchObject([{ body: preview.bodyMarkdown, title: preview.title }])
      expect(preview.bodyMarkdown.includes('Customer text')).toBe(choice === 'include')
      expect(preview.bodyMarkdown).not.toContain('Team only')
      expect((await run()).messages).toHaveLength(0)
    }
  )
  it.each(['revoked', 'rotated', 'reassigned', 'role', 'title', 'message', 'destination'] as const)(
    'does not dispatch if %s changed after approval',
    async (change) => {
      const ctx = await queued('include')
      const { apiKeys, conversationMessages, rolePermissions } = await import('@/lib/server/db')
      switch (change) {
        case 'revoked':
          await testDb
            .update(apiKeys)
            .set({ revokedAt: new Date() })
            .where(eq(apiKeys.id, ctx.apiKey.id))
          break
        case 'rotated':
          await testDb
            .update(apiKeys)
            .set({ keyPrefix: 'renewed' })
            .where(eq(apiKeys.id, ctx.apiKey.id))
          break
        case 'reassigned':
          await testDb
            .update(tickets)
            .set({ assigneePrincipalId: null })
            .where(eq(tickets.id, ctx.ticketId))
          break
        case 'role':
          await testDb.delete(rolePermissions).where(eq(rolePermissions.roleId, ctx.role))
          break
        case 'title':
          await testDb.update(tickets).set({ title: 'Edited' }).where(eq(tickets.id, ctx.ticketId))
          break
        case 'message':
          await testDb
            .update(conversationMessages)
            .set({ content: 'Edited' })
            .where(eq(conversationMessages.ticketId, ctx.ticketId))
          break
        case 'destination':
          await testDb
            .update(integrations)
            .set({ config: { channelId: 'elsewhere/project' } })
            .where(eq(integrations.id, ctx.integration.id))
          break
      }
      const { op, messages } = await ctx.run()
      expect(messages).toEqual([])
      expect(op?.state).toBe('cancelled')
    }
  )
})
