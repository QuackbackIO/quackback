import { z } from 'zod'
import {
  isValidTypeId,
  type ConversationViewId,
  type PostViewId,
  type PrincipalId,
  type TeamId,
  type TicketTypeId,
  type CompanyId,
} from '@quackback/ids'
import { ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { parseChannel } from '@/lib/shared/channels/registry'
import type { InboxItemDTO } from '@/lib/shared/inbox/items'
import { readFieldCursor } from '@/lib/server/messages/field-sort'
import { listInboxItems, countInboxScopes } from '../inbox/inbox.query'
import * as views from '../conversation-views/conversation-views.service'
import * as posts from '../post-views/post-views.service'
import { assertApiPermissions, type ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { validatedQuery } from './query'
import { parseTypeId, parseOptionalTypeId } from './validation'
import {
  inboxQuery,
  type createInboxView,
  type updateInboxView,
  type createPostView,
} from './inbox-contract'

function viewer(auth: ApiAuthContext) {
  return auth.scopePrincipalId ?? auth.principalId
}
const cursorState = z
  .strictObject({
    c: z
      .string()
      .refine((value) => isValidTypeId(value, 'conversation'))
      .nullable(),
    t: z
      .string()
      .refine((value) => isValidTypeId(value, 'ticket'))
      .nullable(),
    cm: z.number().int().positive().nullish(),
    tm: z.number().int().positive().nullish(),
  })
  .refine((value) => value.c !== null || value.t !== null)

function checkCursor(cursor: string | undefined, fieldSort?: string) {
  if (!cursor) return
  try {
    const raw = Buffer.from(cursor, 'base64url')
    if (
      raw.toString('base64url') === cursor &&
      ((fieldSort && readFieldCursor(cursor, fieldSort)) ||
        (cursor.length <= 1024 && cursorState.safeParse(JSON.parse(raw.toString('utf8'))).success))
    )
      return
  } catch {
    /* Unrecognized cursor */
  }
  throw new ValidationError('INVALID_CURSOR', 'Invalid inbox cursor. Restart the list.')
}

function summary(item: InboxItemDTO) {
  if (item.kind === 'ticket') {
    const t = item.ticket
    return {
      ...(item.sortField && { sortField: item.sortField }),
      kind: item.kind,
      id: t.id,
      title: t.title,
      priority: t.priority,
      status: t.status.name,
      unreadCount: item.unreadCount,
      activityAt: t.updatedAt,
      number: t.number,
      linkedTicket: null,
    }
  }
  const c = item.conversation
  let linked = null
  if (item.linkedTicket) {
    const { ticketTypeId: _, ...rest } = item.linkedTicket
    linked = rest
  }
  return {
    kind: item.kind,
    ...(item.sortField && { sortField: item.sortField }),
    id: c.id,
    title: c.subject,
    priority: c.priority,
    status: c.status,
    unreadCount: c.unreadCount,
    activityAt: c.lastMessageAt,
    number: null,
    linkedTicket: linked,
  }
}

export async function listInbox(auth: ApiAuthContext, url: URL) {
  const {
    kind,
    type,
    ticketTypeId,
    teamId,
    companyId,
    assignee,
    mentions,
    linkedPairsOnly,
    channel,
    ...filter
  } = validatedQuery(url, inboxQuery)
  if (kind === 'conversation' || linkedPairsOnly === 'true' || channel)
    assertApiPermissions(auth, [PERMISSIONS.CONVERSATION_VIEW])
  const ticketFilter = type || ticketTypeId || filter.ticketStage
  if (kind === 'ticket' || linkedPairsOnly === 'true' || ticketFilter)
    assertApiPermissions(auth, [PERMISSIONS.TICKET_VIEW])
  if (
    (kind === 'conversation' && ticketFilter) ||
    (kind === 'ticket' && (channel || linkedPairsOnly === 'true')) ||
    (channel && ticketFilter)
  )
    throw new ValidationError('VALIDATION_ERROR', 'Select filters for one type of inbox item.')
  if ((assignee === 'me' || mentions === 'true') && !auth.scopePrincipalId)
    throw new ForbiddenError('FORBIDDEN', 'My assignments and mentions require a personal key.')
  checkCursor(filter.cursor, filter.fieldSort)
  const selected =
    kind ??
    (channel || linkedPairsOnly === 'true' ? 'conversation' : ticketFilter ? 'ticket' : undefined)
  const page = await listInboxItems(serviceActorFromApiAuth(auth), {
    ...filter,
    kinds: selected ? [selected] : undefined,
    ticketType: type,
    ticketTypeId: parseOptionalTypeId<TicketTypeId>(ticketTypeId, 'ticket_type'),
    teamId: parseOptionalTypeId<TeamId>(teamId, 'team'),
    companyId: parseOptionalTypeId<CompanyId>(companyId, 'company'),
    assignee:
      assignee === 'me' || assignee === 'unassigned'
        ? assignee
        : parseOptionalTypeId<PrincipalId>(assignee, 'principal'),
    mentionedPrincipalId: mentions === 'true' ? auth.scopePrincipalId : undefined,
    linkedPairsOnly: linkedPairsOnly === 'true',
    channel: parseChannel(channel),
  })
  return {
    data: page.items.map(summary),
    pagination: { cursor: page.cursor, hasMore: page.cursor !== null },
  }
}

export function inboxCounts(auth: ApiAuthContext) {
  return countInboxScopes(serviceActorFromApiAuth(auth))
}
export function inboxViews(auth: ApiAuthContext) {
  return views.listViewsForPrincipal(viewer(auth), [
    ...(serviceActorFromApiAuth(auth).permissions ?? []),
  ])
}
export async function newInboxView(auth: ApiAuthContext, input: z.infer<typeof createInboxView>) {
  return { id: await views.createView({ ...input, sort: input.sort ?? null }, viewer(auth)) }
}
function inboxId(value: string) {
  return parseTypeId<ConversationViewId>(value, 'conversation_view')
}
export async function changeInboxView(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof updateInboxView>
) {
  await views.updateView(inboxId(id), input, viewer(auth))
  return { ok: true }
}
export async function deleteInboxView(auth: ApiAuthContext, id: string) {
  await views.deleteView(inboxId(id), viewer(auth))
  return { ok: true }
}
export async function pinInboxView(auth: ApiAuthContext, id: string) {
  await views.pinView(viewer(auth), inboxId(id))
  return { ok: true }
}
export async function unpinInboxView(auth: ApiAuthContext, id: string) {
  await views.unpinView(viewer(auth), inboxId(id))
  return { ok: true }
}
export function postViews(auth: ApiAuthContext) {
  return posts.listViewsForPrincipal(viewer(auth))
}
export async function newPostView(auth: ApiAuthContext, input: z.infer<typeof createPostView>) {
  return { id: await posts.createView(input, viewer(auth)) }
}
export async function deletePostView(auth: ApiAuthContext, id: string) {
  await posts.deleteView(parseTypeId<PostViewId>(id, 'post_view'), {
    principalId: viewer(auth),
    isAdmin: auth.role === 'admin',
  })
  return { ok: true }
}
