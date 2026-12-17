/**
 * Server functions for the support inbox: the messenger widget channel plus agent-side inbox operations.
 *
 * Visitor-facing portal functions use cookie/site auth (`requireAuth` /
 * `getOptionalAuth`, which deny widget). The widget BFF in `widget/conversation.ts`
 * reuses the same `run*` helpers with `requireWidgetAuth`.
 * Agent-facing functions are gated to team roles and re-checked independently
 * of the admin route guard.
 */
import { z } from 'zod'
import { createServerFn, createServerOnlyFn } from '@tanstack/react-start'
import { InvalidTypeIdError, isValidTypeId } from '@quackback/ids'
import type {
  ConversationId,
  ConversationMessageId,
  PrincipalId,
  PostId,
  BoardId,
  ConversationTagId,
  SegmentId,
  CompanyId,
  TeamId,
  MacroId,
} from '@quackback/ids'
import {
  MAX_CONVERSATION_MESSAGE_LENGTH,
  MAX_CONVERSATION_ATTACHMENTS,
  type ConversationAttachment,
  type ConversationAssistantActivity,
} from '@/lib/shared/conversation/types'
import {
  conversationAttachmentSchema,
  sendMessageSchema,
  conversationIdSchema,
  listMessagesSchema,
  myConversationSchema,
  csatSchema,
  type SendConversationMessageInput,
  type MyConversationInput,
  type ListMessagesInput,
  type CsatInput,
  type ConversationIdInput,
} from '@/lib/shared/schemas/conversation'
import {
  CONVERSATION_SORTS,
  CONVERSATION_ATTRIBUTE_OPERATORS,
} from '@/lib/shared/conversation/views'
import { officeHoursSnapshot } from '@/lib/shared/office-hours'
import type { ConversationPresence } from '@/lib/shared/conversation/presence'
import { realEmail } from '@/lib/shared/anonymous-email'
import { resolveWidgetAssistant } from '@/lib/shared/widget/assistant-presence'
import { inboxChannelFilterSchema } from '@/lib/shared/channels/inbox-filter'
import { AGENT_CONVERSATION_PANELS } from '@/lib/shared/conversation/agent-panels'
import {
  CONVERSATION_STATUSES,
  CONVERSATION_END_REASONS,
  REACTION_EMOJIS,
} from '@/lib/shared/db-types'
import {
  getOptionalAuth,
  requireAuth,
  assertPermission,
  policyActorFromAuth,
  hasAuthCredentials,
  normalizePrincipalType,
  type AuthContext,
} from './auth-helpers'
import { isAccessDeniedError } from './auth-errors'
import { sameLanguage } from '@/lib/shared/content-language'
import { isTranslatable } from '@/lib/shared/conversation/translation'
import { isTeamMember } from '@/lib/shared/roles'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { RequesterTicketDTO, ConversationTicketSummary } from '@/lib/server/domains/tickets'
import { AI_INBOX_BUCKETS } from '@/lib/server/domains/assistant/assistant.involvement'
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import {
  assertConversationVisible,
  visibleConversationIds,
} from '@/lib/server/domains/conversation/conversation-visibility'
import { requireVisibleConversation } from './conversation-access'

const log = logger.child({ component: 'conversation' })

/**
 * The pair's requester-audience ticket for the converged Messages thread
 * header — null when tickets are off, no pair exists, or the ticket isn't the
 * caller's. Never throws: header enrichment must not break the thread load.
 */
async function loadLinkedTicketForVisitor(
  conversationId: ConversationId,
  principalId: PrincipalId
): Promise<RequesterTicketDTO | null> {
  try {
    const { isSupportTicketsEnabled } =
      await import('@/lib/server/domains/settings/settings.support')
    if (!(await isSupportTicketsEnabled())) return null
    // The requester's view of their own ticket, or the narrower view of a
    // customer it was shared with.
    const { getCustomerTicketForConversation } =
      await import('@/lib/server/domains/tickets/customer-ticket-sharing.service')
    return (await getCustomerTicketForConversation(conversationId, principalId))?.ticket ?? null
  } catch (error) {
    log.warn({ err: error, conversation_id: conversationId }, 'linked-ticket enrichment failed')
    return null
  }
}

const listConversationsSchema = z.object({
  status: z.enum(CONVERSATION_STATUSES).optional(),
  priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']).optional(),
  // Assignee queue: 'mine' = the requesting agent, 'unassigned' = no agent yet,
  // 'all'/omitted = no constraint. A custom view can also target a specific
  // teammate — any other value is treated as that teammate's principal id
  // (validated to a real principal id server-side).
  assignee: z.string().max(64).optional(),
  // Per-team inbox: only conversations assigned to this team.
  teamId: z.string().optional(),
  // Inbound source discriminator (e.g. 'widget', 'email').
  source: z.string().max(32).optional(),
  channel: inboxChannelFilterSchema.optional(),
  // "Waiting" scope: only conversations a customer is currently waiting on.
  waitingOnly: z.boolean().optional(),
  // Inbox ordering; omitted = 'recent'. The canonical list lives in shared
  // views so the sort menu and this boundary can never drift.
  sort: z.enum(CONVERSATION_SORTS).optional(),
  search: z.string().max(200).optional(),
  // Filter to conversations carrying ANY of these labels.
  tagIds: z.array(z.string()).optional(),
  // Filter to conversations whose visitor is a member of ANY of these segments.
  segmentIds: z.array(z.string()).optional(),
  // Restrict to conversations whose visitor belongs to this company.
  companyId: z.string().optional(),
  // 'mentions' = only conversations whose internal notes @-mention the
  // requesting agent (the principal is resolved server-side from auth).
  // 'quinn' = only conversations Quackback AI engaged (see the `ai` bucket).
  // 'spam' = the Spam view: only spam-ended conversations (every other scope
  // excludes them).
  // 'created_by_me' = only conversations the requesting agent started (their
  // first message is agent-authored by them).
  // 'test' = only test conversations.
  view: z.enum(['all', 'mentions', 'quinn', 'spam', 'created_by_me', 'test']).optional(),
  // Quackback AI inbox sub-filter by involvement outcome; omitted = any AI-engaged.
  ai: z.enum(['resolved', 'escalated', 'pending']).optional(),
  before: z.string().optional(),
  // Custom-attribute view rules (§C2.7): each ANDs a jsonb predicate against
  // custom_attributes. The key isn't checked against the live registry here —
  // an unknown/archived key just matches nothing, same as any other filter on
  // an absent value; no server-side risk since every value is parameter-bound.
  attributeFilters: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(100),
        operator: z.enum(CONVERSATION_ATTRIBUTE_OPERATORS),
        value: z
          .union([
            z.string().max(500),
            z.number(),
            z.boolean(),
            z.array(z.string().max(200)).max(50),
          ])
          .optional(),
      })
    )
    .optional(),
})

const messageIdSchema = z.object({ messageId: z.string() })

const agentSendSchema = z.object({
  conversationId: z.string(),
  content: z.string().max(MAX_CONVERSATION_MESSAGE_LENGTH).default(''),
  // Rich-composer TipTap doc (inline embeds / images). Sanitized server-side;
  // the plain `content` is the doc's text, kept for previews/notifications/search.
  contentJson: z.unknown().nullable().optional(),
  attachments: z.array(conversationAttachmentSchema).max(MAX_CONVERSATION_ATTACHMENTS).optional(),
  // P2-D.1 inbox translation: the explicit "Send untranslated" fallback a
  // teammate picks after a translated send is blocked (TRANSLATION_FAILED).
  // Bypasses translation entirely for this one send.
  skipTranslation: z.boolean().optional(),
  // The composer's id for this send, repeated when it sends the same draft
  // again after a failure, so a reply that was stored is not stored twice.
  attemptId: z.uuid().optional(),
})

const translateConversationMessagesSchema = z.object({
  conversationId: z.string(),
  messageIds: z.array(z.string()).min(1).max(50),
})

const setInboxTranslationEnabledSchema = z.object({
  conversationId: z.string(),
  enabled: z.boolean(),
})

const startConversationSchema = z.object({
  targetPrincipalId: z.string(),
  content: z.string().max(MAX_CONVERSATION_MESSAGE_LENGTH).default(''),
  // Rich-composer TipTap doc (inline embeds). Sanitized server-side;
  // the plain `content` is the doc's text, kept for previews/notifications/search.
  contentJson: z.unknown().nullable().optional(),
  attachments: z.array(conversationAttachmentSchema).max(MAX_CONVERSATION_ATTACHMENTS).optional(),
})

const agentNoteSchema = z.object({
  conversationId: z.string(),
  // Empty is allowed only with attachments — same rule as replies; the
  // service's validateContent enforces it.
  content: z.string().max(MAX_CONVERSATION_MESSAGE_LENGTH).default(''),
  // TipTap doc from the note editor (carries @-mention nodes). Validated +
  // mention-extracted server-side; omitted for a plain-text note.
  contentJson: z.unknown().nullable().optional(),
  // Image/file attachments on the note (agent-only, same pipeline as replies).
  attachments: z.array(conversationAttachmentSchema).max(MAX_CONVERSATION_ATTACHMENTS).optional(),
})

const setStatusSchema = z.object({
  conversationId: z.string(),
  status: z.enum(CONVERSATION_STATUSES),
})

const snoozeConversationSchema = z.object({
  conversationId: z.string(),
  // ISO wake time, or null = snooze until the customer next replies.
  until: z.string().datetime().nullable(),
})

const endConversationSchema = z.object({
  conversationId: z.string(),
  reason: z.enum(CONVERSATION_END_REASONS),
  note: z.string().max(2000).optional(),
})

const assignSchema = z.object({
  conversationId: z.string(),
  /** null/omitted = unassign; 'me' = the current agent; otherwise a team
   *  member's principal id (validated server-side). */
  assignTo: z.union([z.string(), z.null()]).optional(),
})

const setPrioritySchema = z.object({
  conversationId: z.string(),
  priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']),
})

const messageReactionSchema = z.object({
  messageId: z.string(),
  // Server-side allowlist: reactions are restricted to the curated set so a
  // direct API call can't store arbitrary unicode.
  emoji: z
    .string()
    .refine((e) => (REACTION_EMOJIS as readonly string[]).includes(e), 'Unsupported reaction'),
})

const messageFlagSchema = z.object({
  messageId: z.string(),
  flagged: z.boolean(),
})

const markUnreadFromMessageSchema = z.object({
  conversationId: z.string(),
  messageId: z.string(),
})

