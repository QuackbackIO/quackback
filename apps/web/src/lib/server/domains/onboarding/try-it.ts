/**
 * "Try it" in the launch plan: a teammate tries a module the way a customer
 * meets it, through their own test customer. Trying never counts as a
 * module's first customer (test data is excluded from every win); it records
 * what the teammate did in the setup state's `tried` stamps, which the plan
 * reads. Each stamp is written where the thing happens, so a step finishes
 * however the teammate got there.
 */
import {
  and,
  asc,
  db,
  desc,
  eq,
  isNull,
  posts,
  boards,
  statusComponents,
  type TryItMark,
} from '@/lib/server/db'
import type { ConversationId, PostId, PrincipalId, UserId } from '@quackback/ids'
import { mutateSetupStateAtomic } from '@/lib/server/setup-state'
import { isTestCustomer, isTestPost } from '@/lib/server/test-data'
import { logger } from '@/lib/server/logger'
import type { SupportedLocale } from '@/lib/shared/i18n'

const log = logger.child({ component: 'try-it' })

/** Stamp one thing tried, keeping the first time. True when this call stamped it. */
export async function markTried(mark: TryItMark, at: Date = new Date()): Promise<boolean> {
  const { value } = await mutateSetupStateAtomic((current) => {
    const tried = { ...current.activationMilestones?.tried }
    if (tried[mark]) return { state: current, value: false }
    tried[mark] = at.toISOString()
    return {
      state: { ...current, activationMilestones: { ...current.activationMilestones, tried } },
      value: true,
    }
  })
  if (value) log.info({ mark }, 'launch step tried')
  return value
}

/**
 * After a status change: a test idea given a status is the feedback module
 * tried end to end. Never fails the change it follows.
 */
export async function markTriedForTestPost(postId: PostId): Promise<void> {
  try {
    if (await isTestPost(postId)) await markTried('feedbackStatused')
  } catch (error) {
    log.warn({ err: error }, 'test idea status not recorded')
  }
}

/**
 * After a message on a conversation, given its visitor: recorded only when
 * that is a test customer. The check is cached, so a reply to a real customer
 * costs no read.
 */
export async function markTriedForTestConversation(
  visitorPrincipalId: PrincipalId | null,
  mark: 'supportReplied' | 'agentAnswered'
): Promise<void> {
  try {
    if (await isTestCustomer(visitorPrincipalId)) await markTried(mark)
  } catch (error) {
    log.warn({ err: error, mark }, 'test conversation step not recorded')
  }
}

export interface TryItOwner {
  principalId: PrincipalId
  userId: UserId
  locale: SupportedLocale
}

async function intlFor(locale: SupportedLocale) {
  const { createIntl } = await import('react-intl')
  const { loadMessages } = await import('@/lib/shared/i18n')
  return createIntl({ locale, messages: await loadMessages(locale) })
}

/**
 * The owner's open test idea, or a new one posted as their test customer on
 * the first board the test customer may post to (a public one first). The
 * idea lands in the board's default status, ready to be given another.
 */
export async function startTestPost(
  owner: TryItOwner
): Promise<{ postId: PostId; created: boolean }> {
  const { getOrCreateTestCustomer } = await import('@/lib/server/test-customer')
  const customer = await getOrCreateTestCustomer(owner.principalId, owner.locale)
  const [existing] = await db
    .select({ id: posts.id })
    .from(posts)
    .innerJoin(boards, eq(boards.id, posts.boardId))
    .where(
      and(eq(posts.principalId, customer.id), isNull(posts.deletedAt), isNull(boards.deletedAt))
    )
    .orderBy(desc(posts.createdAt))
    .limit(1)
  if (existing) return { postId: existing.id as PostId, created: false }

  const [{ resolveTestFeedbackActor }, { boardCapabilitiesForActor }, { getDefaultStatus }] =
    await Promise.all([
      import('@/lib/server/test-customer-feedback'),
      import('@/lib/server/policy/posts'),
      import('@/lib/server/domains/statuses/status.service'),
    ])
  const actor = await resolveTestFeedbackActor({
    principalId: customer.id as PrincipalId,
    role: 'user',
    principalType: 'anonymous',
    segmentIds: new Set(),
  })
  if (!actor.testFeedback?.canSubmit) {
    throw new Error('insufficient_permission:post.create')
  }
  const boardRows = await db
    .select({ id: boards.id, access: boards.access })
    .from(boards)
    .where(isNull(boards.deletedAt))
    .orderBy(asc(boards.createdAt))
  const open = boardRows.filter(
    (board) => boardCapabilitiesForActor(actor, board.access, false).canSubmit
  )
  const board = open.find((row) => row.access.view === 'anonymous') ?? open[0]
  if (!board) throw new Error('No board takes a test idea')

  const intl = await intlFor(owner.locale)
  const { createPost } = await import('@/lib/server/domains/posts/post.service')
  const defaultStatus = await getDefaultStatus()
  const post = await createPost(
    {
      boardId: board.id,
      title: intl.formatMessage({
        id: 'onboarding.try.feedback.postTitle',
        defaultMessage: 'Test idea: let me export my data',
      }),
      content: intl.formatMessage({
        id: 'onboarding.try.feedback.postBody',
        defaultMessage:
          'Your test customer posted this so you can see an idea arrive. Give it a status to see how customers hear back. Test ideas never count as customer feedback.',
      }),
      statusId: defaultStatus?.id,
    },
    { principalId: customer.id as PrincipalId, name: customer.displayName ?? undefined, actor }
  )
  await markTried('feedbackPosted')
  return { postId: post.id as PostId, created: true }
}

