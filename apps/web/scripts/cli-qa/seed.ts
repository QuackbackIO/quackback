/**
 * Private child of the local CLI exercise. Its parent reads the last line
 * from a pipe. Keys exist only in these disposable databases and memory.
 */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createId } from '@quackback/ids'
import {
  db,
  eq,
  sql,
  user,
  principal,
  invitation,
  settings,
  boards,
  integrations,
  assistantWebsites,
  assistantWebSources,
  connectors,
  postStatuses,
  postTags,
  posts,
  mergeSuggestions,
  teams,
  emailSendingDomains,
  statusComponents,
  postTagAssignments,
  inAppNotifications,
  postComments,
  conversationMessages,
  tickets,
  ticketConversations,
  statusSubscriptionRequests,
  statusSubscriptions,
  changelogSubscriptions,
  conversations,
  ticketStatuses,
  ticketTypes,
  helpCenterCategories,
  helpCenterArticles,
  helpCenterArticleTranslations,
  changelogEntries,
  changelogEntryTranslations,
  roles,
  permissions,
  rolePermissions,
  principalRoleAssignments,
} from '@/lib/server/db'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import { DEFAULT_BOARD_ACCESS } from '@/lib/shared/db-types'
import { PERSONAL_KEY_SCOPES } from '@/lib/shared/api-key-scopes'
import { createApiKey, revokeApiKey } from '@/lib/server/domains/api-keys/api-key.service'
import { requireTestDatabaseUrl } from '@/lib/server/__tests__/test-database'

const name = process.argv[2]!
const test = requireTestDatabaseUrl()
const target = new URL(test)
if (
  !/^[a-z]+$/.test(name) ||
  test !== process.env.DATABASE_URL ||
  !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
  !/^\/qb_cli_test_[a-f0-9]{12}_[a-z]+$/.test(target.pathname) ||
  !target.pathname.endsWith('_' + name) ||
  target.search ||
  process.env.QB_CLI_FIXTURE !== 'created-by-runner' ||
  process.stdout.isTTY
)
  throw Error('Run this fixture through cli:test:workspaces.')
const [connection] = await db.execute(sql`select current_database() as name`)
if (name === 'opexports' && process.argv[3] === 'process-archive') {
  if (
    connection?.name !== target.pathname.slice(1) ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.S3_ENDPOINT ?? '') ||
    process.env.S3_BUCKET !== 'qa-local' ||
    (await db.query.settings.findFirst())?.slug !== 'cli-opexports'
  )
    throw Error('Expected the dedicated local export fixture')
  const { claimJobs, completeJob } = await import('@/lib/server/jobs/job-queue')
  const { runWorkspaceExport, EXPORT_QUEUE } =
    await import('@/lib/server/domains/export/export-queue')
  const [job] = await claimJobs({ specs: [{ queue: EXPORT_QUEUE, limit: 1, leaseMs: 60000 }] })
  if (!job) throw Error('No workspace export job')
  await runWorkspaceExport(job)
  if (!(await completeJob(job))) throw Error('Lost workspace export lease')
  process.exit(0)
}
if (name === 'opsupport' && ['team-alerts', 'inbound-ack'].includes(process.argv[3] ?? '')) {
  if (
    connection?.name !== target.pathname.slice(1) ||
    process.env.EMAIL_SMTP_HOST !== '127.0.0.1' ||
    !/^\d{1,5}$/.test(process.env.EMAIL_SMTP_PORT ?? '') ||
    process.env.EMAIL_FROM !== 'workspace@example.test' ||
    (await db.query.settings.findFirst())?.slug !== 'cli-opsupport'
  )
    throw Error('Expected the dedicated local support fixture')
  if (process.argv[3] === 'inbound-ack') {
    const { inboundAcknowledgements } = await import('./stress/inbound-ack')
    const outcomes = await inboundAcknowledgements(process.argv[4])
    console.log('CLI_TEST_ACK ' + JSON.stringify(outcomes))
    process.exit(0)
  }
  const { teamAlerts } = await import('./stress/team')
  await teamAlerts(Number(process.argv[4]), Number(process.argv[5]), process.argv[6] === 'retry')
  process.exit(0)
}
if (connection?.name !== target.pathname.slice(1) || (await db.query.settings.findFirst()))
  throw Error('Expected the empty, dedicated test database.')

const workspaceId = createId('workspace')
const authorId = createId('principal')
const userId = createId('user')
const now = new Date()
const full = name !== 'blank'
const forCatalog = name.startsWith('gateread')
const locale = name === 'german' ? 'de' : 'en'
await db.insert(user).values({
  id: userId,
  name: 'Editor ' + name,
  email: name + '@example.test',
  emailVerified: true,
})
await db.insert(principal).values({
  id: authorId,
  userId,
  displayName: 'Editor ' + name,
  role: 'admin',
  type: 'user',
  createdAt: now,
})
await db.insert(settings).values({
  id: workspaceId,
  slug: 'cli-' + name,
  name: 'QA ' + name,
  createdAt: now,
  brandingConfig: '{}',
  widgetConfig: '{}',
  metadata: '{}',
  portalConfig: '{}',
  ...(process.env.QB_CLI_PAIRING_MAIL === 'loopback' && ['cloudfree', 'selfbilling'].includes(name)
    ? {
        authConfig: JSON.stringify({ oauth: { magicLink: true } }),
        setupState: JSON.stringify(
          (await import('@/lib/server/setup-state')).finishIdentityOnboarding(
            (await import('@/lib/server/db')).DEFAULT_SETUP_STATE,
            'customer_support'
          )
        ),
      }
    : {}),
  languageConfig: JSON.stringify({
    mainLanguage: locale,
    translateChangelog: name === 'languages' || forCatalog,
  }),
  helpCenterConfig: JSON.stringify({
    locales: {
      default: locale,
      additional: forCatalog || ['languages', 'oppublish'].includes(name) ? ['fr'] : [],
      open: forCatalog || ['languages', 'oppublish'].includes(name) ? ['fr'] : [],
    },
  }),
  featureFlags: JSON.stringify({
    helpCenter: name !== 'disabled',
    ...(forCatalog ? { supportInbox: true, supportTickets: true, statusPage: true } : {}),
    feedback: true,
    changelog: true,
  }),
})
const keys: Record<string, string> = {}
if (name === 'opinbox' || name === 'opfields' || name === 'oplinks') {
  for (const [label, allowed] of Object.entries({
    conversations: ['conversation.view'],
    tickets: ['ticket.view'],
    shared: ['conversation.view', 'conversation.manage_views', 'post.view_private', 'post.edit'],
    narrowed:
      name === 'oplinks'
        ? ['conversation.view', 'conversation.reply', 'status_page.publish']
        : ['conversation.view', 'ticket.view', 'ticket.set_status', 'conversation.set_attributes'],
  })) {
    const role = createId('role')
    await db
      .insert(roles)
      .values({ id: role, key: 'synthetic_' + label, name: label, isSystem: false })
    for (const permission of allowed) {
      const [grant] = await db
        .select({ id: permissions.id })
        .from(permissions)
        .where(eq(permissions.key, permission))
      await db.insert(rolePermissions).values({ roleId: role, permissionId: grant!.id })
    }
    if (label === 'narrowed') {
      const person = createId('user')
      const teammate = createId('principal')
      await db.insert(user).values({
        id: person,
        name: 'My queues',
        email: 'assigned@example.test',
        emailVerified: true,
      })
      await db
        .insert(principal)
        .values({ id: teammate, userId: person, role: 'member', type: 'user', createdAt: now })
      await db.insert(principalRoleAssignments).values({ principalId: teammate, roleId: role })
      keys.narrowed = (
        await createApiKey(
          {
            name: 'My team queues',
            scopes:
              name === 'oplinks'
                ? ['write:feedback', 'write:account', 'write:chat']
                : [name === 'opfields' ? 'write:chat' : 'read:chat'],
          },
          teammate
        )
      ).plainTextKey
    } else {
      keys[label] = (
        await createApiKey(
          {
            name: label,
            kind: 'workspace',
            roleId: role,
            scopes: label === 'shared' ? ['write:chat', 'write:feedback'] : ['read:chat'],
          },
          authorId,
          { role: 'admin', permissions: ALL_PERMISSIONS }
        )
      ).plainTextKey
    }
  }
}
if (name === 'oplinks') {
  keys.links = (
    await createApiKey(
      { name: 'Incident replies', scopes: ['write:feedback', 'write:account', 'write:chat'] },
      authorId
    )
  ).plainTextKey
  keys.linksRead = (
    await createApiKey({ name: 'Incident reads', scopes: ['read:feedback', 'read:chat'] }, authorId)
  ).plainTextKey
}
if (
  name === 'opsubscribers' ||
  name === 'opchoices' ||
  name === 'opmonitors' ||
  name === 'oplinks'
) {
  keys.account = (
    await createApiKey({ name: 'Account', scopes: ['write:account'] }, authorId)
  ).plainTextKey
  keys.statusWrite = (
    await createApiKey({ name: 'Status', scopes: ['write:feedback'] }, authorId)
  ).plainTextKey
  keys.changelogWrite = (
    await createApiKey({ name: 'Changelog', scopes: ['write:changelog'] }, authorId)
  ).plainTextKey
  const role = createId('role')
  await db
    .insert(roles)
    .values({ id: role, key: 'synthetic_publisher', name: 'Publisher', isSystem: false })
  const [grant] = await db
    .select({ id: permissions.id })
    .from(permissions)
    .where(eq(permissions.key, 'status_page.publish'))
  await db.insert(rolePermissions).values({ roleId: role, permissionId: grant!.id })
  keys.publisher = (
    await createApiKey(
      { name: 'Publisher', kind: 'workspace', roleId: role, scopes: ['write:feedback'] },
      authorId,
      { role: 'admin', permissions: ALL_PERMISSIONS }
    )
  ).plainTextKey
}
if (name === 'opwebsources') {
  const { recordWebsiteDrop } = await import('@/lib/server/domains/assistant/website-drop-notices')
  const host = 'https://sources.example.test'
  const [site] = await db
    .insert(assistantWebsites)
    .values({
      seedUrl: host + '/help',
      mode: 'site',
      maxPages: 100,
      availableToAgent: true,
      availableToCopilot: false,
      createdById: authorId,
    })
    .returning()
  await db.insert(assistantWebSources).values(
    Array.from({ length: 101 }, (_, index) => ({
      websiteId: site!.id,
      url: host + '/help/' + index + '?variant=masked-value',
      title: 'Example ' + index,
      content: 'Synthetic page text for testing',
      availableToAgent: index !== 0,
      availableToCopilot: index === 0,
      fetchedAt: now,
      ...(index === 23 ? { failureReason: 'not_found' as const, failedAt: now } : {}),
    }))
  )
  await recordWebsiteDrop({
    site: 'sources.example.test/prior',
    holder: 'sources.example.test/help',
  })
}
if (name === 'cloudowner')
  keys.owner = (
    await createApiKey(
      { name: 'Verified operator', scopes: ['read:account', 'read:access', 'read:settings'] },
      authorId
    )
  ).plainTextKey
