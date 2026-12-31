/**
 * Related fixtures for the read matrix. Run only from seed.ts after checking
 * the temporary database name, ownership, server and process environment.
 */
import { createId, type PrincipalId } from '@quackback/ids'
import {
  db,
  sql,
  conversationMessages,
  user,
  principal,
  companies,
  workflows,
  connectors,
  macros,
  segments,
  roadmaps,
  statusComponents,
  statusIncidents,
  statusMaintenanceWindows,
  statusMonitorDowntimes,
  teams,
  roles,
  identityProvider,
  agentSkills,
  assistantDocuments,
  assistantSnippets,
  userAttributeDefinitions,
  conversationAttributeDefinitions,
  slaPolicies,
  postComments,
  posts,
  integrations,
  conversations,
  tickets,
  exportRuns,
} from '@/lib/server/db'
import { createApiKey } from '@/lib/server/domains/api-keys/api-key.service'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import { encryptSecrets } from '@/lib/server/integrations/encryption'
import { installationIdentity } from '@/lib/server/integrations/sync/identity'

export async function seedCatalog(author: PrincipalId, keyPrincipal: PrincipalId) {
  const ids: Record<string, string> = {}
  const idOf = async (request: PromiseLike<{ id: string }[]>) => (await request)[0]!.id
  const [post, another] = await db.select().from(posts).limit(2)
  ids.anotherPostId = another!.id
  const [ticket] = await db.select().from(tickets).limit(1)
  ids.postId = post!.id
  ids.statusId = post!.statusId!
  ids.ticketId = ticket!.id
  ids.ticketTypeId = ticket!.ticketTypeId!
  ids.principalId = author
  const person = createId('user')
  await db
    .insert(user)
    .values({ id: person, name: 'Reader', email: 'reader@example.test', emailVerified: true })
  ids.customerId = await idOf(
    db
      .insert(principal)
      .values({
        id: createId('principal'),
        type: 'user',
        userId: person,
        role: 'user',
        createdAt: new Date(),
      })
      .returning()
  )
  const [thread] = await db.select().from(conversations).limit(1)
  ids.conversationId = thread!.id
  ids.messageId = await idOf(
    db
      .insert(conversationMessages)
      .values({
        conversationId: thread!.id,
        senderType: 'agent',
        principalId: author,
        content: 'Sample support message',
      })
      .returning()
  )
  ids.commentId = await idOf(
    db
      .insert(postComments)
      .values({ postId: post!.id, principalId: author, content: 'Synthetic comment' })
      .returning()
  )
  ids.companyId = await idOf(db.insert(companies).values({ name: 'Sample company' }).returning())
  ids.roadmapId = await idOf(
    db.insert(roadmaps).values({ name: 'Sample map', slug: 'sample' }).returning()
  )
  ids.monitorId = await idOf(
    db.insert(statusComponents).values({ name: 'Sample host' }).returning()
  )
  ids.serviceId = ids.componentId = ids.monitorId
  ids.incidentId = await idOf(
    db
      .insert(statusIncidents)
      .values({ kind: 'incident', title: 'Sample incident', status: 'investigating' })
      .returning()
  )
  const [monitor] = await db.select().from(statusComponents).limit(1)
  ids.downtimeId = await idOf(
    db
      .insert(statusMonitorDowntimes)
      .values({ componentId: monitor!.id, startedAt: new Date() })
      .returning()
  )
  ids.windowId = await idOf(
    db
      .insert(statusMaintenanceWindows)
      .values({
        title: 'Scheduled',
        startsOn: '2030-03-02',
        startTime: '12:30',
        durationMinutes: 60,
        componentIds: [monitor!.id],
      })
      .returning()
  )
  ids.teamId = await idOf(db.insert(teams).values({ name: 'Customer care' }).returning())
  const [role] = await db
    .insert(roles)
    .values({ key: 'test_role', name: 'Test role', isSystem: false })
    .returning()
  ids.roleId = role!.id
  ids.keyId = (
    await createApiKey(
      { name: 'Test key', roleId: role!.id, kind: 'workspace', scopes: ['read:feedback'] },
      author,
      { role: 'admin', permissions: ALL_PERMISSIONS }
    )
  ).apiKey.id
  ids.macroId = await idOf(
    db.insert(macros).values({ name: 'Sample reply', body: 'I can help.' }).returning()
  )
  ids.policyId = await idOf(
    db
      .insert(slaPolicies)
      .values({ name: 'Sample policy', firstResponseTargetSecs: 1800 })
      .returning()
  )
  ids.workflowId = await idOf(
    db
      .insert(workflows)
      .values({
        name: 'New conversation',
        class: 'background',
        triggerType: 'conversation.created',
      })
      .returning()
  )
  ids.slug = 'sample'
  await db.insert(segments).values({ name: 'Sample group', slug: ids.slug, type: 'manual' })
  await db
    .insert(userAttributeDefinitions)
    .values({ key: 'region', label: 'Region', type: 'string' })
  await db.insert(conversationAttributeDefinitions).values({
    key: 'region',
    label: 'Region',
    fieldType: 'select',
    options: [{ id: 'north', label: 'North' }],
  })
  ids.identityProviderId = await idOf(
    db
      .insert(identityProvider)
      .values({
        registrationId: 'oidc_synthetic',
        clientId: 'example-client',
        label: 'Engineering',
      })
      .returning()
  )
  ids.snippetId = await idOf(
    db
      .insert(assistantSnippets)
      .values({ title: 'Sample snippet', content: 'Some information.' })
      .returning()
  )
  ids.documentId = await idOf(
    db
      .insert(assistantDocuments)
      .values({
        title: 'Sample policy',
        fileName: 'policy.pdf',
        mimeType: 'application/pdf',
        content: 'Example terms.',
      })
      .returning()
  )
  ids.skillId = await idOf(
    db
      .insert(agentSkills)
      .values({
        name: 'Sample',
        whenToUse: 'Shipping questions',
        instructions: 'Review the shipping policy.',
      })
      .returning()
  )
  ids.connectorId = await idOf(
    db
      .insert(connectors)
      .values({
        name: 'Catalog',
        slug: 'catalog',
        url: 'https://catalog.example.test/data',
        authMode: 'none',
        assignments: { agent: true, copilot: true },
      })
      .returning()
  )
  ids.exportId = await idOf(
    db
      .insert(exportRuns)
      .values({ fileName: 'sample.zip', status: 'failed', initiatedByPrincipalId: keyPrincipal })
      .returning()
  )
  const [integration] = await db
    .insert(integrations)
    .values({
      integrationType: 'github',
      status: 'active',
      connectedAt: new Date(),
      secrets: encryptSecrets({ accessToken: 'synthetic-only' }),
      config: { channelId: 'org/repo', workspaceName: 'test' },
    })
    .returning()
  ids.integrationId = integration!.id
  const [operation] = await db.execute(sql`insert into integration_sync_operations
 (operation_key,integration_id,installation,provider,direction,kind,source_type,source_id,destination,destination_key,state)
 values ('synthetic',${integration!.id},${installationIdentity(integration!)},'github','outbound','create','ticket',${ticket!.id},'{}','repo','failed')
 returning id`)
  ids.operationId = String(operation!.id)
  return ids
}
