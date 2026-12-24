import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { personalContext } from './personal-context'
import {
  share,
  suggest,
  track,
  postsForConversation,
  conversationsForPost,
} from '../support-actions'
import { conversationValues, ticketValues } from '../support-attributes'

const calls = vi.hoisted(() => ({
  assertConversationVisible: vi.fn(),
  assertTicketVisible: vi.fn(),
  assertPostViewable: vi.fn(),
  getBoardById: vi.fn(),
  getBoardByPostId: vi.fn(),
  sharePost: vi.fn(),
  suggestPost: vi.fn(),
  getLinkedPostsForConversation: vi.fn(),
  getLinkedConversationsForPost: vi.fn(),
  createPostFromConversation: vi.fn(),
  setConversationAttribute: vi.fn(),
}))
vi.mock('../../conversation/conversation-visibility', () => calls)
vi.mock('../../conversation/conversation.query', () => calls)
vi.mock('../../conversation/conversation.convert', () => calls)
vi.mock('../../conversation/conversation.cards', () => calls)
vi.mock('../../conversation-attributes/set-attribute.service', () => calls)
vi.mock('../../tickets/ticket.service', () => calls)
vi.mock('../../posts/post.access', () => calls)
vi.mock('../../boards/board.service', () => calls)

const auth = personalContext(
  ['write:chat', 'read:feedback'],
  P.CONVERSATION_VIEW,
  P.TICKET_VIEW,
  P.POST_VIEW_PRIVATE
)
const actor = expect.objectContaining({
  principalId: auth.principalId,
  scopePrincipalId: auth.scopePrincipalId,
})
const conversation = createId('conversation')
const ticket = createId('ticket')
const postId = createId('post')
const boardId = createId('board')
const suggestion = { boardId, title: 'Synthetic suggestion' }
const hidden = new Error('Not visible to the key owner')
beforeEach(() => {
  vi.resetAllMocks()
  calls.getBoardByPostId.mockResolvedValue({ id: boardId })
  calls.getBoardById.mockResolvedValue({ id: boardId })
  calls.sharePost.mockResolvedValue({ message: { id: 'example' } })
})

describe('conversation and post visibility before dispatch', () => {
  const operations = [
    ['share', () => share(auth, conversation, { postId }), calls.sharePost],
    ['track', () => track(auth, conversation, { postId }), calls.createPostFromConversation],
    ['suggest', () => suggest(auth, conversation, suggestion), calls.suggestPost],
    [
      'list posts',
      () => postsForConversation(auth, conversation),
      calls.getLinkedPostsForConversation,
    ],
  ] as const
  for (const [name, run, dispatch] of operations) {
    it(name + ' stops at a hidden conversation', async () => {
      calls.assertConversationVisible.mockRejectedValueOnce(hidden)
      await expect(run()).rejects.toBe(hidden)
      expect(calls.assertConversationVisible).toHaveBeenCalledExactlyOnceWith(conversation, actor)
      expect(calls.assertPostViewable).not.toHaveBeenCalled()
      expect(calls.getBoardById).not.toHaveBeenCalled()
      expect(calls.getBoardByPostId).not.toHaveBeenCalled()
      expect(dispatch).not.toHaveBeenCalled()
    })
    it(name + ' reaches the application service for a visible record', async () => {
      await run()
      expect(calls.assertConversationVisible).toHaveBeenCalledExactlyOnceWith(conversation, actor)
      expect(dispatch).toHaveBeenCalledOnce()
    })
  }
  const linked = [
    ['share', () => share(auth, conversation, { postId }), calls.sharePost],
    ['track', () => track(auth, conversation, { postId }), calls.createPostFromConversation],
    [
      'list conversations',
      () => conversationsForPost(auth, postId),
      calls.getLinkedConversationsForPost,
    ],
  ] as const
  for (const [name, run, dispatch] of linked) {
    it(name + ' stops at a hidden post', async () => {
      calls.assertPostViewable.mockRejectedValueOnce(hidden)
      await expect(run()).rejects.toBe(hidden)
      expect(calls.assertPostViewable).toHaveBeenCalledExactlyOnceWith(postId, actor)
      expect(calls.getBoardByPostId).not.toHaveBeenCalled()
      expect(dispatch).not.toHaveBeenCalled()
    })
  }
})
const field = { key: 'plan', value: 'basic' }
for (const [kind, id, read, visible] of [
  ['conversation', conversation, conversationValues, calls.assertConversationVisible],
  ['ticket', ticket, ticketValues, calls.assertTicketVisible],
] as const) {
  describe(kind + ' attributes', () => {
    it('checks visibility on both reads and writes', async () => {
      visible.mockRejectedValue(hidden)
      await expect(read(auth, id)).rejects.toBe(hidden)
      await expect(read(auth, id, field)).rejects.toBe(hidden)
      expect(visible).toHaveBeenCalledTimes(2)
      expect(visible).toHaveBeenCalledWith(id, actor)
      expect(calls.setConversationAttribute).not.toHaveBeenCalled()
    })
    it('reads and updates only the requested target as the key owner', async () => {
      visible.mockResolvedValue({ id, customAttributes: { plan: 'free' } })
      calls.setConversationAttribute.mockResolvedValue({ plan: 'basic' })
      expect(await read(auth, id)).toEqual({ id, customAttributes: { plan: 'free' } })
      expect(await read(auth, id, field)).toEqual({ id, customAttributes: { plan: 'basic' } })
      expect(calls.setConversationAttribute).toHaveBeenCalledExactlyOnceWith(
        { [kind + 'Id']: id },
        field.key,
        field.value,
        'teammate',
        actor
      )
    })
  })
}