if (name === 'opcheck') {
  keys.docs = (
    await createApiKey(
      { name: 'Documentation import', scopes: ['write:settings', 'write:article'] },
      authorId
    )
  ).plainTextKey
  keys.observe = (
    await createApiKey({ name: 'Review settings', scopes: ['read:settings'] }, authorId)
  ).plainTextKey
}
if (name === 'oplaunch')
  keys.launch = (
    await createApiKey(
      { name: 'Launch editor', scopes: ['write:account', 'write:settings'] },
      authorId
    )
  ).plainTextKey
if (name === 'oprunlog') {
  const { importRuns } = await import('@/lib/server/db')
  const audit = await createApiKey(
    { name: 'History reader', scopes: ['read:access', 'read:settings'] },
    authorId
  )
  keys.audit = audit.plainTextKey
  await db.insert(importRuns).values(
    Array.from({ length: 221 }, (_, i) => ({
      source: 'csv' as const,
      fileName: 'private-import-' + i + '.csv',
      initiatedByPrincipalId: i % 3 === 0 ? authorId : audit.apiKey.principalId,
      status: 'failed' as const,
      createdAt: now,
      errorReport: [{ row: 1, message: 'private-row' }],
    }))
  )
}
if (name === 'opassets') {
  keys.article = (
    await createApiKey({ name: 'Article editor', scopes: ['write:article'] }, authorId)
  ).plainTextKey
  keys.account = (
    await createApiKey({ name: 'Profile editor', scopes: ['write:account'] }, authorId)
  ).plainTextKey
}
if (name === 'opaccount') {
  keys.account = (
    await createApiKey({ name: 'Account only', scopes: ['write:account'] }, authorId)
  ).plainTextKey
  keys.accountRead = (
    await createApiKey(
      { name: 'Account reader', scopes: ['read:account', 'read:feedback', 'read:chat'] },
      authorId
    )
  ).plainTextKey
  keys.accountFull = (
    await createApiKey(
      { name: 'Account with content', scopes: ['write:account', 'read:feedback', 'read:chat'] },
      authorId
    )
  ).plainTextKey
}
if (['opdomains', 'opidentity', 'opdevelopers'].includes(name)) {
  if (name === 'opidentity') {
    keys.ownerGrants = (
      await createApiKey(
        {
          name: 'Full identity authority',
          scopes: ['write:billing', 'write:settings', 'write:access'],
        },
        authorId
      )
    ).plainTextKey
  }
  keys.hostManager = (
    await createApiKey(
      { name: 'Trusted host manager', scopes: ['write:settings', 'write:access'] },
      authorId
    )
  ).plainTextKey
  keys.hostAccess = (
    await createApiKey({ name: 'Access only', scopes: ['write:access'] }, authorId)
  ).plainTextKey
  keys.hostSettings = (
    await createApiKey({ name: 'Settings only', scopes: ['write:settings'] }, authorId)
  ).plainTextKey
  keys.hostReader = (
    await createApiKey(
      { name: 'Settings reader', scopes: ['read:access', 'read:settings'] },
      authorId
    )
  ).plainTextKey
}
if (name === 'opexports') {
  keys.exporter = (
    await createApiKey({ name: 'Archive creator', scopes: ['write:exports'] }, authorId)
  ).plainTextKey
  keys.archivist = (
    await createApiKey({ name: 'Archive reader', scopes: ['read:exports'] }, authorId)
  ).plainTextKey
  keys.broad = (
    await createApiKey(
      {
        name: 'Broad ordinary scopes',
        scopes: [
          'write:access',
          'write:settings',
          'write:article',
          'write:changelog',
          'write:chat',
          'write:feedback',
        ],
      },
      authorId
    )
  ).plainTextKey
}
if (name === 'opanalytics') {
  keys.reports = (
    await createApiKey(
      { name: 'Support reporting', scopes: ['read:feedback', 'read:chat'] },
      authorId
    )
  ).plainTextKey
}
if (name === 'cloudroles') {
  const person = createId('user')
  const teammate = createId('principal')
  const role = createId('role')
  await db
    .insert(user)
    .values({ id: person, name: 'Billing', email: 'billing@example.test', emailVerified: true })
  await db
    .insert(principal)
    .values({ id: teammate, userId: person, role: 'member', type: 'user', createdAt: now })
  await db
    .insert(roles)
    .values({ id: role, key: 'synthetic_billing', name: 'Billing only', isSystem: false })
  const [grant] = await db
    .select({ id: permissions.id })
    .from(permissions)
    .where(eq(permissions.key, 'billing.manage'))
  await db.insert(rolePermissions).values({ roleId: role, permissionId: grant!.id })
  await db.insert(principalRoleAssignments).values({ principalId: teammate, roleId: role })
  keys.customBilling = (
    await createApiKey(
      { name: 'Scoped finance teammate', scopes: ['write:billing', 'write:settings'] },
      teammate
    )
  ).plainTextKey
}
if (name.startsWith('cloud') || name === 'selfbilling' || name === 'oplimits') {
  keys.billing = (
    await createApiKey({ name: 'Personal billing', scopes: ['write:billing'] }, authorId)
  ).plainTextKey
  keys.otherBilling = (
    await createApiKey({ name: 'Other personal billing', scopes: ['write:billing'] }, authorId)
  ).plainTextKey
  keys.readBilling = (
    await createApiKey({ name: 'Billing reader', scopes: ['read:billing'] }, authorId)
  ).plainTextKey
  keys.manageSettings = (
    await createApiKey({ name: 'Manage settings only', scopes: ['write:settings'] }, authorId)
  ).plainTextKey
}
if (name.startsWith('cloud')) {
  const { PROJECTED_LIMIT_KEYS, parseBillingProjection } =
    await import('@/lib/server/domains/settings/cloud/billing-projection')
  const limits = Object.fromEntries(
    PROJECTED_LIMIT_KEYS.map((key) => [
      key,
      key === 'minStatusMonitorIntervalSeconds' ? null : 100_000,
    ])
  )
  const paid = name !== 'cloudfree'
  const renewal = new Date(now.getTime() + 30 * 86400000).toISOString()
  const projection = parseBillingProjection({
    version: 7,
    effectivePlan: paid ? 'business' : 'free',
    subscriptionStatus: paid ? 'active' : null,
    trialStartedAt: null,
    trialExpiresAt: null,
    entitlements: { hideBranding: name === 'cloudbranded' },
    freeLimits: { ...limits, maxBoards: 1 },
    planLimits: limits,
    planLimitsExpireAt: null,
    canUpgrade: true,
    canManageBilling: paid,
    renewalAt: paid ? renewal : null,
    cancellationAt: name === 'cloudcanceled' ? renewal : null,
  })
  if (!projection) throw new Error('Invalid synthetic billing projection')
  await db
    .update(settings)
    .set({ cloud: { enabled: true, projection } })
    .where(eq(settings.id, workspaceId))
}
if (['opai', 'opwebsources', 'opagent', 'opconnectors'].includes(name)) {
  for (const [label, allowed] of Object.entries({
    agent: ['ai.customer.manage'],
    copilot: ['ai.teammate.manage'],
    other: ['post.create'],
  })) {
    const role = createId('role')
    await db
      .insert(roles)
      .values({ id: role, key: 'synthetic_' + label, name: label, isSystem: false })
    for (const permission of allowed) {
      const [grant] = await db
        .select({ id: permissions.id })
        .from(permissions)
        .where(eq(permissions.key, permission))
      await db.insert(rolePermissions).values({ roleId: role, permissionId: grant!.id })
    }
    keys[label] = (
      await createApiKey(
        {
          name: label,
          kind: 'workspace',
          roleId: role,
          scopes: ['write:feedback', 'write:settings'],
        },
        authorId,
        { role: 'admin', permissions: ALL_PERMISSIONS }
      )
    ).plainTextKey
  }
  keys.feedbackOnly = (
    await createApiKey({ name: 'Only feedback', scopes: ['write:feedback'] }, authorId)
  ).plainTextKey
}
if (name === 'opconnectors') {
  keys.authorized = (
    await createApiKey(
      { name: 'Control connectors', scopes: ['write:feedback', 'write:settings', 'write:access'] },
      authorId
    )
  ).plainTextKey
  const agentRole = (await db.select().from(roles).where(eq(roles.key, 'synthetic_agent')))[0]!
  const person = createId('user')
  const teammate = createId('principal')
  await db.insert(user).values({
    id: person,
    name: 'Scoped manager',
    email: 'assistant@example.test',
    emailVerified: true,
  })
  await db
    .insert(principal)
    .values({ id: teammate, userId: person, role: 'member', type: 'user', createdAt: now })
  await db.insert(principalRoleAssignments).values({ principalId: teammate, roleId: agentRole.id })
  keys.scopedAi = (
    await createApiKey(
      { name: 'Manage Agent', scopes: ['write:feedback', 'write:settings', 'write:access'] },
      teammate
    )
  ).plainTextKey
  await db.insert(connectors).values({
    name: 'Catalog',
    slug: 'catalog',
    url: 'https://catalog.example.test/private-endpoint?token=hidden-token',
    assignments: { agent: false, copilot: true },
    authMode: 'none',
    lastError: 'provider returned private-error',
    lastErrorAt: now,
    status: 'error',
    tools: [
      {
        name: 'lookup',
        annotations: { readOnlyHint: true },
        firstSeenAt: now.toISOString(),
        inputSchema: { title: 'hidden-field' },
      },
    ],
  })
}
if (name === 'opmail' || name === 'opmailtest') {
  keys.mail = (
    await createApiKey(
      {
        name: 'Mail administrator',
        scopes: ['write:access', 'write:account', 'write:chat', 'write:settings'],
      },
      authorId
    )
  ).plainTextKey
  keys.mailReader = (
    await createApiKey(
      {
        name: 'Mail reader',
        scopes: ['read:access', 'read:account', 'read:chat', 'read:settings'],
      },
      authorId
    )
  ).plainTextKey
  keys.mailSupport = (
    await createApiKey(
      { name: 'Mail routing', scopes: ['write:access', 'write:chat', 'read:settings'] },
      authorId
    )
  ).plainTextKey
  keys.mailProduct = (
    await createApiKey(
      { name: 'Product sample only', scopes: ['write:feedback', 'write:account', 'read:settings'] },
      authorId
    )
  ).plainTextKey
}
if (['opportal', 'opguests', 'opnomail'].includes(name)) {
  keys.portal = (
    await createApiKey(
      { name: 'Portal administrator', scopes: ['write:settings', 'write:access'] },
      authorId
    )
  ).plainTextKey
  keys.portalObserver = (
    await createApiKey(
      { name: 'Portal observer', scopes: ['read:settings', 'read:access'] },
      authorId
    )
  ).plainTextKey
  keys.design = (
    await createApiKey({ name: 'Design', scopes: ['write:settings', 'read:article'] }, authorId)
  ).plainTextKey
  keys.admission = (
    await createApiKey({ name: 'Access only', scopes: ['write:access'] }, authorId)
  ).plainTextKey
}
if (
  name === 'opcheck' ||
  name === 'opsettings' ||
  name === 'oplocales' ||
  name === 'opsupportconfig' ||
  name === 'opwidget'
) {
  keys.settingsOnly = (
    await createApiKey({ name: 'Settings editor', scopes: ['write:settings'] }, authorId)
  ).plainTextKey
}
// Each set of HTTP checks gets its own migrated, disposable workspace.
if (name.startsWith('gaterevoked')) {
  const key = await createApiKey(
    { name: 'Revoked personal key', scopes: [...PERSONAL_KEY_SCOPES] },
    authorId
  )
  keys.revoked = key.plainTextKey
  await revokeApiKey(key.apiKey.id)
}
if (name.startsWith('gatescope')) {
  for (const omitted of [...PERSONAL_KEY_SCOPES, 'write:feedback|write:chat']) {
    const scopes = PERSONAL_KEY_SCOPES.filter(
      (scope) =>
        !omitted.split('|').some((o) => scope === o || scope === o.replace('read:', 'write:'))
    )
    keys[omitted] = (
      await createApiKey({ name: 'Missing ' + omitted, scopes }, authorId)
    ).plainTextKey
  }
}
if (name.startsWith('gaterole')) {
  // The base admin bit deliberately stays set so a legacy role check cannot
  // hide a missing live permission check. Remove the grants *after* issuance.
  const person = createId('user'),
    teammate = createId('principal'),
    roleId = createId('role')
  await db.insert(user).values({
    id: person,
    name: 'Restricted administrator',
    email: 'restricted@example.test',
    emailVerified: true,
  })
  await db
    .insert(principal)
    .values({ id: teammate, userId: person, role: 'admin', type: 'user', createdAt: now })
  keys.demoted = (
    await createApiKey(
      { name: 'Previously privileged', scopes: [...PERSONAL_KEY_SCOPES] },
      teammate
    )
  ).plainTextKey
  await db
    .insert(roles)
    .values({ id: roleId, key: 'empty_admin', name: 'No permissions', isSystem: false })
  await db.insert(principalRoleAssignments).values({ principalId: teammate, roleId })
}
keys.admin = (await createApiKey({ name: 'Personal admin' }, authorId)).plainTextKey
if (process.env.QB_CLI_PAIRING_MAIL === 'loopback' && ['cloudfree', 'selfbilling'].includes(name))
  keys.policy = (
    await createApiKey({ name: 'Developer policy operator', scopes: ['write:access'] }, authorId)
  ).plainTextKey