async function assertConversationsEnabled(principalId: PrincipalId): Promise<void> {
  const { isConversationsEnabledFor } =
    await import('@/lib/server/domains/settings/settings.support')
  if (!(await isConversationsEnabledFor(principalId))) {
    throw new ForbiddenError('CONVERSATIONS_NOT_ENABLED', 'Conversations are not enabled')
  }
}

/**
 * Shared gate for visitor-facing conversation endpoints: conversations must be
 * reachable. Portal-site callers also need portal access; widget-scoped
 * sessions (Bearer BFF) do not — the host app already admitted them.
 * Team members bypass the portal check (admin inbox).
 */
async function assertVisitorConversationAccess(ctx: AuthContext): Promise<void> {
  await assertConversationsEnabled(ctx.principal.id)
  if (isTeamMember(ctx.principal.role) || ctx.scope === 'widget') return
  const { resolvePortalAccessForRequest } = await import('./portal-access')
  const access = await resolvePortalAccessForRequest()
  if (!access.granted) throw new ForbiddenError('PORTAL_ACCESS_REQUIRED', 'Portal access required')
}

// ── Visitor functions ────────────────────────────────────────────────────

/** A rating tapped on a csat block while the conversation is open: nothing was stored. */
export type SendRatingRefusal = { ok: false; code: 'CSAT_CONVERSATION_OPEN' }

/** Send a visitor message; creates the conversation on the first message. */
export const runSendConversationMessage = createServerOnlyFn(
  async function runSendConversationMessage(ctx: AuthContext, data: SendConversationMessageInput) {
    await assertVisitorConversationAccess(ctx)

    // Visitor-only ingress checks (agents send via sendAgentMessageFn).
    if (!isTeamMember(ctx.principal.role)) {
      // Blocked people cannot send (support platform §4.6). The same
      // isBlocked read backs the widget identify gate and, per the integrator
      // TODO in blocking.ts, the email-inbound boundary.
      const { isBlocked } = await import('@/lib/server/domains/principals/blocking')
      if (await isBlocked(ctx.principal.id)) {
        throw new ForbiddenError('BLOCKED', 'You are not able to send messages here.')
      }

      // "Prevent replies to closed conversations" (§4.3) — Messenger/portal
      // only, opt-in. When on, a visitor reply to a CLOSED thread is refused
      // rather than reopening it. Email replies bypass this: they arrive via
      // conversation.email-inbound.service.ts (a different boundary that never
      // reaches this function) and ALWAYS reopen, the only viable behavior on
      // email mid-thread.
      //
      // SF3 carve-out: a MATCHED structured reply (a post-close CSAT rating,
      // a post-close button tap, ...) is the intended flow, not the customer
      // reopening the thread (see conversation.lifecycle.ts's
      // applyVisitorReopenStatus) — this gate must not reject it just
      // because the conversation happens to be closed. The match is
      // resolved the SAME way sendVisitorMessage itself will (below), not
      // just "a blockReply is present on the payload": a forged/stale/
      // unmatched one is functionally an ordinary free-text reply and must
      // still be refused here like any other.
      if (data.conversationId) {
        const { getMessengerConfig } = await import('@/lib/server/domains/settings/settings.widget')
        const messenger = await getMessengerConfig()
        if (messenger.preventRepliesWhenClosed) {
          // The visitor's own thread, or a ticket thread shared with them: the
          // setting holds for everyone who writes on it.
          const { getConversationForCustomer } =
            await import('@/lib/server/domains/conversation/conversation.query')
          const { conversation } = await getConversationForCustomer(
            data.conversationId as ConversationId,
            ctx.principal.id
          )
          if (conversation?.status === 'closed') {
            const matchedBlockReply = data.blockReply
              ? await (async () => {
                  const { resolveVisitorBlockReply } =
                    await import('@/lib/server/domains/conversation/conversation.service')
                  return resolveVisitorBlockReply(
                    data.conversationId as ConversationId,
                    data.blockReply!
                  )
                })()
              : null
            if (!matchedBlockReply) {
              throw new ConflictError(
                'CONVERSATION_CLOSED',
                'This conversation has been closed. Please start a new one.'
              )
            }
          }
        }
      }

      // Throttle per principal: bounds write/notify fanout and runaway
      // conversation creation.
      const { assertConversationSendRate } =
        await import('@/lib/server/domains/conversation/conversation.ratelimit')
      await assertConversationSendRate(ctx.principal.id)
    }

    const actor = await policyActorFromAuth(ctx)

    const { sendVisitorMessage, CSAT_CONVERSATION_OPEN } =
      await import('@/lib/server/domains/conversation/conversation.service')
    try {
      return await sendVisitorMessage(
        {
          conversationId: data.conversationId as ConversationId | undefined,
          content: data.content,
          attachments: data.attachments as ConversationAttachment[] | undefined,
          blockReply: data.blockReply,
          visitorLocale: data.locale,
        },
        {
          principalId: ctx.principal.id,
          displayName: ctx.user.name,
          avatarUrl: ctx.user.image,
          email: ctx.user.email,
        },
        actor,
        (data.contentJson ?? null) as import('@/lib/shared/db-types').TiptapContent | null
      )
    } catch (err) {
      // A rating tapped while the conversation is open: returned as a value
      // (a thrown typed error reaches the client without its code), so the
      // surface can say so and keep the rating block tappable.
      if (err instanceof ConflictError && err.code === CSAT_CONVERSATION_OPEN) {
        return { ok: false, code: CSAT_CONVERSATION_OPEN } satisfies SendRatingRefusal
      }
      throw err
    }
  }
)

export const sendConversationMessageFn = createServerFn({ method: 'POST' })
  .validator(sendMessageSchema)
  .handler(async ({ data }) => {
    return runSendConversationMessage(await requireAuth(), data)
  })

/**
 * The team's availability verdict (live presence + office-hours snapshot),
 * WITHOUT loading the conversation or messages. Workspace-global — no visitor auth
 * needed. The widget polls this to keep the online/offline indicator fresh, and
 * the widget loader calls it server-side to SSR-seed the same value so the first
 * paint matches what the poll reports.
 *
 * The database reads stay INSIDE the handler so the server-fn transform strips
 * them — and their transitive `postgres` import — from the client bundle. A
 * plain exported helper holding these dynamic imports would leak the database
 * stack client-side and trip `vite.config.ts`'s import protection, so callers
 * (incl. the loader) must go through this fn.
 */
export const runGetConversationPresence = createServerOnlyFn(
  async function runGetConversationPresence(): Promise<ConversationPresence> {
    const { getOfficeHoursSchedule } =
      await import('@/lib/server/domains/settings/settings.office-hours')
    const { isAnyAgentAvailable } = await import('@/lib/server/realtime/presence')
    const [schedule, agentsOnline] = await Promise.all([
      getOfficeHoursSchedule(),
      isAnyAgentAvailable(),
    ])
    return {
      agentsOnline,
      // withinOfficeHours + (when closed) the ISO instant we're next back.
      ...officeHoursSnapshot(schedule, new Date()),
    }
  }
)

export const getConversationPresenceFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<ConversationPresence> => {
    return runGetConversationPresence()
  }
)

/**
 * Teammate avatars for the widget Home header cluster. Workspace-global and
 * public-safe by construction — the domain query exposes only name + image for
 * genuine teammates (never portal users, anonymous visitors, or service
 * principals), so no visitor auth is needed.
 */
export const runGetWidgetTeamAvatars = createServerOnlyFn(
  async function runGetWidgetTeamAvatars(): Promise<{ name: string; avatarUrl: string | null }[]> {
    const { listTeamAvatars } = await import('@/lib/server/domains/principals/principal.service')
    return listTeamAvatars(3)
  }
)

export const getWidgetTeamAvatarsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ name: string; avatarUrl: string | null }[]> => {
    return runGetWidgetTeamAvatars()
  }
)

