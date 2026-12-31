/**
 * Server functions for linking support conversations to a status incident,
 * from the inbox sidebar and from the incident page, and for the one reply
 * the team plans to send them all when it resolves.
 *
 * - Reading a conversation's link needs that conversation (conversation.view
 *   and the caller's conversation scope) and status_page.publish, which every
 *   Incidents read needs: Not posted incidents are team-only.
 * - Linking, unlinking and writing the planned reply also need
 *   conversation.reply, because the link schedules a reply to the customer.
 * - Editing or retrying the shared reply additionally needs conversation.view_all.
 * - The incident page lists only the linked conversations the caller may
 *   open; the rest are counted.
 *
 * Refusals come back as values (`ok: false`).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import {
  isValidTypeId,
  type ConversationId,
  type StatusIncidentConversationId,
} from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { assertPermission, policyActorFromAuth, requireAuth } from './auth-helpers'
import { requireVisibleConversation } from './conversation-access'

// Server-only helpers are imported inside each handler: anything this module
// reaches at module scope ships to the browser with its RPC stubs.

const links = () => import('@/lib/server/domains/status/status.conversation-links')
const writes = () => import('@/lib/server/domains/status/status.conversation-link-writes')

const conversationSchema = z.object({ conversationId: z.string().min(1).max(200) })
const targetSchema = z.object({ targetId: z.string().min(1).max(200) })

/** The conversation's open incident link, or its newest one; null when never linked. */
export const getConversationIncidentLinkFn = createServerFn({ method: 'GET' })
  .validator(conversationSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_VIEW })
    assertPermission(ctx, PERMISSIONS.STATUS_PAGE_PUBLISH)
    await requireVisibleConversation(ctx, data.conversationId as ConversationId)
    return (await links()).getConversationIncidentLink(data.conversationId as ConversationId)
  })

/** Open incidents to link to, posted and Not posted, newest first. */
export const searchLinkableIncidentsFn = createServerFn({ method: 'GET' })
  .validator(z.object({ query: z.string().trim().max(200).optional() }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    return (await links()).searchLinkableIncidents(data.query ?? '')
  })

/** Link a conversation to an open incident. */
export const linkConversationToIncidentFn = createServerFn({ method: 'POST' })
  .validator(conversationSchema.extend({ targetId: z.string().min(1).max(200) }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    assertPermission(ctx, PERMISSIONS.STATUS_PAGE_PUBLISH)
    assertPermission(ctx, PERMISSIONS.CONVERSATION_VIEW)
    await requireVisibleConversation(ctx, data.conversationId as ConversationId)
    const target = (await links()).parseLinkTarget(data.targetId)
    if (!target) return { ok: false as const, reason: 'not_found' as const }
    return (await writes()).linkConversationToIncident({
      conversationId: data.conversationId as ConversationId,
      target,
      linkedBy: ctx.principal.id,
    })
  })

/** Unlink a conversation. A reply already sent stays on record. */
export const unlinkConversationFromIncidentFn = createServerFn({ method: 'POST' })
  .validator(z.object({ linkId: z.string().min(1).max(200) }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.CONVERSATION_REPLY })
    assertPermission(ctx, PERMISSIONS.STATUS_PAGE_PUBLISH)
    assertPermission(ctx, PERMISSIONS.CONVERSATION_VIEW)
    if (!isValidTypeId(data.linkId, 'status_link')) return { ok: true as const }
    const m = await writes()
    const link = await m.getLink(data.linkId as StatusIncidentConversationId)
    if (!link) return { ok: true as const }
    await requireVisibleConversation(ctx, link.conversationId as ConversationId)
    return m.unlinkConversation(link.id)
  })

/** Write the reply planned for an open incident's linked conversations, sent as the caller. */
export const setLinkedReplyFn = createServerFn({ method: 'POST' })
  .validator(targetSchema.extend({ body: z.string().max(20_000) }))
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    assertPermission(ctx, PERMISSIONS.CONVERSATION_REPLY)
    // The shared plan covers every linked conversation, including future links.
    assertPermission(ctx, PERMISSIONS.CONVERSATION_VIEW)
    assertPermission(ctx, PERMISSIONS.CONVERSATION_VIEW_ALL)
    const target = (await links()).parseLinkTarget(data.targetId)
    if (!target) return { ok: false as const, reason: 'not_found' as const }
    return (await writes()).setPlannedReply({ target, body: data.body, by: ctx.principal.id })
  })

/** The incident page's linked conversations, the planned reply and how it went. */
export const listIncidentLinksFn = createServerFn({ method: 'GET' })
  .validator(targetSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    const target = (await links()).parseLinkTarget(data.targetId)
    if (!target) return null
    const canView = ctx.permissions.includes(PERMISSIONS.CONVERSATION_VIEW)
    const actor = canView ? await policyActorFromAuth(ctx) : null
    const { visibleConversationIds } =
      await import('@/lib/server/domains/conversation/conversation-visibility')
    const { listIncidentLinks } = await import('@/lib/server/domains/status/status.incident-links')
    return listIncidentLinks(target, async (ids) =>
      actor ? visibleConversationIds(ids, actor) : new Set<ConversationId>()
    )
  })

/** Send the replies that failed again, as the caller. */
export const retryLinkedRepliesFn = createServerFn({ method: 'POST' })
  .validator(targetSchema)
  .handler(async ({ data }) => {
    const ctx = await requireAuth({ permission: PERMISSIONS.STATUS_PAGE_PUBLISH })
    assertPermission(ctx, PERMISSIONS.CONVERSATION_REPLY)
    // The shared plan covers every linked conversation, including future links.
    assertPermission(ctx, PERMISSIONS.CONVERSATION_VIEW)
    assertPermission(ctx, PERMISSIONS.CONVERSATION_VIEW_ALL)
    const target = (await links()).parseLinkTarget(data.targetId)
    if (!target) return { ok: false as const, reason: 'not_resolved' as const }
    const { retryLinkedReplies } = await import('@/lib/server/domains/status/status.linked-replies')
    return retryLinkedReplies(target, ctx.principal.id)
  })