if (
  [
    'opfeedback',
    'opreviews',
    'optriage',
    'opvisibility',
    'opdocs',
    'oppublish',
    'opinbox',
    'opfields',
    'opsubscribers',
    'opchoices',
    'opwatch',
    'opthread',
    'opsupport',
    'opbridges',
    'opautomation',
    'opservice',
    'oporder',
    'oppeople',
    'opsegments',
    'opdirectory',
    'opanalytics',
    'opstatus',
    'opmonitors',
    'oplinks',
    'opadmin',
    'opai',
    'opwebsources',
    'opagent',
    'opconnectors',
    'opsync',
    'optracking',
    'opissues',
    'opintegrations',
    'opproviders',
    'opmail',
    'opmailtest',
    'opwidget',
    'oplaunch',
    'oprunlog',
    'opassets',
    'opnoassets',
    'opportal',
    'opguests',
    'opnomail',
    'opsettings',
    'oplocales',
    'opsupportconfig',
    'roles',
    'profiles',
    'publicdocs',
    'tickets',
    'disabled',
    'feedback',
    'imports',
    'settings',
    'releases',
    'docs',
    'library',
  ].includes(name)
) {
  keys.feedback = (
    await createApiKey({ name: 'Feedback reader', scopes: ['read:feedback'] }, authorId)
  ).plainTextKey
  keys.reader = (
    await createApiKey({ name: 'Help reader', scopes: ['read:article'] }, authorId)
  ).plainTextKey
  keys.settings = (
    await createApiKey({ name: 'Settings reader', scopes: ['read:settings'] }, authorId)
  ).plainTextKey
  keys.chat = (
    await createApiKey({ name: 'Ticket reader', scopes: ['read:chat'] }, authorId)
  ).plainTextKey
}
if (
  ['roles', 'releases', 'imports', 'settings', 'selfbilling'].includes(name) ||
  name.startsWith('cloud') ||
  name.startsWith('op')
) {
  const [role] = await db.select().from(roles).where(eq(roles.key, 'owner'))
  keys.automation = (
    await createApiKey(
      {
        name: 'Scoped automation',
        kind: 'workspace',
        roleId: role!.id,
        scopes: [
          'write:settings',
          'write:feedback',
          'write:article',
          'write:changelog',
          'read:chat',
        ],
      },
      authorId,
      { role: 'admin', permissions: ALL_PERMISSIONS }
    )
  ).plainTextKey
}
let accessMember: string | undefined
if (name === 'opreviews') {
  const customer = createId('user'),
    reader = createId('principal')
  accessMember = reader
  await db.insert(user).values({
    id: customer,
    name: 'Subscriber',
    email: 'follower@example.test',
    emailVerified: true,
  })
  await db
    .insert(principal)
    .values({ id: reader, type: 'user', role: 'user', userId: customer, createdAt: now })
  keys.follow = (
    await createApiKey(
      { name: 'My feedback', scopes: ['read:feedback', 'write:account'] },
      authorId
    )
  ).plainTextKey
}
if (name === 'opsubscribers' || name === 'opchoices') {
  for (let batch = 0; batch < (name === 'opchoices' ? 1 : 5); batch++) {
    const members = Array.from({ length: 1000 }, (_, i) => ({
      id: createId('user'),
      name: 'Reader',
      email: 'reader' + (batch * 1000 + i) + '@example.test',
      emailVerified: true,
    }))
    await db.insert(user).values(members)
    const people = members.map((m) => ({
      userId: m.id,
      id: createId('principal'),
      role: 'user' as const,
      type: 'user' as const,
      createdAt: now,
    }))
    await db.insert(principal).values(people)
    if (batch === 0) {
      accessMember = people[0]!.id
      await db
        .insert(statusSubscriptions)
        .values({ principalId: people[0]!.id, source: 'self_serve', unsubscribedAt: now })
      await db
        .insert(changelogSubscriptions)
        .values({ principalId: people[0]!.id, source: 'self_serve', unsubscribedAt: now })
    }
  }
  await db.insert(statusSubscriptionRequests).values(
    Array.from({ length: 203 }, (_, i) => ({
      email: 'pending' + i + '@example.test',
      tokenHash: 'fixture-request-' + i,
      scope: 'page' as const,
      expiresAt: new Date(now.getTime() + 3600000),
    }))
  )
}
const promotedId = name === 'oppeople' ? createId('principal') : undefined
if (promotedId) {
  // An old block can survive a promotion on an upgraded workspace. Keep the
  // former customer separate from the teammate authorizing the demo.
  const userId = createId('user')
  await db.insert(user).values({
    id: userId,
    name: 'Former customer',
    email: 'promoted@example.test',
    emailVerified: true,
  })
  await db.insert(principal).values({
    id: promotedId,
    userId,
    displayName: 'Former customer',
    role: 'member',
    type: 'user',
    createdAt: now,
    blockedAt: now,
    blockedByPrincipalId: authorId,
  })
}
if (name === 'oppeople' || name === 'opdirectory') {
  const person = createId('user')
  const leadId = createId('principal')
  accessMember = leadId
  await db
    .insert(user)
    .values({ id: person, name: 'Unidentified', email: 'lead@example.test', emailVerified: false })
  await db
    .insert(principal)
    .values({ id: leadId, userId: person, role: 'user', type: 'anonymous', createdAt: now })
}
if (name === 'opsegments') {
  keys.boardPolicy = (
    await createApiKey(
      { name: 'Board manager', scopes: ['write:feedback', 'write:access'] },
      authorId
    )
  ).plainTextKey
  keys.policyReader = (
    await createApiKey({ name: 'Board access reader', scopes: ['read:access'] }, authorId)
  ).plainTextKey
  keys.accessOnly = (
    await createApiKey({ name: 'Access only', scopes: ['write:access'] }, authorId)
  ).plainTextKey
}
if (['opcheck', 'opaccess', 'opinvitations', 'opkeys', 'opgrants', 'opaudit'].includes(name)) {
  for (const [key, scopes] of Object.entries({
    access: ['write:access'],
    accessRead: ['read:access'],
    ...(name === 'opgrants'
      ? {
          fullGranter: ['write:billing', 'write:access'] as const,
          reporter: ['read:billing', 'write:access'] as const,
        }
      : {}),
    ...(name === 'opkeys'
      ? { billingDelegate: ['write:access', 'read:feedback', 'write:billing'] as const }
      : {}),
    accessDelegate: ['write:access', 'read:feedback'],
    contributor: ['write:feedback'],
  } as const)) {
    keys[key] = (await createApiKey({ name: key, scopes: [...scopes] }, authorId)).plainTextKey
  }
}
if (['integration', 'opaccess', 'opgrants', 'opkeys', 'oprolelimits'].includes(name)) {
  const memberUser = createId('user')
  const memberId = createId('principal')
  await db.insert(user).values({
    id: memberUser,
    name: 'Member',
    email: 'member@example.test',
    emailVerified: true,
  })
  await db.insert(principal).values({
    id: memberId,
    userId: memberUser,
    displayName: 'Member',
    role: 'member',
    type: 'user',
    createdAt: now,
  })
  accessMember = memberId
  keys.member = (await createApiKey({ name: 'Member' }, memberId)).plainTextKey
}
if (name === 'roles' || name === 'opvisibility') {
  const [role] = await db.select().from(roles).where(eq(roles.key, 'contributor'))
  keys.contributor = (
    await createApiKey(
      {
        name: 'Contributing teammate',
        kind: 'workspace',
        roleId: role!.id,
        scopes: [
          name === 'opvisibility' ? 'write:feedback' : 'read:feedback',
          'read:article',
          'read:chat',
        ],
      },
      authorId,
      { role: 'admin', permissions: ALL_PERMISSIONS }
    )
  ).plainTextKey
}
const boardId = createId('board'),
  categoryId = createId('kb_category'),
  tagId = createId('post_tag')