/** The current visitor's active conversation + first page of messages. */
export const runGetMyConversation = createServerOnlyFn(async function runGetMyConversation(
  ctx: AuthContext | null,
  data: MyConversationInput
) {
  const { getMessengerConfig, getWidgetConfig } =
    await import('@/lib/server/domains/settings/settings.widget')
  const { supportTeamName } = await import('@/lib/shared/support-contact-name')
  const { resolveReplyTime } = await import('@/lib/shared/widget/reply-time')
  const { isConversationsEnabledFor } =
    await import('@/lib/server/domains/settings/settings.support')
  const { getSettings } = await import('./workspace')
  const { isEmailConfigured } = await import('@quackback/email')
  const { canEmailVisitor } = await import('@/lib/shared/conversation/reply-capability')
  const { widgetTranslationFor } = await import('@/lib/shared/widget/translations')
  const { assistantConfigSchema, DEFAULT_ASSISTANT_CONFIG } =
    await import('@/lib/shared/assistant/config')
  const { assistantLiveness } = await import('@/lib/server/domains/assistant/assistant-liveness')
  const messengerConfigRead = getMessengerConfig()
  // The same verdict that decides whether a turn runs, so the thread never
  // fronts with an AI that will not answer. A failed check fronts the team.
  // It runs alongside the other reads, and may reuse an allowance answer from
  // the last few seconds: every widget open reads it, and the turn re-checks.
  const assistantLiveRead = messengerConfigRead
    .then((messenger) => assistantLiveness(messenger, { reuseRecentAllowance: true }))
    .then(
      (liveness) => liveness === 'live',
      (err: unknown) => {
        log.warn({ err }, 'assistant liveness check failed; the team fronts the thread')
        return false
      }
    )
  const [enabled, messengerConfig, appSettings, widgetConfig, assistantLive] = await Promise.all([
    isConversationsEnabledFor(ctx?.principal.id),
    messengerConfigRead,
    getSettings(),
    getWidgetConfig(),
    assistantLiveRead,
  ])
  // Per-locale copy override for this visitor's language (base copy is the
  // fallback).
  const t = widgetTranslationFor(widgetConfig.translations, data?.locale)
  const emailConfigured = isEmailConfigured()
  const parsedAssistantConfig = assistantConfigSchema.safeParse(appSettings?.assistantConfig)
  const assistantIdentity = parsedAssistantConfig.success
    ? parsedAssistantConfig.data.identity
    : DEFAULT_ASSISTANT_CONFIG.identity
  // Note: team-availability presence is NOT returned here. The widget reads it
  // from the shared useConversationPresence query (getConversationPresenceFn) so every surface
  // agrees and only one poll runs — this fn is just the visitor's thread.
  const base = {
    enabled,
    welcomeMessage: t.welcomeMessage || messengerConfig.welcomeMessage || null,
    offlineMessage: t.offlineMessage || messengerConfig.offlineMessage || null,
    // Falls back to the workspace name (as the settings help text promises)
    // when no team name is set. The same name stands in for an API key's
    // messages (principal-display.ts).
    teamName: supportTeamName(messengerConfig.teamName, appSettings?.name),
    // How quickly the team usually replies: the thread header and the
    // reply-time caption word their expectation from it.
    replyTime: resolveReplyTime(messengerConfig.replyTime),
    // AI-assistant display identity: fronts new conversations (greeting
    // author + thread header) only while the agent answers; otherwise the
    // team fronts them.
    assistant: resolveWidgetAssistant(assistantLive, assistantIdentity),
    // Whether we already have a contact email for this visitor.
    visitorHasEmail: false,
    // Whether an offline reply could actually reach this visitor by email —
    // the widget shows a non-promising offline message when false.
    canEmailVisitor: canEmailVisitor({ emailConfigured, visitorHasEmail: false }),
    // Whether a visitor reply reopens a closed conversation. False when the
    // workspace prevents replies to closed conversations: the send is refused
    // (CONVERSATION_CLOSED), so the thread says to start a new one instead.
    reopensOnReply: !messengerConfig.preventRepliesWhenClosed,
    // Whether the surfaced conversation is closed (read-only) — the widget
    // then offers "start a new conversation" instead of a composer (P1.9).
    isReadOnly: false,
    // The pair's ticket (converged Messages surface): the thread header
    // card renders when this is set. Overridden on the loaded-thread path.
    linkedTicket: null as RequesterTicketDTO | null,
    // How the caller reaches the loaded thread: their own, or a customer
    // ticket shared with them (they reply, but never answer its blocks or
    // rate it). Overridden on the loaded-thread path.
    viewerRole: 'owner' as 'owner' | 'participant',
    // The caller's principal, so a shared thread can tell their own messages
    // from another customer's. Null until a thread is loaded.
    viewerPrincipalId: null as string | null,
    // Whether the in-thread ticket form asks for an email. Only an anonymous
    // visitor with no contact email on file must give one to file a ticket
    // (the same check the create runs); everyone else is never asked.
    ticketFormAsksEmail: true,
  }

  if (!enabled || !ctx?.principal) {
    return { ...base, conversation: null, messages: [], hasMore: false }
  }

  // Portal-site visitors need portal access (degrade to greeting-only).
  // Widget-scoped sessions skip that — the host app already admitted them.
  if (!isTeamMember(ctx.principal.role) && ctx.scope !== 'widget') {
    const { resolvePortalAccessForRequest } = await import('./portal-access')
    const access = await resolvePortalAccessForRequest()
    if (!access.granted) {
      return { ...base, conversation: null, messages: [], hasMore: false }
    }
  }

  const { requesterHasContactChannel } =
    await import('@/lib/server/domains/tickets/requester.service')
  base.ticketFormAsksEmail = !(await requesterHasContactChannel({
    principalId: ctx.principal.id,
    principalType: normalizePrincipalType(ctx.principal.type),
  }))

  const target = data?.conversationId

  // "New conversation": config + greeting, no thread. The first send creates
  // it (sendVisitorMessage with no conversationId).
  if (target === null) {
    const visitorHasEmail = Boolean(realEmail(ctx.user?.email))
    return {
      ...base,
      visitorHasEmail,
      canEmailVisitor: canEmailVisitor({ emailConfigured, visitorHasEmail }),
      conversation: null,
      messages: [],
      hasMore: false,
    }
  }

  const {
    getActiveConversationForVisitor,
    getConversationForCustomer,
    conversationToDTO,
    participantConversationToDTO,
    listMessages,
  } = await import('@/lib/server/domains/conversation/conversation.query')

  // A specific thread (history row / ?c= deep link: their own, or a ticket
  // shared with them) or the active one (default: always their own).
  const active = target
    ? await getConversationForCustomer(target as ConversationId, ctx.principal.id).catch(
        (error: unknown) => {
          // A truncated link has the same greeting as an unknown id. A real
          // read failure must still block sending until the retry succeeds.
          if (error instanceof InvalidTypeIdError) {
            return { conversation: null, isReadOnly: false, role: null }
          }
          throw error
        }
      )
    : { ...(await getActiveConversationForVisitor(ctx.principal.id)), role: 'owner' as const }
  const conversation = active.conversation
  const viewerRole = active.role === 'participant' ? 'participant' : 'owner'
  // Anonymous visitors carry a synthetic placeholder email — it must not count
  // as a real address (else the widget promises an email reply it can't send).
  const visitorHasEmail =
    Boolean(realEmail(ctx.user?.email)) || Boolean(realEmail(conversation?.visitorEmail))
  const canEmail = canEmailVisitor({ emailConfigured, visitorHasEmail })
  if (!conversation) {
    return {
      ...base,
      visitorHasEmail,
      canEmailVisitor: canEmail,
      conversation: null,
      messages: [],
      hasMore: false,
    }
  }

  const [dto, page, linkedTicket] = await Promise.all([
    viewerRole === 'participant'
      ? participantConversationToDTO(conversation, ctx.principal.id)
      : conversationToDTO(conversation, 'visitor'),
    listMessages(conversation.id),
    loadLinkedTicketForVisitor(conversation.id, ctx.principal.id),
  ])
  return {
    ...base,
    visitorHasEmail,
    canEmailVisitor: canEmail,
    isReadOnly: active.isReadOnly,
    conversation: dto,
    messages: page.messages,
    hasMore: page.hasMore,
    linkedTicket,
    viewerRole,
    viewerPrincipalId: ctx.principal.id as string,
  }
})

export const getMyConversationFn = createServerFn({ method: 'GET' })
  .validator(myConversationSchema)
  .handler(async ({ data }) => {
    const ctx = hasAuthCredentials() ? await getOptionalAuth() : null
    return runGetMyConversation(ctx, data)
  })

/**
 * The current visitor's own conversations (newest-first) so they can browse and
 * resume prior threads — useful once an anonymous visitor identifies and their
 * history is merged onto the account (P2.4). Visitor-side DTOs (no agent-only
 * fields). Returns an empty list rather than throwing on the bootstrap path.
 */
export const runGetMyConversations = createServerOnlyFn(async function runGetMyConversations(
  ctx: AuthContext | null
) {
  const empty = {
    conversations: [],
    linkedTickets: {} as Record<string, ConversationTicketSummary>,
    sharedConversationIds: [] as string[],
  }
  const { isConversationsEnabledFor } =
    await import('@/lib/server/domains/settings/settings.support')
  if (!ctx?.principal || !(await isConversationsEnabledFor(ctx.principal.id))) return empty

  if (!isTeamMember(ctx.principal.role) && ctx.scope !== 'widget') {
    const { resolvePortalAccessForRequest } = await import('./portal-access')
    const access = await resolvePortalAccessForRequest()
    if (!access.granted) return empty
  }

  // Their own conversations plus the customer tickets shared with them.
  const { listConversationsForCustomer } =
    await import('@/lib/server/domains/conversation/conversation.query')
  const { isSupportTicketsEnabled } = await import('@/lib/server/domains/settings/settings.support')
  // With tickets on, a paired row sorts and shows by its ticket's latest
  // customer-visible change when that is later than its last message, the
  // same time the Tickets tab uses. With tickets off no row shows a ticket,
  // so every row keeps its last-message time.
  // Best-effort like the enrichment below: a failed read must not break the list.
  const ticketsEnabled = await isSupportTicketsEnabled().catch((error: unknown) => {
    log.warn({ err: error }, 'support tickets setting read failed for the conversation list')
    return false
  })
  // The caller's own conversations plus the shared ticket threads they were
  // given (`sharedIds`), each from their point of view.
  const { conversations, sharedIds } = await listConversationsForCustomer(ctx.principal.id, 50, {
    ticketActivity: ticketsEnabled,
  })

  // Converged Messages surface: decorate paired rows with their ticket's
  // stage chip + reference. The row's displayed state keys off the TICKET
  // stage (pair-state rule) — clients read this map by conversation id.
  // Best-effort like the thread header: enrichment must not break the list.
  let linkedTickets: Record<string, ConversationTicketSummary> = {}
  try {
    if (conversations.length > 0 && ticketsEnabled) {
      const { getCustomerTicketSummaries } =
        await import('@/lib/server/domains/tickets/customer-ticket-sharing.service')
      const map = await getCustomerTicketSummaries(
        conversations.map((c) => c.id),
        ctx.principal.id
      )
      linkedTickets = Object.fromEntries(map)
    }
  } catch (error) {
    log.warn({ err: error }, 'linked-ticket list enrichment failed')
  }

  return { conversations, linkedTickets, sharedConversationIds: sharedIds as string[] }
})

export const getMyConversationsFn = createServerFn({ method: 'GET' }).handler(async () => {
  const ctx = hasAuthCredentials() ? await getOptionalAuth() : null
  return runGetMyConversations(ctx)
})

/**
 * Total unread across ALL of the caller's conversations — the messenger badge
 * aggregate (the launcher/tab shows one number, not the most-recent thread's).
 * Same gating as getMyConversationsFn: portal access for non-team callers;
 * returns 0 when conversations are off or the caller is unauthenticated.
 * Converged Messages: this IS the complete customer unread truth — every
 * customer-visible message (ticket pairs included) is conversation-parented,
 * so there is nothing left to fold in; `total` survives only as wire-shape
 * stability.
 */
export const runGetMessengerUnread = createServerOnlyFn(async function runGetMessengerUnread(
  ctx: AuthContext | null
) {
  const zero = { conversations: 0, total: 0, newestReplyId: null as string | null }
  const { isConversationsEnabledFor } =
    await import('@/lib/server/domains/settings/settings.support')
  if (!ctx?.principal || !(await isConversationsEnabledFor(ctx.principal.id))) return zero

  if (!isTeamMember(ctx.principal.role) && ctx.scope !== 'widget') {
    const { resolvePortalAccessForRequest } = await import('./portal-access')
    const access = await resolvePortalAccessForRequest()
    if (!access.granted) return zero
  }

  const { summarizeVisitorUnreadReplies } =
    await import('@/lib/server/domains/conversation/conversation.query')
  const unread = await summarizeVisitorUnreadReplies(ctx.principal.id)
  // The newest unread reply lets the widget tell a new reply from a read
  // one when the total stays the same.
  return { conversations: unread.count, total: unread.count, newestReplyId: unread.newestId }
})

/** Longest reply text the preview carries, in code points. */
const REPLY_PREVIEW_MAX_TEXT = 2000
/** Longest text of a reply reported to the host outside the card. */
const RECENT_REPLY_MAX_TEXT = 280

