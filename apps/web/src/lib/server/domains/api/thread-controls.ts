import type { z } from 'zod'
import type { ConversationId, TicketId, ConversationMessageId, PrincipalId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'
import { db, principal, eq } from '@/lib/server/db'
import { conversationTranscript, ticketTranscript } from '@/lib/server/messages/transcript'
import { setAgentAvailability } from '@/lib/server/realtime/presence'
import {
  assertConversationVisible,
  visibleConversationIds,
} from '../conversation/conversation-visibility'
import {
  addConversationParticipantByEmail,
  removeConversationParticipant,
  listConversationParticipants,
} from '../conversation/conversation-participant.service'
import { markConversationUnreadFromMessage } from '../conversation/conversation.service'
import {
  markTicketReadForAgent,
  markTicketUnreadFromMessage,
} from '../tickets/ticket-unread.service'
import { assertTicketVisible } from '../tickets/ticket.service'
import { resolveProvenanceConversationIds } from '../tickets/ticket-conversation-link.service'
import { listTicketActivity } from '../tickets/ticket-activity.service'
import {
  getTicketWatchStatus,
  muteTicket,
  unmuteTicket,
} from '../tickets/ticket-subscription.service'
import {
  watchTicketForSelf,
  unwatchTicketForSelf,
  listWatchersOfTicket,
  addTicketWatcher,
  removeTicketWatcher,
} from '../tickets/ticket-watchers.service'
import { self } from './account'
import type { ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { parseTypeId } from './validation'
import { validatedQuery } from './query'
import {
  transcriptOptions,
  type teamTarget,
  type muteLength,
  type agentStatus,
  type messageAnchor,
  type participantAddress,
} from './thread-controls-contract'

type Target = z.infer<typeof teamTarget>
type Anchor = z.infer<typeof messageAnchor>
async function visibleTicket(auth: ApiAuthContext, id: string) {
  const ticketId = parseTypeId<TicketId>(id, 'ticket')
  const actor = serviceActorFromApiAuth(auth)
  await assertTicketVisible(ticketId, actor)
  return { ticketId, actor }
}
async function visibleThread(auth: ApiAuthContext, id: string) {
  const conversationId = parseTypeId<ConversationId>(id, 'conversation')
  const actor = serviceActorFromApiAuth(auth)
  await assertConversationVisible(conversationId, actor)
  return { conversationId, actor }
}

export function downloadTicket(auth: ApiAuthContext, id: string, url: URL) {
  return ticketTranscript(
    parseTypeId<TicketId>(id, 'ticket'),
    serviceActorFromApiAuth(auth),
    validatedQuery(url, transcriptOptions).includeInternal === 'true'
  )
}
export function downloadConversation(auth: ApiAuthContext, id: string, url: URL) {
  return conversationTranscript(
    parseTypeId<ConversationId>(id, 'conversation'),
    serviceActorFromApiAuth(auth),
    validatedQuery(url, transcriptOptions).includeInternal === 'true'
  )
}

export async function ticketActivity(auth: ApiAuthContext, id: string) {
  const { ticketId } = await visibleTicket(auth, id)
  // Activity payloads may refer to other records. Only expose the audit header.
  return (await listTicketActivity(ticketId)).map(
    ({ id, type, principalId, actorName, actorViaApi, createdAt }) => ({
      id,
      type,
      principalId,
      actorName,
      actorViaApi: !!actorViaApi,
      createdAt,
    })
  )
}
export async function ticketProvenance(auth: ApiAuthContext, id: string) {
  const { ticketId, actor } = await visibleTicket(auth, id)
  const ids = await resolveProvenanceConversationIds(ticketId)
  const visible = await visibleConversationIds(ids, actor)
  return ids.filter((id) => visible.has(id)).map((id) => ({ id }))
}
export async function readTicket(auth: ApiAuthContext, id: string) {
  const { ticketId, actor } = await visibleTicket(auth, id)
  await markTicketReadForAgent(ticketId, actor)
  return { ok: true }
}
export async function unreadTicket(auth: ApiAuthContext, id: string, input: Anchor) {
  const { ticketId, actor } = await visibleTicket(auth, id)
  await markTicketUnreadFromMessage(ticketId, input.messageId as ConversationMessageId, actor)
  return { ok: true }
}
export async function unreadConversation(auth: ApiAuthContext, id: string, input: Anchor) {
  const { conversationId, actor } = await visibleThread(auth, id)
  await markConversationUnreadFromMessage(
    conversationId,
    input.messageId as ConversationMessageId,
    actor
  )
  return { ok: true }
}

async function ownWatch(auth: ApiAuthContext, id: string) {
  const { ticketId } = await visibleTicket(auth, id)
  return [self(auth), ticketId] as const
}
export async function watchStatus(auth: ApiAuthContext, id: string) {
  return getTicketWatchStatus(...(await ownWatch(auth, id)))
}
export async function watch(auth: ApiAuthContext, id: string) {
  const pair = await ownWatch(auth, id)
  await watchTicketForSelf(pair[1], serviceActorFromApiAuth(auth))
  return getTicketWatchStatus(...pair)
}
export async function unwatch(auth: ApiAuthContext, id: string) {
  const pair = await ownWatch(auth, id)
  await unwatchTicketForSelf(pair[1], serviceActorFromApiAuth(auth))
  return getTicketWatchStatus(...pair)
}
async function changeMute(auth: ApiAuthContext, id: string, until: Date | null) {
  const pair = await ownWatch(auth, id)
  if (until) await muteTicket(...pair, until)
  else await unmuteTicket(...pair)
  const result = await getTicketWatchStatus(...pair)
  if (!result.watching)
    throw new ValidationError('NOT_WATCHING', 'Watch this ticket before changing mute settings.')
  return result
}
export function mute(auth: ApiAuthContext, id: string, input: z.infer<typeof muteLength>) {
  return changeMute(auth, id, new Date(Date.now() + input.days * 86_400_000))
}
export function unmute(auth: ApiAuthContext, id: string) {
  return changeMute(auth, id, null)
}

export async function watchers(auth: ApiAuthContext, id: string) {
  return listWatchersOfTicket(parseTypeId<TicketId>(id, 'ticket'), serviceActorFromApiAuth(auth))
}
export async function addWatcher(auth: ApiAuthContext, id: string, { principalId }: Target) {
  await addTicketWatcher(
    parseTypeId<TicketId>(id, 'ticket'),
    principalId as PrincipalId,
    serviceActorFromApiAuth(auth)
  )
  return { principalId, watching: true }
}
export async function removeWatcher(auth: ApiAuthContext, id: string, { principalId }: Target) {
  await removeTicketWatcher(
    parseTypeId<TicketId>(id, 'ticket'),
    principalId as PrincipalId,
    serviceActorFromApiAuth(auth)
  )
  return { principalId, watching: false }
}

export async function participants(auth: ApiAuthContext, id: string) {
  const { conversationId, actor } = await visibleThread(auth, id)
  return listConversationParticipants(conversationId, actor)
}
export async function addParticipant(
  auth: ApiAuthContext,
  id: string,
  { email }: z.infer<typeof participantAddress>
) {
  const { conversationId, actor } = await visibleThread(auth, id)
  return addConversationParticipantByEmail(conversationId, email, actor)
}
export async function removeParticipant(auth: ApiAuthContext, id: string, { principalId }: Target) {
  const { conversationId, actor } = await visibleThread(auth, id)
  return removeConversationParticipant(conversationId, principalId as PrincipalId, actor)
}

export async function availability(auth: ApiAuthContext) {
  const [row] = await db
    .select({ availability: principal.chatAvailability })
    .from(principal)
    .where(eq(principal.id, self(auth)))
  return row
}
export async function setAvailability(
  auth: ApiAuthContext,
  { availability }: z.infer<typeof agentStatus>
) {
  await setAgentAvailability(self(auth), availability)
  return { availability }
}