const publicId = createId('board'),
  signedId = createId('board'),
  closedId = createId('board')
const articleId = createId('kb_article'),
  entryId = createId('changelog')
const output = {
  workspaceId,
  accessMember,
  promotedId,
  authorId,
  keys,
  boardId,
  publicId,
  signedId,
  closedId,
  categoryId,
  tagId,
  articleId,
  entryId,
  locale,
}
if (name.startsWith('source') || name.startsWith('legacy'))
  await db.insert(postTags).values({ id: tagId, name: 'Priority', isPublic: true })
if (full) {
  await db.insert(boards).values({
    id: boardId,
    name: 'Team ' + name,
    slug: 'team',
    access: {
      ...DEFAULT_BOARD_ACCESS,
      view: 'team',
      vote: 'team',
      submit: 'team',
      comment: 'team',
    },
  })
  if (name.startsWith('legacy')) {
    await db.insert(boards).values({
      id: publicId,
      name: 'Other team board',
      slug: 'other',
      access: { ...DEFAULT_BOARD_ACCESS, view: 'team' },
    })
  }
  if (['audience', 'feedback', 'imports', 'opreviews', 'oplimits'].includes(name)) {
    await db.insert(boards).values([
      { id: publicId, name: 'Public', slug: 'public', access: DEFAULT_BOARD_ACCESS },
      {
        id: signedId,
        name: 'Customers',
        slug: 'customers',
        access: { ...DEFAULT_BOARD_ACCESS, view: 'authenticated' },
      },
      {
        id: closedId,
        name: 'Archived',
        slug: 'archived',
        readOnly: true,
        access: { ...DEFAULT_BOARD_ACCESS, view: 'team' },
      },
    ])
  }
  await db
    .insert(helpCenterCategories)
    .values({ id: categoryId, slug: 'help', name: 'Help ' + name, locale, isPublic: true })
}
if (name === 'oprolelimits') {
  const { OSS_TIER_LIMITS } = await import('@/lib/server/domains/settings/tier-limits.types')
  const { planBillingOn } = await import('@/lib/server/domains/plan-limits/__tests__/plan-billing')
  const { parseBillingProjection } =
    await import('@/lib/server/domains/settings/cloud/billing-projection')
  const { getPlanLimits } = await import('@/lib/server/domains/plan-limits/plan-limits.service')
  const projection = parseBillingProjection(planBillingOn().projection)
  if (!projection) throw Error('Invalid role limit fixture')
  const roleId = createId('role')
  const previousRoleId = createId('role')
  await db.insert(roles).values([
    { id: roleId, key: 'triage', name: 'Triage', isSystem: false },
    { id: previousRoleId, key: 'previous', name: 'Previous', isSystem: false },
  ])
  if (!accessMember) throw Error('Missing member for role reassignment')
  await db
    .insert(principalRoleAssignments)
    .values({ principalId: accessMember, roleId: previousRoleId })
  await db.insert(invitation).values({
    email: 'pending@example.test',
    role: 'member',
    roleId,
    inviterId: userId,
    expiresAt: new Date(now.getTime() + 86_400_000),
  })
  keys.access = (
    await createApiKey(
      { name: 'Team manager', scopes: ['write:access', 'read:feedback'] },
      authorId
    )
  ).plainTextKey
  await db
    .update(settings)
    .set({
      cloud: { enabled: true, projection },
      tierLimits: JSON.stringify({ ...OSS_TIER_LIMITS, maxCustomRoles: 0 }),
    })
    .where(eq(settings.id, workspaceId))
  // Start grace in the past so the real server sees a locked role on its first request.
  await getPlanLimits(new Date(now.getTime() - 30 * 86_400_000))
}
if (name === 'oplimits') {
  const { OSS_TIER_LIMITS } = await import('@/lib/server/domains/settings/tier-limits.types')
  const { planBillingOn } = await import('@/lib/server/domains/plan-limits/__tests__/plan-billing')
  const { parseBillingProjection } =
    await import('@/lib/server/domains/settings/cloud/billing-projection')
  const projection = parseBillingProjection(planBillingOn().projection)
  if (!projection) throw Error('Invalid limits fixture')
  const [team] = await db.insert(teams).values({ name: 'Team' }).returning({ id: teams.id })
  for (let i = 0; i < 3; i++) {
    const person = createId('user'),
      teammate = createId('principal')
    await db.insert(user).values({
      id: person,
      name: 'Staff ' + i,
      email: 'staff-' + i + '@example.test',
      emailVerified: true,
    })
    await db
      .insert(principal)
      .values({ id: teammate, type: 'user', role: 'member', userId: person, createdAt: now })
    await db.insert(statusComponents).values({ name: 'Service ' + i, position: i })
    await db.insert(emailSendingDomains).values({
      owningTeamId: team!.id,
      domain: 'sending-' + i + '.example.test',
      status: 'verified',
    })
  }
  keys.caps = (
    await createApiKey(
      {
        name: 'Resource administrator',
        scopes: ['write:access', 'write:feedback', 'write:chat', 'write:settings'],
      },
      authorId
    )
  ).plainTextKey
  keys.seats = (
    await createApiKey({ name: 'Seat manager', scopes: ['write:access'] }, authorId)
  ).plainTextKey
  await db
    .update(settings)
    .set({
      cloud: { enabled: true, projection },
      tierLimits: JSON.stringify({
        ...OSS_TIER_LIMITS,
        maxTeamSeats: 2,
        maxBoards: 1,
        maxStatusComponents: 2,
        maxSendingDomains: 1,
      }),
    })
    .where(eq(settings.id, workspaceId))
}
if (name === 'opreviews') {
  const [open] = await db.select().from(postStatuses).where(eq(postStatuses.slug, 'open'))
  const rows = Array.from({ length: 107 }, (_, i) => ({
    id: createId('post'),
    boardId: publicId,
    principalId: authorId,
    title: 'Synthetic duplicate ' + i,
    content: 'Feedback sample',
    statusId: open!.id,
    createdAt: now,
  }))
  await db.insert(posts).values(rows)
  await db.insert(mergeSuggestions).values(
    rows.slice(2).map((row) => ({
      sourcePostId: row.id,
      targetPostId: rows[0]!.id,
      status: 'pending' as const,
      vectorScore: 0.9,
      ftsScore: 0.89,
      hybridScore: 0.9,
      llmConfidence: 0.8,
      llmReasoning: 'internal model notes',
      createdAt: now,
    }))
  )
}
if (
  forCatalog ||
  [
    'opfeedback',
    'opaccount',
    'opexports',
    'feedback',
    'volume',
    'throttle',
    'filters',
    'resume',
    'rest',
    'profiles',
    'second',
    'integration',
    'roles',
    'mixed',
    'archives',
  ].includes(name)
) {
  const [open] = await db.select().from(postStatuses).where(eq(postStatuses.slug, 'open'))
  const [planned] = await db.select().from(postStatuses).where(eq(postStatuses.slug, 'planned'))
  await db.insert(postTags).values({ id: tagId, name: 'Priority', isPublic: true })
  const count = ['volume', 'throttle'].includes(name)
    ? 213
    : name === 'filters'
      ? 12
      : name === 'archives'
        ? 5013
        : 3
  const rows = Array.from({ length: count }, (_, i) => ({
    id: createId('post'),
    boardId,
    principalId: authorId,
    title: name + ' feedback ' + i,
    content: i % 2 ? 'Second choice' : 'Crème brûlée and shortcuts',
    voteCount: i % 5,
    statusId: i % 2 ? planned!.id : open!.id,
    createdAt:
      name === 'filters'
        ? new Date(Date.UTC(2024, 1, 27 + i, 11))
        : new Date('2025-01-01T12:12:12Z'),
  }))
  for (let i = 0; i < rows.length; i += 500) await db.insert(posts).values(rows.slice(i, i + 500))
  await db
    .insert(postTagAssignments)
    .values(rows.filter((_, i) => i % 3 === 0).map((r) => ({ postId: r.id, tagId })))
}
if (name === 'opaccount') {
  const person = createId('user'),
    teammate = createId('principal'),
    role = createId('role')
  await db.insert(user).values({
    id: person,
    name: 'Inbox teammate',
    email: 'inbox@example.test',
    emailVerified: true,
  })
  await db.insert(principal).values({
    id: teammate,
    userId: person,
    role: 'member',
    type: 'user',
    displayName: 'Queue member',
    createdAt: now,
  })
  await db
    .insert(roles)
    .values({ id: role, key: 'synthetic_queue', name: 'Queue member', isSystem: false })
  for (const permission of ['ticket.view', 'conversation.view']) {
    const [grant] = await db
      .select({ id: permissions.id })
      .from(permissions)
      .where(eq(permissions.key, permission))
    await db.insert(rolePermissions).values({ roleId: role, permissionId: grant!.id })
  }
  await db.insert(principalRoleAssignments).values({ principalId: teammate, roleId: role })
  keys.accountOther = (
    await createApiKey(
      { name: 'Queue member', scopes: ['write:account', 'read:chat', 'read:feedback'] },
      teammate
    )
  ).plainTextKey
  keys.accountChat = (
    await createApiKey({ name: 'Queue alerts', scopes: ['write:account', 'read:chat'] }, teammate)
  ).plainTextKey
  const [post] = await db.select({ id: posts.id }).from(posts).limit(1)
  const [comment] = await db
    .insert(postComments)
    .values({ postId: post!.id, principalId: authorId, content: 'Private', isPrivate: true })
    .returning()
  const [kind] = await db.select().from(ticketTypes).where(eq(ticketTypes.slug, 'customer'))
  const [status] = await db.select().from(ticketStatuses).where(eq(ticketStatuses.slug, 'new'))
  const [ticket] = await db
    .insert(tickets)
    .values({
      title: 'One queue ticket',
      requesterPrincipalId: authorId,
      assigneePrincipalId: teammate,
      ticketTypeId: kind!.id,
      statusId: status!.id,
    })
    .returning()
  const [chat] = await db
    .insert(conversations)
    .values({
      channel: 'messenger',
      visitorPrincipalId: authorId,
      assignedAgentPrincipalId: teammate,
      subject: 'A queue chat',
    })
    .returning()
  await db.insert(inAppNotifications).values([
    {
      principalId: teammate,
      type: 'comment_created',
      title: 'Private comment',
      postId: post!.id,
      commentId: comment!.id,
    },
    {
      principalId: teammate,
      type: 'post_status_changed',
      title: 'Visible feedback',
      postId: post!.id,
    },
    {
      principalId: teammate,
      type: 'ticket_note_added',
      title: 'Ticket note',
      metadata: { ticketId: ticket!.id, audience: 'admin' },
    },
    {
      principalId: teammate,
      type: 'chat_message',
      title: 'Chat preview',
      metadata: { conversationId: chat!.id },
    },
    {
      principalId: teammate,
      type: 'chat_message',
      title: 'Invalid reference',
      metadata: { conversationId: 'bad' },
    },
    { principalId: teammate, type: 'chat_message', title: 'Missing reference' },
    {
      principalId: authorId,
      type: 'comment_created',
      title: 'Admin note',
      postId: post!.id,
      commentId: comment!.id,
      metadata: { notForClients: 'private metadata' },
    },
  ])
  await db.insert(inAppNotifications).values(
    Array.from({ length: 1500 }, (_, i) => ({
      principalId: authorId,
      type: 'post_status_changed',
      title: 'Update ' + i,
      postId: post!.id,
      createdAt: new Date('2025-01-01T12:12:12Z'),
    }))
  )
}
if (name === 'opinbox' || name === 'opfields' || name === 'oplinks') {
  const visitor = createId('principal')
  await db.insert(principal).values({
    id: visitor,
    displayName: 'Queue member',
    type: 'anonymous',
    role: 'user',
    createdAt: now,
  })
  const rows = await db
    .insert(conversations)
    .values(
      Array.from({ length: 6 }, (_, i) => ({
        channel: 'messenger' as const,
        visitorPrincipalId: visitor,
        subject: 'Support thread ' + i,
        assignedAgentPrincipalId: i === 5 ? authorId : null,
      }))
    )
    .returning({ id: conversations.id })
  const [status] = await db.select().from(ticketStatuses).where(eq(ticketStatuses.slug, 'new'))
  const [type] = await db.select().from(ticketTypes).where(eq(ticketTypes.slug, 'customer'))
  const jobs = await db
    .insert(tickets)
    .values(
      Array.from({ length: 5 }, (_, i) => ({
        title: i === 0 ? 'Linked title' : 'Job ' + i,
        requesterPrincipalId: authorId,
        assigneePrincipalId: authorId,
        ticketTypeId: type!.id,
        statusId: status!.id,
      }))
    )
    .returning({ id: tickets.id })
  await db
    .insert(ticketConversations)
    .values({ conversationId: rows[0]!.id, ticketId: jobs[0]!.id, ticketType: 'customer' })
}