/** Plain text of at most `max` code points, ending in an ellipsis when cut. */
function capText(text: string, max: number): string {
  const chars = Array.from(text.trim())
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('')}…`
}

/** A reply author as the customer sees them. */
interface ReplyAuthorDTO {
  /** Null when the reply shows as the team, or its author has no name. */
  name: string | null
  avatarUrl: string | null
}

/** The newest unread replies for the reply preview above the closed launcher. */
export interface ReplyPreviewDTO {
  conversationId: ConversationId
  /** The newest reply's author. */
  author: ReplyAuthorDTO
  /** The support team's name, falling back to the workspace name. */
  teamName: string | null
  /** The newest author's latest run of unread replies (counted up to 20);
   *  may exceed `messages`. */
  count: number
  /** The newest of that run, oldest first, at most three. Plain text; empty
   *  text is a reply with only attachments. */
  messages: Array<{ id: ConversationMessageId; text: string; createdAt: string }>
  /** Every conversation's newest unread replies, at most 20, oldest first,
   *  each with its own author and a short text: the host reports each once. */
  recent: Array<{
    id: ConversationMessageId
    conversationId: ConversationId
    author: ReplyAuthorDTO
    text: string
  }>
}

/**
 * The widget visitor's newest unread replies: the card's replies from the
 * conversation with the newest one, and a bounded list across every
 * conversation for the host's message event. Widget sessions only. Null
 * when conversations are off, nothing is unread, or there is no widget
 * session.
 */
export const runGetReplyPreview = createServerOnlyFn(async function runGetReplyPreview(
  ctx: AuthContext | null
): Promise<ReplyPreviewDTO | null> {
  if (!ctx?.principal || ctx.scope !== 'widget') return null
  const { isConversationsEnabledFor } =
    await import('@/lib/server/domains/settings/settings.support')
  if (!(await isConversationsEnabledFor(ctx.principal.id))) return null

  const { listVisitorUnreadReplies } =
    await import('@/lib/server/domains/conversation/conversation.query')
  // Enough of the conversation to count the newest author's run.
  const replies = await listVisitorUnreadReplies(ctx.principal.id, 20)
  if (!replies) return null

  const { loadAuthors, getSupportTeamName } =
    await import('@/lib/server/domains/principals/principal-display')
  const { contentPreview } = await import('@/lib/shared/utils/string')
  const { mentionDirectivesToText } = await import('@/lib/server/markdown-tiptap')
  const [authors, teamName] = await Promise.all([
    // The card's replies share the newest one's author.
    loadAuthors(
      [replies.messages[replies.messages.length - 1], ...replies.recent].map((m) => m.principalId),
      { forCustomer: true }
    ),
    getSupportTeamName(),
  ])
  const authorOf = (principalId: PrincipalId | null): ReplyAuthorDTO => {
    const author = principalId ? authors.get(principalId) : undefined
    // An author shown as the team reads as the team alone, never "Acme from Acme".
    const name = author?.displayName && author.displayName !== teamName ? author.displayName : null
    return { name, avatarUrl: name ? (author?.avatarUrl ?? null) : null }
  }
  const textOf = (m: { content: string; cited: boolean }, max: number) => {
    // The host page sees this text too, so a teammate mention reads as @Label,
    // never the directive holding the principal id.
    const content = mentionDirectivesToText(m.content)
    // An assistant reply's [n] source markers mean nothing without the list.
    return capText(contentPreview(m.cited ? content.replace(/\s?\[\d+\]/g, '') : content), max)
  }

  // The card credits every bubble to one author, so it keeps only the newest
  // author's latest run of replies.
  const newest = replies.messages[replies.messages.length - 1]
  let start = replies.messages.length - 1
  while (start > 0 && replies.messages[start - 1].principalId === newest.principalId) start--
  const run = replies.messages.slice(start)
  return {
    conversationId: replies.conversationId,
    author: authorOf(newest.principalId),
    teamName,
    count: run.length,
    messages: run.slice(-3).map((m) => ({
      id: m.id,
      text: textOf(m, REPLY_PREVIEW_MAX_TEXT),
      createdAt: m.createdAt.toISOString(),
    })),
    recent: replies.recent.map((m) => ({
      id: m.id,
      conversationId: m.conversationId,
      author: authorOf(m.principalId),
      text: textOf(m, RECENT_REPLY_MAX_TEXT),
    })),
  }
})

export const getMessengerUnreadFn = createServerFn({ method: 'GET' }).handler(async () => {
  const ctx = hasAuthCredentials() ? await getOptionalAuth() : null
  return runGetMessengerUnread(ctx)
})

/** Older messages for a conversation the caller can view (keyset pagination). */
export const runListConversationMessages = createServerOnlyFn(
  async function runListConversationMessages(ctx: AuthContext, data: ListMessagesInput) {
    await assertVisitorConversationAccess(ctx)
    const actor = await policyActorFromAuth(ctx)
    const { listMessages, enrichMessagesForAgent } =
      await import('@/lib/server/domains/conversation/conversation.query')
    const conversation = await assertConversationVisible(
      data.conversationId as ConversationId,
      actor
    )
    // The thread's current status and rating ride along, so a surface that
    // refetches to catch up (a stream that just opened, or a poll) also
    // learns of a close or reopen it had no event for.
    const state = { status: conversation.status, csatRating: conversation.csatRating }
    const isTeam = isTeamMember(ctx.principal.role)
    // Agents keep seeing internal notes when paging older messages; visitors never do.
    // CONVERGENCE PHASE 0: the team branch also folds the linked customer
    // ticket's legacy rows into the page when the caller may open it
    // (linkedTicketViewer — see
    // listMessages); the visitor branch stays conversation-only in Phase 0.
    // The agent-only `postSuggestions`/`pendingActionPointers`/`translatedFromPointers`
    // maps are pulled out here so they're consumed by the enrichment and never
    // serialized into the response (translatedFromPointers especially — it carries
    // a teammate's pre-translation original, never meant for the visitor).
    const { postSuggestions, pendingActionPointers, translatedFromPointers, ...page } =
      await listMessages(data.conversationId as ConversationId, {
        before: data.before,
        includeInternal: isTeam,
        linkedTicketViewer: isTeam ? actor : undefined,
      })
    // Team members get the agent-only reaction/flag/suggestion/pending-action
    // enrichment on older messages too; the visitor path returns the clean base DTOs.
    if (isTeam) {
      return {
        ...page,
        ...state,
        messages: await enrichMessagesForAgent(
          page.messages,
          ctx.principal.id,
          postSuggestions,
          pendingActionPointers,
          translatedFromPointers
        ),
      }
    }
    return { ...page, ...state }
  }
)

export const listConversationMessagesFn = createServerFn({ method: 'GET' })
  .validator(listMessagesSchema)
  .handler(async ({ data }) => {
    return runListConversationMessages(await requireAuth(), data)
  })

/**
 * Export a conversation as a markdown transcript (agent-only — the transcript
 * includes internal notes). Pages the full history oldest-first and renders it
 * with the pure transcript renderer. Returns the file body for the client to
 * download; nothing is written server-side.
 */
export const exportConversationTranscriptFn = createServerFn({ method: 'GET' })
  .validator((d: unknown) => z.object({ conversationId: z.string() }).parse(d))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    // Belt-and-suspenders with the permission gate: internal notes must never
    // reach a non-team principal, whatever a custom role was granted.
    if (!isTeamMember(ctx.principal.role)) {
      throw new ForbiddenError('FORBIDDEN', 'Only team members can export a transcript')
    }
    const conversationId = data.conversationId as ConversationId
    const actor = await policyActorFromAuth(ctx)
    const conversation = await assertConversationVisible(conversationId, actor)
    const { listMessages } = await import('@/lib/server/domains/conversation/conversation.query')

    // Assemble the full history oldest-first. Each page (before-cursor) is a
    // block older than the last, so prepend it. Bounded loop — even a very
    // long thread is only a handful of 100-message pages.
    const all: Awaited<ReturnType<typeof listMessages>>['messages'] = []
    let before: string | undefined
    for (let i = 0; i < 500; i++) {
      const page = await listMessages(conversationId, {
        includeInternal: true,
        limit: 100,
        before,
      })
      all.unshift(...page.messages)
      if (!page.hasMore || !page.nextCursor) break
      before = page.nextCursor
    }

    const { renderConversationTranscript } =
      await import('@/lib/server/domains/conversation/conversation.transcript')
    const content = renderConversationTranscript(
      {
        id: conversationId,
        subject: conversation.subject,
        status: conversation.status,
        channel: conversation.channel,
        createdAt: conversation.createdAt,
      },
      all
    )
    return { filename: `conversation-${conversationId}.md`, content, mimeType: 'text/markdown' }
  })

/** Mark a conversation read up to now for the caller's side. */
export const runMarkConversationRead = createServerOnlyFn(async function runMarkConversationRead(
  ctx: AuthContext,
  data: ConversationIdInput
) {
  await assertVisitorConversationAccess(ctx)
  const actor = await policyActorFromAuth(ctx)
  // The service derives the side from the actor's relationship to the
  // conversation (a team member in a thread they own is the visitor).
  const { markConversationRead } =
    await import('@/lib/server/domains/conversation/conversation.service')
  await markConversationRead(data.conversationId as ConversationId, actor)
  return { ok: true as const }
})

export const markConversationReadFn = createServerFn({ method: 'POST' })
  .validator(conversationIdSchema)
  .handler(async ({ data }) => {
    return runMarkConversationRead(await requireAuth(), data)
  })

/** Broadcast that the caller is typing (ephemeral; client-throttled). */
export const runSendConversationTyping = createServerOnlyFn(
  async function runSendConversationTyping(ctx: AuthContext, data: ConversationIdInput) {
    await assertVisitorConversationAccess(ctx)
    const actor = await policyActorFromAuth(ctx)
    // Side derived in the service from conversation ownership, not role.
    const { signalTyping } = await import('@/lib/server/domains/conversation/conversation.service')
    await signalTyping(data.conversationId as ConversationId, actor)
    return { ok: true as const }
  }
)

export const sendConversationTypingFn = createServerFn({ method: 'POST' })
  .validator(conversationIdSchema)
  .handler(async ({ data }) => {
    return runSendConversationTyping(await requireAuth(), data)
  })

/** What a CSAT submit answers: recorded, or refused because the conversation is open again. */
export type SubmitCsatResult = { ok: true } | { ok: false; code: 'CSAT_CONVERSATION_OPEN' }

/**
 * Submit a CSAT rating for a conversation (visitor only). A rating is accepted
 * only once the conversation is closed; the refusal for an open one is
 * returned as a value (a thrown typed error reaches the client without its
 * code), so the surface can quietly put its rating prompt away.
 */
export const runSubmitCsat = createServerOnlyFn(async function runSubmitCsat(
  ctx: AuthContext,
  data: CsatInput
): Promise<SubmitCsatResult> {
  await assertVisitorConversationAccess(ctx)
  const actor = await policyActorFromAuth(ctx)
  const { recordCsat, CSAT_CONVERSATION_OPEN } =
    await import('@/lib/server/domains/conversation/conversation.service')
  try {
    await recordCsat(data.conversationId as ConversationId, data.rating, data.comment, actor)
  } catch (err) {
    if (err instanceof ConflictError && err.code === CSAT_CONVERSATION_OPEN) {
      return { ok: false, code: CSAT_CONVERSATION_OPEN }
    }
    throw err
  }
  return { ok: true }
})

export const submitCsatFn = createServerFn({ method: 'POST' })
  .validator(csatSchema)
  .handler(async ({ data }) => {
    return runSubmitCsat(await requireAuth(), data)
  })

const agentAvailabilitySchema = z.object({ availability: z.enum(['online', 'away']) })

/** Agent action: set my manual chat availability ('online' | 'away'). */
export const setAgentAvailabilityFn = createServerFn({ method: 'POST' })
  .validator(agentAvailabilitySchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    const { setAgentAvailability } = await import('@/lib/server/realtime/presence')
    await setAgentAvailability(ctx.principal.id, data.availability)
    return { availability: data.availability }
  })

/** Mint a short-lived token authorizing this principal's SSE stream. */
export const runMintConversationStreamToken = createServerOnlyFn(
  async function runMintConversationStreamToken(ctx: AuthContext) {
    await assertVisitorConversationAccess(ctx)
    const { mintStreamToken } = await import('@/lib/server/realtime/stream-token')
    return { token: mintStreamToken(ctx.principal.id, ctx.scope) }
  }
)

export const mintConversationStreamTokenFn = createServerFn({ method: 'GET' }).handler(async () => {
  return runMintConversationStreamToken(await requireAuth())
})

const editMessageSchema = z.object({
  messageId: z.string(),
  content: z.string().max(MAX_CONVERSATION_MESSAGE_LENGTH).default(''),
  contentJson: z.unknown().nullable().optional(),
})

/** Replace the body of a message the caller authored. */
export const editConversationMessageFn = createServerFn({ method: 'POST' })
  .validator(editMessageSchema)
  .handler(async ({ data }) => {
    // The permission depends on the message (reply or note, conversation or
    // ticket), so the service checks it once the row is loaded.
    const ctx = await requireAuth()
    const actor = await policyActorFromAuth(ctx)
    const { editConversationMessage } =
      await import('@/lib/server/domains/conversation/conversation.edit')
    return editConversationMessage(
      data.messageId as ConversationMessageId,
      data.content,
      (data.contentJson ?? null) as import('@/lib/shared/db-types').TiptapContent | null,
      actor
    )
  })

/** Add files to a message the caller sent (the same rule as editing it). */
export const addMessageAttachmentsFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      messageId: z.string(),
      attachments: z.array(conversationAttachmentSchema).min(1).max(MAX_CONVERSATION_ATTACHMENTS),
    })
  )
  .handler(async ({ data }) => {
    // The permission depends on the message, so the service checks it once
    // the row is loaded (as editConversationMessageFn does).
    const ctx = await requireAuth()
    const actor = await policyActorFromAuth(ctx)
    const { addMessageAttachments } =
      await import('@/lib/server/domains/conversation/conversation.attachments')
    return addMessageAttachments(data.messageId as ConversationMessageId, data.attachments, actor)
  })

/** Remove one file from a message the caller sent, by position and name. */
export const removeMessageAttachmentFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      messageId: z.string(),
      index: z.number().int().nonnegative(),
      name: z.string().max(255),
    })
  )
  .handler(async ({ data }) => {
    const ctx = await requireAuth()
    const actor = await policyActorFromAuth(ctx)
    const { removeMessageAttachment } =
      await import('@/lib/server/domains/conversation/conversation.attachments')
    return removeMessageAttachment(
      data.messageId as ConversationMessageId,
      data.index,
      data.name,
      actor
    )
  })

/** Soft-delete a message (team members; or a visitor deleting their own). */
export const deleteConversationMessageFn = createServerFn({ method: 'POST' })
  .validator(messageIdSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth()
    await assertVisitorConversationAccess(ctx)
    const actor = await policyActorFromAuth(ctx)
    const { deleteConversationMessage } =
      await import('@/lib/server/domains/conversation/conversation.service')
    await deleteConversationMessage(data.messageId as ConversationMessageId, actor)
    return { ok: true }
  })

/** Build the agent-author object used by conversation convert/share operations. */
function agentFromCtx(ctx: AuthContext) {
  return {
    principalId: ctx.principal.id,
    displayName: ctx.user.name,
    avatarUrl: ctx.user.image,
    email: ctx.user.email,
  }
}

// ── Agent functions ──────────────────────────────────────────────────────

/** Inbox feed for the support team. */
export const listConversationsFn = createServerFn({ method: 'GET' })
  .validator(listConversationsSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { listConversationsForAgent, loadConversationSearchSnippets } =
      await import('@/lib/server/domains/conversation/conversation.query')
    // assignee is 'all' | 'mine' | 'unassigned' | a teammate principal id. A
    // specific id is honored only when it's a well-formed principal id, so a
    // junk value can't reach the uuid-backed query and 500 the list.
    const assignee = data.assignee
    const assignedAgentPrincipalId =
      assignee === 'mine'
        ? ctx.principal.id
        : assignee &&
            assignee !== 'all' &&
            assignee !== 'unassigned' &&
            isValidTypeId(assignee, 'principal')
          ? (assignee as PrincipalId)
          : undefined
    const page = await listConversationsForAgent(
      {
        status: data.status,
        priority: data.priority,
        assignedAgentPrincipalId,
        unassignedOnly: assignee === 'unassigned',
        teamId:
          data.teamId && isValidTypeId(data.teamId, 'team') ? (data.teamId as TeamId) : undefined,
        source: data.source,
        channel: data.channel,
        waitingOnly: data.waitingOnly,
        sort: data.sort,
        search: data.search,
        tagIds: data.tagIds as ConversationTagId[] | undefined,
        segmentIds: data.segmentIds as SegmentId[] | undefined,
        companyId: data.companyId as CompanyId | undefined,
        // Always the requesting agent — never trust a client-supplied id here.
        mentionedPrincipalId: data.view === 'mentions' ? ctx.principal.id : undefined,
        // Created-by-me view: same server-side resolution as mentions.
        startedByPrincipalId: data.view === 'created_by_me' ? ctx.principal.id : undefined,
        // Spam view: the only scope that lists spam-ended conversations.
        spamOnly: data.view === 'spam',
        testOnly: data.view === 'test',
        // Quackback AI view: a chosen bucket narrows to its statuses; none = any Quackback AI
        // involvement (every bucket).
        assistantStatuses:
          data.view === 'quinn'
            ? data.ai
              ? AI_INBOX_BUCKETS[data.ai]
              : Object.values(AI_INBOX_BUCKETS).flat()
            : undefined,
        before: data.before,
        attributeFilters: data.attributeFilters,
      },
      actor
    )
    // Keyword-in-context excerpts ride alongside the page rather than inside
    // the shared list DTO: they belong to this search, not to the conversation,
    // and the REST/MCP callers of the same query have no term to excerpt.
    // Keyed by conversation id, and absent entirely on an unsearched list.
    const searchSnippets = data.search
      ? Object.fromEntries(
          await loadConversationSearchSnippets(
            page.conversations.map((c) => c.id),
            data.search
          )
        )
      : {}
    return { ...page, searchSnippets }
  })

/** Conversation counts per Quackback AI inbox bucket (Resolved / Escalated / Pending),
 *  for the inbox nav badges. */
export const fetchAssistantInboxCountsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
  const { countAssistantInboxBuckets } =
    await import('@/lib/server/domains/assistant/assistant.involvement')
  return countAssistantInboxBuckets()
})

/** Quackback AI's activity on one conversation for the agent details panel: outcome,
 *  KB sources cited, escalation reason, CSAT. Null when Quackback AI never engaged. */
export const getConversationAssistantActivityFn = createServerFn({ method: 'GET' })
  .validator(z.object({ conversationId: z.string() }))
  .handler(async ({ data }): Promise<ConversationAssistantActivity | null> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    await requireVisibleConversation(ctx, data.conversationId as ConversationId)
    const { loadConversationAssistantActivity } = await import('./conversation-panels')
    return loadConversationAssistantActivity(data.conversationId as ConversationId)
  })

const userConversationsSchema = z.object({
  principalId: z.string(),
  status: z.enum(CONVERSATION_STATUSES).optional(),
  before: z.string().optional(),
})

/** A single visitor's conversation history (status-filterable, paginated) — admin user profile. */
export const listConversationsForUserFn = createServerFn({ method: 'GET' })
  .validator(userConversationsSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { listConversationsForAgent } =
      await import('@/lib/server/domains/conversation/conversation.query')
    return await listConversationsForAgent(
      {
        visitorPrincipalId: data.principalId as PrincipalId,
        status: data.status,
        before: data.before,
      },
      actor
    )
  })

const agentConversationSchema = listMessagesSchema.extend({
  // The reads beside the thread to load with it (see conversation-panels.ts).
  panels: z.array(z.enum(AGENT_CONVERSATION_PANELS)).optional(),
})

/**
 * A single conversation (agent view) + first page of messages, and the
 * panels beside it that the caller asks for.
 */
export const getConversationFn = createServerFn({ method: 'GET' })
  .validator(agentConversationSchema)
  .handler(async ({ data }) => {
    // A teammate refused here (no conversation.view) sees no conversation, so
    // opening one answers NotFound like any other conversation they cannot
    // see: the inbox shows its not-found state for exactly that answer, and
    // for any other failure keeps the thread pane, Close and reply box open.
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW }).catch(
      (err: unknown) => {
        if (isAccessDeniedError(err)) {
          throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
        }
        throw err
      }
    )
    const actor = await policyActorFromAuth(ctx)
    const { conversationToDTO, listMessages, enrichMessagesForAgent } =
      await import('@/lib/server/domains/conversation/conversation.query')
    const conversation = await assertConversationVisible(
      data.conversationId as ConversationId,
      actor
    )
    // P2-D.1 inbox translation: lazy, once-per-conversation customer-
    // language detection, so the auto-suggest banner has something to
    // compare against. Fire-and-forget (like the summarize-on-close hook,
    // events/process.ts) — this NEVER blocks opening the thread, even when
    // AI is configured. The DTO below carries whatever is already stored; a
    // detection that completes during (or after) this request simply lands
    // on the NEXT read of this conversation.
    void import('@/lib/server/domains/conversation/conversation-translation.service')
      .then((m) => m.maybeDetectCustomerLanguage(conversation))
      .catch((err) =>
        log.error(
          { err, conversation_id: conversation.id },
          'customer language detection failed to load'
        )
      )
    const requestedPanels = data.before ? undefined : data.panels
    const [dto, page, panels] = await Promise.all([
      conversationToDTO(conversation, 'agent'),
      // Agents see internal notes inline. CONVERGENCE PHASE 0: a linked
      // customer ticket's legacy ticket-parented rows render inline too —
      // the agent conversation view of a pair is the shared thread (the
      // ticket-side twin is listTicketMessages -> pair-thread.service).
      listMessages(conversation.id, {
        before: data.before,
        includeInternal: true,
        linkedTicketViewer: actor,
      }),
      requestedPanels?.length
        ? import('./conversation-panels').then((m) =>
            m.loadAgentConversationPanels(conversation, requestedPanels, {
              userId: ctx.user.id,
              permissions: ctx.permissions,
              actor,
            })
          )
        : undefined,
    ])
    // Upgrade to AgentConversationMessageDTO[] by attaching the agent-only reaction +
    // flag + post-suggestion + pending-action + translated-from fields. This
    // enrichment runs ONLY on the agent thread path; no visitor path calls it, so
    // those fields can't reach the widget. All maps ride in-memory off
    // `listMessages` (no re-read).
    const messages = await enrichMessagesForAgent(
      page.messages,
      ctx.principal.id,
      page.postSuggestions,
      page.pendingActionPointers,
      page.translatedFromPointers
    )
    const { translationModelFor } = await import('@/lib/server/domains/ai/translate-call')
    // Whether the detection started above can still tell the customer's language.
    const awaitsLanguage =
      !dto.translation?.detectedCustomerLanguage &&
      !dto.isTest &&
      messages.some((m) => m.senderType === 'visitor' && !!m.content) &&
      translationModelFor('inboxTranslation') !== null
    return { conversation: dto, messages, hasMore: page.hasMore, panels, awaitsLanguage }
  })

/** Agent reply. */
export const sendAgentMessageFn = createServerFn({ method: 'POST' })
  .validator(agentSendSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    // Checked before the reply is translated, so a hidden conversation costs
    // no translation and reveals nothing about its customer's language.
    const { actor, conversation } = await requireVisibleConversation(
      ctx,
      data.conversationId as ConversationId
    )
    const { sendAgentMessage } =
      await import('@/lib/server/domains/conversation/conversation.service')
    const agent = {
      principalId: ctx.principal.id,
      displayName: ctx.user.name,
      avatarUrl: ctx.user.image,
    }
    // Keyed on what the teammate typed, and answered before translation: a
    // retry of a stored reply must not pay for, or fail on, a second one.
    let receiptKey: string | undefined
    if (data.attemptId) {
      const { replyReceiptKey } = await import('@/lib/server/domains/conversation/reply-receipt')
      receiptKey = replyReceiptKey(ctx.principal.id, {
        attemptId: data.attemptId,
        threadId: data.conversationId,
        content: data.content,
        attachments: data.attachments,
      })
      const { findSentAgentReply } =
        await import('@/lib/server/domains/conversation/conversation.service')
      const sent = await findSentAgentReply(receiptKey, agent)
      if (sent) return sent
    }

    let content = data.content
    let contentJson = (data.contentJson ?? null) as
      import('@/lib/shared/db-types').TiptapContent | null
    let translatedFrom: import('@/lib/shared/db-types').TranslatedFromMetadata | undefined

    // P2-D.1 inbox translation: translate the reply into the customer's
    // language BEFORE sending, so the stored/broadcast/emailed content is
    // always what the customer should see. `skipTranslation` is the
    // explicit "Send untranslated" fallback a teammate picks after a
    // TRANSLATION_FAILED error — it bypasses this block entirely.
    if (!data.skipTranslation) {
      const { resolveOutgoingReplyTranslation, translationContextOf } =
        await import('@/lib/server/domains/conversation/conversation-translation.service')
      // Any failure here (AI unconfigured, unparseable/empty response)
      // throws TranslationUnavailableError, which propagates out of this
      // handler and BLOCKS the send — never a silent untranslated fallback.
      const resolved = await resolveOutgoingReplyTranslation({
        conversationId: data.conversationId as ConversationId,
        content,
        contentJson,
        teammateUserId: ctx.user.id,
        context: await translationContextOf(conversation),
      })
      content = resolved.content
      contentJson = resolved.contentJson
      translatedFrom = resolved.translatedFrom
    }

    return await sendAgentMessage(
      data.conversationId as ConversationId,
      content,
      agent,
      actor,
      data.attachments as ConversationAttachment[] | undefined,
      contentJson,
      translatedFrom ? { translatedFrom } : undefined,
      ...(receiptKey ? ([{ receiptKey }] as const) : [])
    )
  })

/**
 * Start a new conversation with a portal user (outbound compose). Gated on the
 * supportInbox flag only — the recipient can reply by email alone, so neither
 * visitor surface needs to be on. The first message is always emailed.
 */
export const startAgentConversationFn = createServerFn({ method: 'POST' })
  .validator(startConversationSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    const { isFeatureEnabled } = await import('@/lib/server/domains/settings/settings.service')
    if (!(await isFeatureEnabled('supportInbox'))) {
      throw new ForbiddenError('SUPPORT_INBOX_NOT_ENABLED', 'Support inbox is not enabled')
    }
    const actor = await policyActorFromAuth(ctx)
    const { startAgentConversation } =
      await import('@/lib/server/domains/conversation/conversation.service')
    return await startAgentConversation(
      {
        targetPrincipalId: data.targetPrincipalId as PrincipalId,
        content: data.content,
        contentJson: (data.contentJson ?? null) as
          import('@/lib/shared/db-types').TiptapContent | null,
        attachments: data.attachments as ConversationAttachment[] | undefined,
      },
      {
        principalId: ctx.principal.id,
        displayName: ctx.user.name,
        avatarUrl: ctx.user.image,
      },
      actor
    )
  })

/** Add an agent-only internal note (never sent to the visitor). */
export const addConversationNoteFn = createServerFn({ method: 'POST' })
  .validator(agentNoteSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_NOTE })
    const actor = await policyActorFromAuth(ctx)
    const { addAgentNote } = await import('@/lib/server/domains/conversation/conversation.service')
    return await addAgentNote(
      data.conversationId as ConversationId,
      data.content,
      {
        principalId: ctx.principal.id,
        displayName: ctx.user.name,
        avatarUrl: ctx.user.image,
      },
      actor,
      (data.contentJson ?? null) as import('@/lib/shared/db-types').TiptapContent | null,
      data.attachments as ConversationAttachment[] | undefined
    )
  })

const convertSchema = z.object({
  conversationId: z.string(),
  boardId: z.string(),
  title: z.string().max(200).optional(),
  content: z.string().max(10000).optional(),
  asUpvoteOfPostId: z.string().optional(),
  sourceMessageContent: z.string().max(10000).optional(),
  // Checked against the conversation's files and the cap by the service, which
  // answers with a refusal the dialog can word.
  fileIds: z.array(z.string()).max(50).optional(),
})

/** The files a post made from this conversation may take, for the dialog's ticks. */
export const listConversationFilesForPostFn = createServerFn({ method: 'GET' })
  .validator(z.object({ conversationId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.POST_CREATE })
    const actor = await policyActorFromAuth(ctx)
    const { postableConversationFiles } =
      await import('@/lib/server/domains/conversation/conversation.convert')
    return await postableConversationFiles(data.conversationId as ConversationId, actor)
  })

/**
 * Create a feedback post from a conversation (create new, or upvote existing).
 * A file it may not take comes back as a refusal value.
 */
export const createPostFromConversationFn = createServerFn({ method: 'POST' })
  .validator(convertSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.POST_CREATE })
    const actor = await policyActorFromAuth(ctx)
    const { createPostFromConversation } =
      await import('@/lib/server/domains/conversation/conversation.convert')
    const { withAttachmentRefusals } = await import('@/lib/server/domains/files/files.refusal')
    const agent = agentFromCtx(ctx)
    return await withAttachmentRefusals(() =>
      createPostFromConversation(
        {
          conversationId: data.conversationId as ConversationId,
          boardId: data.boardId as BoardId,
          title: data.title,
          content: data.content,
          asUpvoteOfPostId: data.asUpvoteOfPostId as PostId | undefined,
          sourceMessageContent: data.sourceMessageContent,
          fileIds: data.fileIds,
        },
        { agentActor: actor, agentPrincipalId: ctx.principal.id, agent }
      )
    )
  })

// Loose on the email (max-length only, not `.email()`): a malformed value must
// be ignored server-side rather than rejected, so capturing an email can never
// block the track action it rides alongside.
const captureContactEmailSchema = z.object({
  conversationId: z.string(),
  email: z.string().max(320),
})

/** Agent action: store a contact email for a conversation's anonymous visitor. */
export const captureVisitorContactEmailFn = createServerFn({ method: 'POST' })
  .validator(captureContactEmailSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    const actor = await policyActorFromAuth(ctx)
    const { captureVisitorContactEmail } =
      await import('@/lib/server/domains/conversation/conversation.service')
    return await captureVisitorContactEmail(
      data.conversationId as ConversationId,
      data.email,
      actor
    )
  })

const sharePostSchema = z.object({
  conversationId: z.string(),
  postId: z.string(),
})

/** Agent action: embed an existing feedback post into the conversation (visitor can upvote it). */
export const sharePostFn = createServerFn({ method: 'POST' })
  .validator(sharePostSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    const actor = await policyActorFromAuth(ctx)
    const { sharePost } = await import('@/lib/server/domains/conversation/conversation.cards')
    const agent = agentFromCtx(ctx)
    const r = await sharePost(
      {
        conversationId: data.conversationId as ConversationId,
        postId: data.postId as PostId,
      },
      { agentActor: actor, agentPrincipalId: ctx.principal.id, agent }
    )
    return { messageId: r.message.id }
  })

export const setConversationStatusFn = createServerFn({ method: 'POST' })
  .validator(setStatusSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_SET_STATUS })
    // Checked before the close guard, which would otherwise name the missing
    // fields of a conversation the caller cannot see.
    const { actor } = await requireVisibleConversation(ctx, data.conversationId as ConversationId)
    // Required-to-close applies ONLY here and in the bulk close — the
    // teammate inbox paths. Workflow/AI/API closes call the service directly.
    if (data.status === 'closed') {
      const { assertRequiredAttributesForClose } =
        await import('@/lib/server/domains/conversation-attributes/close-guard')
      await assertRequiredAttributesForClose(data.conversationId as ConversationId)
    }
    const { setConversationStatus } =
      await import('@/lib/server/domains/conversation/conversation.service')
    await setConversationStatus(data.conversationId as ConversationId, data.status, actor)
    return { ok: true }
  })

/** Agent action: snooze a conversation until a wake time (or until the customer replies). */
export const snoozeConversationFn = createServerFn({ method: 'POST' })
  .validator(snoozeConversationSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_SET_STATUS })
    const actor = await policyActorFromAuth(ctx)
    const { snoozeConversation } =
      await import('@/lib/server/domains/conversation/conversation.service')
    await snoozeConversation(
      data.conversationId as ConversationId,
      data.until ? new Date(data.until) : null,
      actor
    )
    return { ok: true }
  })

/** Agent action: end a conversation with a reason (+ optional note). */
export const endConversationFn = createServerFn({ method: 'POST' })
  .validator(endConversationSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_SET_STATUS })
    const actor = await policyActorFromAuth(ctx)
    const { endConversation } =
      await import('@/lib/server/domains/conversation/conversation.service')
    return await endConversation(
      data.conversationId as ConversationId,
      data.reason,
      data.note,
      actor
    )
  })

/** Agent action: restore a spam-ended conversation back to the open queue. */
export const restoreConversationFromSpamFn = createServerFn({ method: 'POST' })
  .validator(conversationIdSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_SET_STATUS })
    const actor = await policyActorFromAuth(ctx)
    const { restoreConversationFromSpam } =
      await import('@/lib/server/domains/conversation/conversation.service')
    return await restoreConversationFromSpam(data.conversationId as ConversationId, actor)
  })

export const assignConversationFn = createServerFn({ method: 'POST' })
  .validator(assignSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_ASSIGN })
    const actor = await policyActorFromAuth(ctx)
    const { assignConversation } =
      await import('@/lib/server/domains/conversation/conversation.service')
    const assignTo: PrincipalId | null =
      data.assignTo === 'me'
        ? ctx.principal.id
        : ((data.assignTo as PrincipalId | null | undefined) ?? null)
    await assignConversation(data.conversationId as ConversationId, assignTo, actor)
    return { ok: true }
  })

export const setConversationPriorityFn = createServerFn({ method: 'POST' })
  .validator(setPrioritySchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_SET_STATUS })
    const actor = await policyActorFromAuth(ctx)
    const { setConversationPriority } =
      await import('@/lib/server/domains/conversation/conversation.service')
    await setConversationPriority(data.conversationId as ConversationId, data.priority, actor)
    return { ok: true }
  })

/** Add an emoji reaction to a message (agent-only, team-internal). */
export const addMessageReactionFn = createServerFn({ method: 'POST' })
  .validator(messageReactionSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_NOTE })
    const actor = await policyActorFromAuth(ctx)
    const { addMessageReaction } = await import('@/lib/server/domains/conversation/message.actions')
    return await addMessageReaction(data.messageId as ConversationMessageId, data.emoji, actor)
  })

/** Remove the caller's own emoji reaction from a message. */
export const removeMessageReactionFn = createServerFn({ method: 'POST' })
  .validator(messageReactionSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_NOTE })
    const actor = await policyActorFromAuth(ctx)
    const { removeMessageReaction } =
      await import('@/lib/server/domains/conversation/message.actions')
    return await removeMessageReaction(data.messageId as ConversationMessageId, data.emoji, actor)
  })

/** Set or clear the team-wide flag on a message. */
export const setMessageFlagFn = createServerFn({ method: 'POST' })
  .validator(messageFlagSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_NOTE })
    const actor = await policyActorFromAuth(ctx)
    const { setMessageFlag } = await import('@/lib/server/domains/conversation/message.actions')
    return await setMessageFlag(data.messageId as ConversationMessageId, data.flagged, actor)
  })

/** Mark a conversation unread for the agent side, starting at a message. */
export const markConversationUnreadFromMessageFn = createServerFn({ method: 'POST' })
  .validator(markUnreadFromMessageSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { markConversationUnreadFromMessage } =
      await import('@/lib/server/domains/conversation/conversation.service')
    await markConversationUnreadFromMessage(
      data.conversationId as ConversationId,
      data.messageId as ConversationMessageId,
      actor
    )
    return { ok: true }
  })

// ── Bulk inbox actions ─────────────────────────────────────────────────────

/**
 * One inbox bulk action, discriminated on `type`. Each variant maps 1:1 onto the
 * single-conversation service op its non-bulk fn calls, so a bulk apply is
 * exactly N individual applies (identical realtime publish + webhook + triage-wake).
 */
const bulkConversationActionSchema = z.discriminatedUnion('type', [
  // assignTo: 'me' = the acting agent, a principal id, or null to unassign.
  z.object({ type: z.literal('assign'), assignTo: z.string().nullable() }),
  z.object({ type: z.literal('assign_team'), teamId: z.string().nullable() }),
  z.object({
    type: z.literal('priority'),
    priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']),
  }),
  // until: ISO wake time, or null = snooze until the customer next replies.
  z.object({ type: z.literal('snooze'), until: z.string().datetime().nullable() }),
  // Add an EXISTING label to each conversation. Minting taxonomy needs
  // conversation.manage_tags and stays on the single-conversation add fn, so a
  // batch can only apply a label that already exists.
  z.object({ type: z.literal('tag'), tagId: z.string() }),
  z.object({ type: z.literal('close') }),
  z.object({ type: z.literal('reopen') }),
  // Spam-view actions: restore returns a spam-ended thread to the open queue;
  // delete_forever hard-deletes it (spam-ended only — the service enforces).
  z.object({ type: z.literal('restore_spam') }),
  z.object({ type: z.literal('delete_forever') }),
  // Reply with a macro: the body is rendered against each conversation's own
  // visitor context and posted as an agent reply, then the macro's bundled
  // actions run (mirrors applyMacroFn's render + apply, sent immediately).
  z.object({ type: z.literal('macro'), macroId: z.string() }),
])

type BulkConversationAction = z.infer<typeof bulkConversationActionSchema>

const bulkUpdateConversationsSchema = z.object({
  // Cap the batch so a single call can't fan out unbounded writes/publishes.
  conversationIds: z.array(z.string()).min(1).max(200),
  action: bulkConversationActionSchema,
})

/** Gate a bulk action on the SAME permission its single-conversation fn uses:
 *  (re)assignment mirrors assignConversationFn/assignConversationTeamFn
 *  (conversation.assign); labelling mirrors addConversationTagFn
 *  (conversation.set_tags); a macro reply mirrors applyMacroFn
 *  (conversation.reply); status/priority/snooze mirror the set-status fns. */
function permissionForBulkAction(type: BulkConversationAction['type']) {
  if (type === 'assign' || type === 'assign_team') return PERMISSIONS.CONVERSATION_ASSIGN
  if (type === 'tag') return PERMISSIONS.CONVERSATION_SET_TAGS
  if (type === 'macro') return PERMISSIONS.CONVERSATION_REPLY
  // A permanent delete is destructive — gated on conversation.manage, the
  // catalogue's delete permission, not on the status permission a restore
  // legitimately rides.
  if (type === 'delete_forever') return PERMISSIONS.CONVERSATION_MANAGE
  return PERMISSIONS.CONVERSATION_SET_STATUS
}

/**
 * Apply one inbox action to many conversations in a single call (support platform
 * §4.6: assign, priority, snooze, tag, close). The required permission depends on the
 * action (assign vs status), so the gate is bare and the per-action permission is
 * asserted at runtime — matching the field-scoped PATCH pattern; the closed set is
 * declared in the authz-matrix classifications. Per-item isolation: each
 * conversation is applied independently, so one failure (missing thread, invalid
 * assignee, a race) lands in `failed` and never aborts the rest of the batch. Every
 * success reuses the single-conversation service op, so it fires the same realtime
 * publish + webhook + triage-wake — this fn adds no side effects of its own.
 */
export const bulkUpdateConversationsFn = createServerFn({ method: 'POST' })
  .validator(bulkUpdateConversationsSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth()
    assertPermission(ctx, permissionForBulkAction(data.action.type))
    const actor = await policyActorFromAuth(ctx)
    const {
      assignConversation,
      assignTeam,
      setConversationPriority,
      setConversationStatus,
      snoozeConversation,
      sendAgentMessage,
      restoreConversationFromSpam,
      deleteConversationPermanently,
    } = await import('@/lib/server/domains/conversation/conversation.service')
    const { assertRequiredAttributesForClose } =
      await import('@/lib/server/domains/conversation-attributes/close-guard')
    const { attachTag } = await import('@/lib/server/domains/conversation/conversation-tag.service')

    // Resolve the action into a single per-conversation op once, up front — the
    // acting agent, snooze wake-time, and assignee are computed a single time,
    // not per conversation.
    const action = data.action
    // A macro is fetched once for the whole batch and shared through one
    // promise: every item awaits the same fetch, and a missing/deleted macro
    // rejects each item with the same reason through the per-item catch below.
    const macroPromise =
      action.type === 'macro'
        ? import('@/lib/server/domains/macros').then(({ getMacro }) =>
            getMacro(action.macroId as MacroId)
          )
        : null
    const apply: (id: ConversationId) => Promise<unknown> = (() => {
      switch (action.type) {
        case 'assign': {
          const assignTo: PrincipalId | null =
            action.assignTo === 'me'
              ? ctx.principal.id
              : ((action.assignTo as PrincipalId | null) ?? null)
          return (id) => assignConversation(id, assignTo, actor)
        }
        case 'assign_team':
          return (id) => assignTeam(id, (action.teamId as TeamId | null) ?? null, actor)
        case 'priority':
          return (id) => setConversationPriority(id, action.priority, actor)
        case 'snooze': {
          const until = action.until ? new Date(action.until) : null
          return (id) => snoozeConversation(id, until, actor)
        }
        case 'tag': {
          // attachTag is idempotent (onConflictDoNothing), so a conversation
          // that already carries the label succeeds rather than failing.
          const tagId = action.tagId as ConversationTagId
          return (id) => attachTag(id, tagId)
        }
        case 'macro':
          // Render the body against each conversation's OWN visitor context,
          // post it as an agent reply, then run the bundled actions — the same
          // render + apply as the single-conversation applyMacroFn, sent
          // immediately instead of staged into a composer.
          return async (id) => {
            const macro = await macroPromise
            if (!macro) throw new NotFoundError('MACRO_NOT_FOUND', 'Macro not found')
            const { buildMacroContext, renderMacro, applyMacroActions } =
              await import('@/lib/server/domains/macros')
            const body = renderMacro(macro.body, await buildMacroContext(id))
            await sendAgentMessage(
              id,
              body,
              {
                principalId: ctx.principal.id,
                displayName: ctx.user.name,
                avatarUrl: ctx.user.image,
              },
              actor
            )
            await applyMacroActions(id, macro.actions, actor)
          }
        case 'close':
          // Teammate bulk close honors required-to-close per conversation;
          // a blocked thread lands in `failed` without aborting the batch.
          return async (id) => {
            await assertRequiredAttributesForClose(id)
            return setConversationStatus(id, 'closed', actor)
          }
        case 'reopen':
          return (id) => setConversationStatus(id, 'open', actor)
        case 'restore_spam':
          return (id) => restoreConversationFromSpam(id, actor)
        case 'delete_forever':
          return (id) => deleteConversationPermanently(id, actor)
      }
    })()

    // Every id is checked once, up front, for every action: a hidden id fails
    // exactly as a missing one does and its action never runs. Each write
    // still checks its own item.
    const visible = await visibleConversationIds(data.conversationIds, actor)
    const succeeded: string[] = []
    const failed: { id: string; reason: string }[] = []
    for (const rawId of data.conversationIds) {
      if (!visible.has(rawId as ConversationId)) {
        failed.push({ id: rawId, reason: 'Conversation not found' })
        continue
      }
      try {
        await apply(rawId as ConversationId)
        succeeded.push(rawId)
      } catch (error) {
        failed.push({
          id: rawId,
          reason: error instanceof Error ? error.message : 'Unknown error',
        })
      }
    }
    return { succeeded, failed }
  })

// ── Conversation participants (group threads, §4.8) ────────────────────────

const addParticipantSchema = z.object({
  conversationId: z.string(),
  email: z.string().email().max(320),
})

const removeParticipantSchema = z.object({
  conversationId: z.string(),
  principalId: z.string(),
})

/**
 * Add a second customer to an existing conversation by email address. The
 * address resolves to a principal (existing account, prior lead, or a freshly
 * minted lead — the agent's explicit add is the trust decision), the join row
 * is idempotent, and the added customer receives every subsequent agent reply
 * by email (the notify fan-out). Gated on conversation.reply, the same
 * permission replying requires. On a customer ticket's thread the add shares
 * the ticket (ticket-sharing.service), which also takes ticket.reply on a
 * ticket the caller can see.
 */
export const addConversationParticipantFn = createServerFn({ method: 'POST' })
  .validator(addParticipantSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    const actor = await policyActorFromAuth(ctx)
    const conversationId = data.conversationId as ConversationId
    // On a customer ticket's thread, adding someone shares the ticket with
    // them (the thread on the portal, a watch): the ticket's own rules apply.
    const { shareConversationTicketByEmail } =
      await import('@/lib/server/domains/tickets/ticket-sharing.service')
    const shared = await shareConversationTicketByEmail(conversationId, data.email, actor, {
      actorDisplayName: ctx.user.name,
    })
    if (shared) return shared
    const { addConversationParticipantByEmail } =
      await import('@/lib/server/domains/conversation/conversation-participant.service')
    return addConversationParticipantByEmail(conversationId, data.email, actor, {
      actorDisplayName: ctx.user.name,
    })
  })

/**
 * Remove an added customer from a conversation — they stop receiving replies
 * with the next send (the fan-out reads the join table live). A clean no-op
 * when the principal was never a participant. Same gate as the add fn.
 */
export const removeConversationParticipantFn = createServerFn({ method: 'POST' })
  .validator(removeParticipantSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    const actor = await policyActorFromAuth(ctx)
    const conversationId = data.conversationId as ConversationId
    const principalId = data.principalId as PrincipalId
    const { unshareConversationTicket } =
      await import('@/lib/server/domains/tickets/ticket-sharing.service')
    const unshared = await unshareConversationTicket(conversationId, principalId, actor, {
      actorDisplayName: ctx.user.name,
    })
    if (unshared) return unshared
    const { removeConversationParticipant } =
      await import('@/lib/server/domains/conversation/conversation-participant.service')
    return removeConversationParticipant(conversationId, principalId, actor, {
      actorDisplayName: ctx.user.name,
    })
  })

/** The customers added to a conversation, for the agent-side display. */
export const listConversationParticipantsFn = createServerFn({ method: 'GET' })
  .validator(conversationIdSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { listConversationParticipants } =
      await import('@/lib/server/domains/conversation/conversation-participant.service')
    return {
      participants: await listConversationParticipants(
        data.conversationId as ConversationId,
        actor
      ),
    }
  })

/** The caller's "Saved for later" feed — their flagged messages (conversation-
 *  or ticket-parented), newest first. */
export const listFlaggedMessagesFn = createServerFn({ method: 'GET' }).handler(async () => {
  const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
  const actor = await policyActorFromAuth(ctx)
  const { listFlaggedMessages } =
    await import('@/lib/server/domains/conversation/conversation.query')
  return await listFlaggedMessages(actor)
})

export const getLinkedPostsForConversationFn = createServerFn({ method: 'GET' })
  .validator(conversationIdSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    await requireVisibleConversation(ctx, data.conversationId as ConversationId)
    const { getLinkedPostsForConversation } =
      await import('@/lib/server/domains/conversation/conversation.query')
    return await getLinkedPostsForConversation(data.conversationId as ConversationId)
  })

export const getLinkedConversationsForPostFn = createServerFn({ method: 'GET' })
  .validator(z.object({ postId: z.string() }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    const actor = await policyActorFromAuth(ctx)
    const { getLinkedConversationsForPost } =
      await import('@/lib/server/domains/conversation/conversation.query')
    return await getLinkedConversationsForPost(data.postId as PostId, actor)
  })

// ============================================
// P2-D.1: two-way inbox translation
// ============================================

/**
 * Translate a page of INCOMING (customer) messages for display, cache-hit or
 * fresh. Display-only: never mutates the underlying messages. Gated on the
 * conversation's own translation being active — a per-conversation, on-demand
 * read, never an eager backfill of the whole history.
 */
export const translateConversationMessagesFn = createServerFn({ method: 'GET' })
  .validator(translateConversationMessagesSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    const actor = await policyActorFromAuth(ctx)

    const conversation = await assertConversationVisible(
      data.conversationId as ConversationId,
      actor
    )
    const {
      getInboxTranslationContext,
      translateIncomingMessage,
      inboxTranslationOverAllowance,
      TranslationUnavailableError,
    } = await import('@/lib/server/domains/conversation/conversation-translation.service')
    const context = await getInboxTranslationContext(conversation.id)
    if (!context?.enabled) return { translations: {}, overAllowance: false }

    const {
      db: appDb,
      conversationMessages: messagesTable,
      inArray: inArrayOp,
    } = await import('@/lib/server/db')

    const { readTeammateLanguage } = await import('./teammate-preferences')
    const targetLocale = await readTeammateLanguage(ctx.user.id)
    // Translated automatically, for a teammate who reads the customer's language.
    if (!conversation.translationEnabled && sameLanguage(targetLocale, context.customerLocale)) {
      return { translations: {}, overAllowance: false }
    }

    const readAt = new Date()
    const messages = await appDb
      .select({
        id: messagesTable.id,
        content: messagesTable.content,
        conversationId: messagesTable.conversationId,
        isInternal: messagesTable.isInternal,
        senderType: messagesTable.senderType,
        contentJson: messagesTable.contentJson,
        editedAt: messagesTable.editedAt,
        deletedAt: messagesTable.deletedAt,
      })
      .from(messagesTable)
      .where(inArrayOp(messagesTable.id, data.messageIds as ConversationMessageId[]))

    const results: Record<string, { content: string; sourceLocale: string | null }> = {}
    const translate = async (message: (typeof messages)[number]): Promise<void> => {
      // Defense in depth: the client already only ever requests eligible
      // ids (see use-inbox-translation.ts's visitorMessageIds), but this is
      // the trust boundary — never translate on a client's say-so alone.
      // Skip (not error) anything ineligible so one bad id in a batch
      // doesn't fail the whole request; a message outside the caller's
      // authorized conversation is skipped the same way.
      if (message.conversationId !== conversation.id) return
      if (message.isInternal || message.senderType !== 'visitor' || message.deletedAt) return
      if (!isTranslatable(message)) return
      try {
        const { content } = await translateIncomingMessage(message, targetLocale, readAt)
        results[message.id] = { content, sourceLocale: context.customerLocale }
      } catch (err) {
        if (err instanceof TranslationUnavailableError) {
          log.warn({ err, message_id: message.id }, 'inbox translation unavailable for message')
          return
        }
        throw err
      }
    }
    // A few at a time: a thread opened for the first time has many to translate.
    for (let i = 0; i < messages.length; i += 5) {
      await Promise.all(messages.slice(i, i + 5).map(translate))
    }
    // Past the AI allowance translation keeps running (and counting); the
    // flag drives a one-line notice for the teammate.
    return { translations: results, overAllowance: await inboxTranslationOverAllowance() }
  })

/** Manual per-conversation activation toggle (ACTIVATION). */
export const setInboxTranslationEnabledFn = createServerFn({ method: 'POST' })
  .validator(setInboxTranslationEnabledSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    const actor = await policyActorFromAuth(ctx)
    const { setInboxTranslationEnabled } =
      await import('@/lib/server/domains/conversation/conversation-translation.service')
    await setInboxTranslationEnabled(data.conversationId as ConversationId, data.enabled, actor)
    return { ok: true }
  })

/** Dismiss the auto-suggest translation banner for this conversation. */
export const dismissInboxTranslationSuggestionFn = createServerFn({ method: 'POST' })
  .validator(conversationIdSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_MANAGE })
    const actor = await policyActorFromAuth(ctx)
    const { dismissInboxTranslationSuggestion } =
      await import('@/lib/server/domains/conversation/conversation-translation.service')
    await dismissInboxTranslationSuggestion(data.conversationId as ConversationId, actor)
    return { ok: true }
  })
