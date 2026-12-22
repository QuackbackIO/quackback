import type { z } from 'zod'
import type { BoardId, ConversationId, ConversationTagId, PostId, TicketId } from '@quackback/ids'
import { serviceActorFromApiAuth as actor } from './service-actor'
import type { ApiAuthContext } from './auth'
import { parseTypeId } from './validation'
import type {
  convertBody,
  editLabelBody,
  endBody,
  linkBody,
  pairBody,
  sharePostBody,
  snoozeBody,
  suggestPostBody,
} from './support-contract'
import { getBoardById, getBoardByPostId } from '@/lib/server/domains/boards/board.service'
import { assertPostViewable } from '@/lib/server/domains/posts/post.access'
import { getTicketForActor } from '@/lib/server/domains/tickets/ticket.service'
import {
  getTrackerForTicket,
  listLinkedTickets,
  linkTicketToTracker,
  unlinkTicketFromTracker,
} from '@/lib/server/domains/tickets/ticket-links.service'
import { linkTicketToConversation } from '@/lib/server/domains/tickets/ticket-conversation-link.service'
import { assertConversationVisible } from '@/lib/server/domains/conversation/conversation-visibility'
import {
  snoozeConversation,
  endConversation,
  restoreConversationFromSpam,
} from '@/lib/server/domains/conversation/conversation.service'
import {
  getLinkedPostsForConversation,
  getLinkedConversationsForPost,
} from '@/lib/server/domains/conversation/conversation.query'
import { sharePost, suggestPost } from '@/lib/server/domains/conversation/conversation.cards'
import {
  postableConversationFiles,
  createPostFromConversation,
} from '@/lib/server/domains/conversation/conversation.convert'
import {
  updateConversationTag,
  deleteConversationTag,
  restoreConversationTag,
  hardDeleteConversationTag,
} from '@/lib/server/domains/conversation/conversation-tag.service'

export {
  listConversationTags as labels,
  listAllConversationTagsWithUsage as labelUsage,
  createConversationTag as createLabel,
} from '@/lib/server/domains/conversation/conversation-tag.service'
const label = (id: string) => parseTypeId<ConversationTagId>(id, 'conversation_tag', 'label ID')
const thread = (id: string) => parseTypeId<ConversationId>(id, 'conversation', 'conversation ID')
const ticket = (id: string) => parseTypeId<TicketId>(id, 'ticket', 'ticket ID')
export const editLabel = (id: string, input: z.infer<typeof editLabelBody>) =>
  updateConversationTag(label(id), input)
export const restoreLabel = (id: string) => restoreConversationTag(label(id))
export async function archiveLabel(id: string) {
  await deleteConversationTag(label(id))
  return { id, archived: true }
}
export async function purgeLabel(id: string) {
  await hardDeleteConversationTag(label(id))
  return { id, deleted: true }
}

export async function snooze(auth: ApiAuthContext, id: string, input: z.infer<typeof snoozeBody>) {
  const until = input.until ? new Date(input.until) : null
  const row = await snoozeConversation(thread(id), until, actor(auth))
  return { id: row.id, status: row.status, until }
}
export async function end(auth: ApiAuthContext, id: string, input: z.infer<typeof endBody>) {
  const row = await endConversation(thread(id), input.reason, input.note, actor(auth))
  return { id: row.id, status: row.status }
}
export async function restoreSpam(auth: ApiAuthContext, id: string) {
  const row = await restoreConversationFromSpam(thread(id), actor(auth))
  return { id: row.id, status: row.status }
}

function context(auth: ApiAuthContext) {
  const agent = {
    principalId: auth.principalId,
    displayName: auth.principal?.displayName ?? 'API',
    email: auth.principal?.user?.email ?? null,
  }
  return { agentActor: actor(auth), agentPrincipalId: auth.principalId, agent }
}
export async function suggest(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof suggestPostBody>
) {
  const conversationId = thread(id)
  await assertConversationVisible(conversationId, actor(auth))
  const board = await getBoardById(input.boardId as BoardId)
  return suggestPost(
    { conversationId, boardId: board.id, title: input.title, content: input.content ?? '' },
    context(auth)
  )
}
export async function share(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof sharePostBody>
) {
  const conversationId = thread(id),
    postId = input.postId as PostId
  await assertConversationVisible(conversationId, actor(auth))
  await assertPostViewable(postId, actor(auth))
  const result = await sharePost({ conversationId, postId }, context(auth))
  return { messageId: result.message.id }
}
export async function postsForConversation(auth: ApiAuthContext, id: string) {
  const conversationId = thread(id)
  await assertConversationVisible(conversationId, actor(auth))
  return getLinkedPostsForConversation(conversationId)
}
export async function conversationsForPost(auth: ApiAuthContext, id: string) {
  const postId = parseTypeId<PostId>(id, 'post', 'post ID')
  await assertPostViewable(postId, actor(auth))
  return getLinkedConversationsForPost(postId, actor(auth))
}
export function postFiles(auth: ApiAuthContext, id: string) {
  return postableConversationFiles(thread(id), actor(auth))
}
// No transcript, internal notes or uploads are copied implicitly. The
// confirmation card is a customer-facing message, requiring reply authority.
export async function convert(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof convertBody>
) {
  return createPostFromConversation(
    {
      conversationId: thread(id),
      boardId: input.boardId as BoardId,
      title: input.title,
      content: input.content,
      fileIds: input.fileIds,
    },
    context(auth)
  )
}
export async function track(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof sharePostBody>
) {
  const conversationId = thread(id),
    postId = input.postId as PostId
  await assertConversationVisible(conversationId, actor(auth))
  await assertPostViewable(postId, actor(auth))
  const board = await getBoardByPostId(postId)
  return createPostFromConversation(
    { conversationId, boardId: board.id, asUpvoteOfPostId: postId },
    context(auth)
  )
}

export async function links(auth: ApiAuthContext, id: string) {
  const who = actor(auth),
    ticketId = ticket(id)
  const current = await getTicketForActor(ticketId, who)
  if (current.type === 'tracker') {
    const { items, hiddenCount } = await listLinkedTickets(ticketId, who)
    return {
      ticketId,
      trackerTicketId: null,
      linkedTicketIds: items.map((row) => row.id),
      hiddenCount,
    }
  }
  const { tracker, hidden } = await getTrackerForTicket(ticketId, who)
  return {
    ticketId,
    trackerTicketId: tracker?.id ?? null,
    linkedTicketIds: [],
    hiddenCount: hidden ? 1 : 0,
  }
}
async function changeLink(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof linkBody>,
  linked: boolean
) {
  const ticketId = ticket(id),
    trackerTicketId = input.trackerTicketId as TicketId
  const change = linked ? linkTicketToTracker : unlinkTicketFromTracker
  await change(trackerTicketId, ticketId, actor(auth))
  return { ticketId, trackerTicketId, linked }
}
export const link = (auth: ApiAuthContext, id: string, input: z.infer<typeof linkBody>) =>
  changeLink(auth, id, input, true)
export const unlink = (auth: ApiAuthContext, id: string, input: z.infer<typeof linkBody>) =>
  changeLink(auth, id, input, false)
export async function pairTicket(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof pairBody>
) {
  const ticketId = ticket(id),
    conversationId = input.conversationId as ConversationId
  await linkTicketToConversation(ticketId, conversationId, actor(auth))
  return { ticketId, conversationId }
}