if (
  ['opsync', 'optracking', 'opintegrations', 'opproviders', 'opissues', 'opverified'].includes(name)
) {
  if (name === 'opissues')
    keys.approver = (
      await createApiKey(
        { name: 'Tracker approver', scopes: ['write:chat', 'write:account'] },
        authorId
      )
    ).plainTextKey
  keys.manager = (
    await createApiKey(
      { name: 'Integration manager', scopes: ['write:feedback', 'write:access', 'write:settings'] },
      authorId
    )
  ).plainTextKey
  keys.fullManager = (
    await createApiKey(
      {
        name: 'Integration manager with support',
        scopes: ['write:feedback', 'write:access', 'write:settings', 'read:chat'],
      },
      authorId
    )
  ).plainTextKey
  keys.observer = (
    await createApiKey(
      { name: 'Configuration reader', scopes: ['read:feedback', 'read:settings', 'read:access'] },
      authorId
    )
  ).plainTextKey
  const [row] = await db
    .insert(integrations)
    .values({
      integrationType: 'github',
      status: 'active',
      connectedAt: now,
      config: {
        channelId: 'org/repo',
        workspaceName: 'team',
        accessToken: 'provider-private-field',
      },
      lastError: 'provider-private-error',
    })
    .returning()
  if (name === 'optracking') {
    keys.curator = (
      await createApiKey(
        {
          name: 'Sync editor',
          scopes: ['write:feedback', 'write:access', 'write:settings', 'write:chat'],
        },
        authorId
      )
    ).plainTextKey
    await db.insert(integrations).values({
      integrationType: 'shortcut',
      status: 'active',
      connectedAt: now,
      config: { channelId: 'project', organizationId: 'org-secret' },
    })
  }
  if (name === 'opintegrations') {
    const { integrationEventMappings } = await import('@/lib/server/db')
    const [slack] = await db
      .insert(integrations)
      .values({ integrationType: 'slack', status: 'active', connectedAt: now })
      .returning()
    await db.insert(integrationEventMappings).values({
      integrationId: slack!.id,
      eventType: 'post.created',
      actionType: 'send_message',
      targetKey: 'C123',
      actionConfig: { channelId: 'C123' },
      enabled: true,
    })
  }
  if (name === 'opsync' || name === 'opverified') {
    const [status] = await db.select().from(ticketStatuses).where(eq(ticketStatuses.slug, 'new'))
    const [type] = await db.select().from(ticketTypes).where(eq(ticketTypes.slug, 'customer'))
    const [job] = await db
      .insert(tickets)
      .values({
        title: 'Support-only job',
        requesterPrincipalId: authorId,
        assigneePrincipalId: authorId,
        ticketTypeId: type!.id,
        statusId: status!.id,
      })
      .returning()
    const { installationIdentity } = await import('@/lib/server/integrations/sync/identity')
    await db.execute(sql`insert into integration_sync_operations
     (operation_key,integration_id,installation,provider,direction,kind,source_type,source_id,destination,destination_key,state,result,error_code,created_at)
     select 'synthetic-'||i,${row!.id},${installationIdentity(row!)},'github','outbound','create',
          case when i<=28 then 'ticket' else 'event' end,
          case when i<=28 then ${job!.id} else 'event-'||i end,
          '{}','repo','failed','{"externalUrl":"https://service.example.test/provider-private-url"}','provider_failed',
          date_trunc('millisecond',now())-interval '1 millisecond'+i*interval '1 microsecond'
     from generate_series(1,113) i`)
    if (name === 'opverified') {
      // A single outstanding create in a connected, loopback-only tracker fixture.
      const { encryptSecrets } = await import('@/lib/server/integrations/encryption')
      const { encrypt } = await import('@/lib/server/encryption')
      const { syncDestination, syncHash } = await import('@/lib/server/integrations/sync/identity')
      const { getIntegration } = await import('@/lib/server/integrations')
      const secrets = encryptSecrets({ accessToken: 'synthetic-only' })
      const target = { channelId: 'org/repo' }
      await db
        .update(integrations)
        .set({ secrets, config: target })
        .where(eq(integrations.id, row!.id))
      await db.insert(integrations).values({
        integrationType: 'discord',
        status: 'active',
        connectedAt: now,
        secrets,
        config: { guildId: '1010' },
      })
      const key = syncHash(syncDestination(target, target, getIntegration('github')))
      const payload = encrypt(JSON.stringify({ data: { target } }), 'integration-sync-payload')
      await db.execute(
        sql`update integration_sync_operations set state='uncertain',destination_key=${key},payload=${payload},result=null,error_code=null where operation_key='synthetic-1'`
      )
    }
  }
}
if (name === 'opmessages' || name === 'opbulk') {
  const id = createId('conversation'),
    other = createId('conversation'),
    team = createId('principal'),
    person = createId('user'),
    role = createId('role')
  await db
    .insert(user)
    .values({ id: person, name: 'Agent', email: 'supporter@example.test', emailVerified: true })
  await db
    .insert(principal)
    .values({ id: team, userId: person, role: 'member', type: 'user', createdAt: now })
  await db.insert(roles).values({
    id: role,
    key: 'synthetic_agent',
    name: 'Assigned conversations only',
    isSystem: false,
  })
  const allowed = [
    'conversation.view',
    'conversation.reply',
    'conversation.note',
    'conversation.set_status',
    'ticket.view',
    'ticket.set_status',
  ]
  const grants = await db.select().from(permissions)
  await db
    .insert(rolePermissions)
    .values(
      grants
        .filter((g) => allowed.includes(g.key))
        .map((g) => ({ roleId: role, permissionId: g.id }))
    )
  await db.insert(principalRoleAssignments).values({ principalId: team, roleId: role })
  const makeKey = async (owner: typeof team, label: string) =>
    createApiKey({ name: label, scopes: ['write:account', 'write:chat'] }, owner)
  keys.agent = (await makeKey(team, 'Agent')).plainTextKey
  keys.alt = (await makeKey(team, 'Second agent key')).plainTextKey
  keys.editor = (await makeKey(authorId, 'Moderator')).plainTextKey
  keys.accountOnly = (
    await createApiKey({ name: 'Own account only', scopes: ['write:account'] }, team)
  ).plainTextKey
  if (name === 'opbulk') {
    const [status] = await db.select().from(ticketStatuses).where(eq(ticketStatuses.slug, 'new'))
    const [type] = await db.select().from(ticketTypes).where(eq(ticketTypes.slug, 'customer'))
    const jobs = await db
      .insert(tickets)
      .values(
        [team, authorId].map((assigneePrincipalId) => ({
          title: 'Synthetic bulk ticket',
          requesterPrincipalId: authorId,
          assigneePrincipalId,
          ticketTypeId: type!.id,
          statusId: status!.id,
        }))
      )
      .returning({ id: tickets.id })
    const [owner] = await db.select().from(roles).where(eq(roles.key, 'owner'))
    const shared = await createApiKey(
      { name: 'Service', kind: 'workspace', roleId: owner!.id, scopes: ['write:chat'] },
      authorId,
      { role: 'admin', permissions: ALL_PERMISSIONS }
    )
    keys.shared = shared.plainTextKey
    Object.assign(output, { jobs: jobs.map((row) => row.id), service: shared.apiKey.principalId })
  }
  const customer = createId('principal')
  await db.insert(principal).values({
    id: customer,
    displayName: 'A visitor',
    type: 'anonymous',
    role: 'user',
    createdAt: now,
  })
  await db.insert(conversations).values(
    [id, other].map((conversationId, i) => ({
      id: conversationId,
      channel: 'messenger' as const,
      visitorPrincipalId: customer,
      subject: 'Message controls',
      assignedAgentPrincipalId: i ? authorId : team,
    }))
  )
  const send = async (conversationId: typeof id, principalId: typeof team, isInternal = false) => {
    const [row] = await db
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId,
        content: 'Sample message',
        isInternal,
        senderType: principalId === customer ? 'visitor' : 'agent',
      })
      .returning()
    return row!.id
  }
  Object.assign(output, {
    chat: {
      id,
      other,
      own: await send(id, team),
      colleague: await send(id, authorId),
      foreign: await send(other, team),
      visitor: await send(id, customer),
      internal: await send(id, team, true),
    },
  })
}
if (name === 'opwatch') {
  const blocked = createId('principal')
  await db.insert(principal).values({
    id: blocked,
    type: 'user',
    role: 'member',
    displayName: 'Blocked teammate',
    blockedAt: now,
    createdAt: now,
  })
  const reader = await createApiKey(
    { name: 'Read my account', scopes: ['read:chat', 'read:account'] },
    authorId
  )
  keys.selfRead = reader.plainTextKey
  keys.self = (
    await createApiKey(
      { name: 'My support account', scopes: ['read:chat', 'write:account'] },
      authorId
    )
  ).plainTextKey
  Object.assign(output, { blocked, service: reader.apiKey.principalId })
}
if (name === 'opthread') {
  const [status] = await db.select().from(ticketStatuses).where(eq(ticketStatuses.slug, 'new'))
  const [type] = await db.select().from(ticketTypes).where(eq(ticketTypes.slug, 'customer'))
  const ticketId = createId('ticket'),
    conversationId = createId('conversation'),
    other = createId('conversation')
  await db.insert(tickets).values({
    id: ticketId,
    title: 'Paginated thread',
    requesterPrincipalId: authorId,
    assigneePrincipalId: authorId,
    ticketTypeId: type!.id,
    statusId: status!.id,
  })
  await db.insert(conversations).values(
    [conversationId, other].map((id) => ({
      id,
      channel: 'messenger' as const,
      visitorPrincipalId: authorId,
      subject: 'Thread',
      assignedAgentPrincipalId: authorId,
    }))
  )
  await db.insert(ticketConversations).values({ conversationId, ticketId, ticketType: 'customer' })
  const [hidden] = await db
    .insert(conversationMessages)
    .values({
      conversationId: other,
      senderType: 'agent',
      principalId: authorId,
      content: 'Elsewhere',
    })
    .returning()
  await db.insert(conversationMessages).values(
    Array.from({ length: 337 }, (_, i) => ({
      ...(i % 3 === 0 ? { ticketId } : { conversationId }),
      content: String(i),
      principalId: authorId,
      senderType: 'agent' as const,
      isInternal: i % 5 === 0,
    }))
  )
  await db.execute(sql`update conversation_messages set created_at = '2025-01-01T00:00:00Z'::timestamptz
     + ((content::integer*13)%17)*interval '1 microsecond' where content ~ '^[0-9]+$'`)
  const rows = await db.execute(
    sql`select content from conversation_messages where content ~ '^[0-9]+$' order by created_at,id`
  )
  Object.assign(output, {
    thread: {
      conversationId,
      ticketId,
      foreign: hidden!.id,
      expected: Array.from(rows).map((row) => row.content),
    },
  })
}
if (
  forCatalog ||
  ['opwatch', 'opsupport', 'opbridges', 'opautomation', 'opservice'].includes(name)
) {
  if (name === 'opservice') {
    keys.chatWriter = (
      await createApiKey({ name: 'Support agent', scopes: ['write:chat'] }, authorId)
    ).plainTextKey
    keys.flowEditor = (
      await createApiKey(
        { name: 'Support designer', scopes: ['write:settings', 'write:chat'] },
        authorId
      )
    ).plainTextKey
  }
  if (name === 'opbridges') {
    keys.chatWriter = (
      await createApiKey({ name: 'Chat only', scopes: ['write:chat'] }, authorId)
    ).plainTextKey
    keys.feedbackWriter = (
      await createApiKey({ name: 'Feedback only', scopes: ['write:feedback'] }, authorId)
    ).plainTextKey
    keys.dual = (
      await createApiKey(
        { name: 'Feedback and chat', scopes: ['write:feedback', 'write:chat'] },
        authorId
      )
    ).plainTextKey
  }
  const visitor = createId('principal')
  await db.insert(principal).values({
    id: visitor,
    displayName: 'Conversation visitor',
    type: 'anonymous',
    role: 'user',
    createdAt: now,
  })
  await db.insert(conversations).values({
    channel: 'messenger',
    visitorPrincipalId: visitor,
    subject: 'Synthetic support thread',
  })
}
if (
  forCatalog ||
  [
    'tickets',
    'roles',
    'mixed',
    'resume',
    'opwatch',
    'opsupport',
    'opbridges',
    'opautomation',
    'opissues',
  ].includes(name)
) {
  const [status] = await db.select().from(ticketStatuses).where(eq(ticketStatuses.slug, 'new'))
  const [type] = await db.select().from(ticketTypes).where(eq(ticketTypes.slug, 'customer'))
  await db.insert(tickets).values(
    Array.from({ length: name === 'tickets' ? 23 : 2 }, (_, i) => ({
      title: name + ' issue ' + i,
      requesterPrincipalId: authorId,
      assigneePrincipalId: authorId,
      ticketTypeId: type!.id,
      statusId: status!.id,
    }))
  )
}
if (
  forCatalog ||
  name.startsWith('gaterole') ||
  [
    'languages',
    'publicdocs',
    'opexports',
    'disabled',
    'mixed',
    'resume',
    'rest',
    'german',
    'roles',
    'volume',
    'archives',
    'library',
  ].includes(name)
) {
  const privateId = createId('kb_category')
  const internalGuide = createId('kb_article')
  if (name.startsWith('gaterole')) Object.assign(output, { privateId, internalGuide })
  await db
    .insert(helpCenterCategories)
    .values({ id: privateId, slug: 'team', name: 'Internal', locale, isPublic: false })
  const count = name === 'volume' ? 43 : name === 'library' ? 127 : 3
  const publishedAt = new Date('2024-01-01T00:00:00.000Z')
  await db.insert(helpCenterArticles).values(
    Array.from({ length: count }, (_, i) => ({
      id: i === 0 ? articleId : i === 1 ? internalGuide : createId('kb_article'),
      categoryId: i === 1 ? privateId : categoryId,
      title: i === 0 ? 'First guide' : i === 1 ? 'Internal guide' : 'Draft guide ' + i,
      slug: 'doc-' + i,
      content: 'Body ' + i,
      principalId: authorId,
      locale,
      publishedAt: i < 2 || (name === 'library' && i > 2) ? publishedAt : null,
    }))
  )
  // Seed the real pre-upgrade shape. Drizzle's insert builder also emits
  // DEFAULT for columns that do not exist yet in the older database.
  const changes = Array.from({ length: count }, (_, i) => {
    const id = i === 0 ? entryId : createId('changelog')
    const published = i === 0 ? publishedAt.toISOString() : i === 1 ? '2099-01-01T00:00:00Z' : null
    const notified = i === 0 ? publishedAt.toISOString() : null
    return sql`(${sql.param(id, changelogEntries.id)}, ${'Changes ' + i}, ${'Notes ' + i},
      ${sql.param(authorId, changelogEntries.principalId)}, ${locale},
      ${published}::timestamptz, ${notified}::timestamptz)`
  })
  await db.execute(sql`
    insert into changelog_entries (id, title, content, principal_id, locale, published_at, notified_at)
    values ${sql.join(changes, sql`, `)}`)
  if (forCatalog || name === 'languages') {
    await db.insert(helpCenterArticleTranslations).values({
      articleId,
      locale: 'fr',
      title: 'Premier guide',
      content: 'Bonjour',
      status: 'published',
    })
    await db.insert(changelogEntryTranslations).values({
      changelogEntryId: entryId,
      locale: 'fr',
      title: 'Nouveautés',
      content: 'Publié',
      status: 'published',
    })
  }
}
if (name === 'archives') {
  // A partially full user page followed by more than one page of leads.
  // Timestamp ties also exercise deterministic pagination.
  for (let start = 0; start < 5010; start += 500) {
    const people = Array.from({ length: Math.min(500, 5010 - start) }, (_, i) => ({
      id: createId('user'),
      name: 'Person ' + (i + start),
      email: 'person' + (i + start) + '@example.test',
      isAnonymous: i + start >= 7,
      emailVerified: false,
    }))
    await db.insert(user).values(people)
    await db.insert(principal).values(
      people.map((p) => ({
        id: createId('principal'),
        userId: p.id,
        createdAt: now,
        role: 'user',
        type: p.isAnonymous ? ('anonymous' as const) : ('user' as const),
        contactEmail: p.isAnonymous ? p.email : null,
      }))
    )
  }
  const { buildWorkspaceArchive } = await import('@/lib/server/domains/export/workspace-export')
  const { buffer } = await buildWorkspaceArchive('cli-archives')
  await writeFile(join(process.env.HOME!, 'workspace.zip'), buffer, { flag: 'wx', mode: 0o600 })
}
if (forCatalog) {
  const fullKey = await createApiKey(
    { name: 'All explicit scopes', scopes: [...PERSONAL_KEY_SCOPES] },
    authorId
  )
  keys.every = fullKey.plainTextKey
  const { seedCatalog } = await import('./catalog-seed')
  Object.assign(output, { catalogIds: await seedCatalog(authorId, fullKey.apiKey.principalId) })
}
console.log('CLI_TEST_FIXTURE ' + JSON.stringify(output))
process.exit(0)