/**
 * The owner's latest test conversation, or a new one: the test customer asks
 * a question in Messenger, so the AI agent answers it when it is on, and the
 * owner replies from the inbox's Test view.
 */
export async function startTestConversation(
  owner: TryItOwner
): Promise<{ conversationId: ConversationId; created: boolean }> {
  const { getOrCreateTestCustomer, latestTestConversationId } =
    await import('@/lib/server/test-customer')
  const existing = await latestTestConversationId(owner.principalId)
  if (existing) return { conversationId: existing as ConversationId, created: false }
  const customer = await getOrCreateTestCustomer(owner.principalId, owner.locale)
  const intl = await intlFor(owner.locale)
  const { sendVisitorMessage } =
    await import('@/lib/server/domains/conversation/conversation.service')
  const result = await sendVisitorMessage(
    {
      content: intl.formatMessage({
        id: 'onboarding.try.support.message',
        defaultMessage: 'Hi! I’m new here. How do I get started?',
      }),
      visitorLocale: owner.locale,
    },
    { principalId: customer.id as PrincipalId, displayName: customer.displayName },
    {
      principalId: customer.id as PrincipalId,
      role: 'user',
      principalType: 'anonymous',
      segmentIds: new Set(),
    }
  )
  await markTried('supportStarted')
  return { conversationId: result.conversation.id as ConversationId, created: true }
}

/**
 * Send the owner the email subscribers get when an incident is posted, with
 * the workspace's own services, branding and sender. Nothing is published
 * and no subscriber is told: it goes to the owner's address alone.
 */
export async function sendTestStatusEmail(owner: TryItOwner & { email: string }): Promise<void> {
  const [
    { sendStatusIncidentPublishedEmail, isEmailConfigured },
    { emailLocaleFor },
    { buildHookContext },
    { hookOrigins },
    { sectionUrl },
    { STATUS_COMPONENT_STATUS_LABELS, statusLifecycleLabel },
    { componentPublicName, componentReadFilter },
  ] = await Promise.all([
    import('@quackback/email'),
    import('@/lib/server/email/email-locale'),
    import('@/lib/server/events/hook-context'),
    import('@/lib/server/events/hook-origins'),
    import('@/lib/shared/section-links'),
    import('@/lib/server/domains/status/status.labels'),
    import('@/lib/server/policy/status'),
  ])
  if (!isEmailConfigured()) throw new Error('EMAIL_NOT_CONFIGURED')
  const context = await buildHookContext()
  if (!context) throw new Error('Workspace is not set up yet')
  // The first service subscribers can see: a hidden one is never in their email.
  const [component] = await db
    .select({ name: componentPublicName() })
    .from(statusComponents)
    .where(componentReadFilter('public'))
    .orderBy(asc(statusComponents.position), asc(statusComponents.createdAt))
    .limit(1)
  const i18n = await emailLocaleFor(owner.locale)
  const service = component ? String(component.name) : context.workspaceName
  const origins = hookOrigins(context)
  const { resolveSender } = await import('@/lib/server/domains/channel-accounts/sender-resolver')
  const { permittedSendingIdentity } =
    await import('@/lib/server/domains/channel-accounts/outbound-identity')
  const sender = await resolveSender({ surface: 'status' })
  const from = sender?.from
    ? ((await permittedSendingIdentity(sender.from)) ?? undefined)
    : undefined
  const result = await sendStatusIncidentPublishedEmail({
    to: owner.email,
    i18n,
    workspaceName: context.workspaceName,
    incidentTitle: i18n.t(
      {
        id: 'onboarding.try.status.incidentTitle',
        defaultMessage: 'Test: slower responses on {service}',
      },
      { service }
    ),
    impact: 'minor',
    statusLabel: i18n.t({
      id: 'portal.status.lifecycle.investigating',
      defaultMessage: statusLifecycleLabel('investigating'),
    }),
    body: i18n.t({
      id: 'onboarding.try.status.body',
      defaultMessage:
        'This is a test. It is the email your subscribers get when you post an incident. Nothing is wrong, and no one else got it.',
    }),
    affectedComponents: component
      ? [
          {
            name: service,
            status: i18n.t({
              id: 'portal.status.componentStatus.degradedPerformance',
              defaultMessage: STATUS_COMPONENT_STATUS_LABELS.degraded_performance,
            }),
          },
        ]
      : [],
    incidentUrl: sectionUrl('status', '/status', origins),
    unsubscribeUrl: sectionUrl('status', '/status', origins),
    logoUrl: context.logoUrl ?? undefined,
    from,
    fromDisplayName: from ? (sender?.senderName ?? context.workspaceName) : undefined,
  })
  if (!result.sent) throw new Error('The test email could not be sent')
  await markTried('statusEmailSent')
}
