import { describe, expect, it } from 'vitest'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { answerText, canImproveAnswer, improveAnswerSeed } from '../improve-answer'

type Msg = Parameters<typeof canImproveAnswer>[0]

type MsgInput = Partial<Omit<Msg, 'id'>> & { id: string }

function msg(over: MsgInput): Msg {
  return {
    senderType: 'visitor',
    isAssistant: false,
    isInternal: false,
    content: '',
    citations: [],
    block: null,
    ...over,
    id: over.id as Msg['id'],
  }
}

const aiReply = (over: Partial<Omit<Msg, 'id'>> = {}) =>
  msg({
    id: 'r1',
    senderType: 'agent',
    isAssistant: true,
    content: 'Refunds take 5 days.',
    ...over,
  })

const BOTH = new Set<PermissionKey>([
  PERMISSIONS.AI_CUSTOMER_MANAGE,
  PERMISSIONS.AI_TEAMMATE_MANAGE,
])

describe('canImproveAnswer', () => {
  it('offers it on an AI agent reply to a holder of either AI permission', () => {
    expect(canImproveAnswer(aiReply(), BOTH)).toBe(true)
    expect(canImproveAnswer(aiReply(), new Set([PERMISSIONS.AI_CUSTOMER_MANAGE]))).toBe(true)
    expect(canImproveAnswer(aiReply(), new Set([PERMISSIONS.AI_TEAMMATE_MANAGE]))).toBe(true)
  })

  it('not to a teammate who can save a Q&A on neither side', () => {
    expect(canImproveAnswer(aiReply(), new Set())).toBe(false)
    expect(
      canImproveAnswer(
        aiReply(),
        new Set([PERMISSIONS.CONVERSATION_REPLY, PERMISSIONS.TAG_MANAGE] as PermissionKey[])
      )
    ).toBe(false)
  })

  it('not on a teammate reply, a customer message, an AI note or a block', () => {
    expect(canImproveAnswer(aiReply({ isAssistant: false }), BOTH)).toBe(false)
    expect(canImproveAnswer(msg({ id: 'v', content: 'Hi' }), BOTH)).toBe(false)
    expect(canImproveAnswer(aiReply({ isInternal: true }), BOTH)).toBe(false)
    expect(
      canImproveAnswer(aiReply({ block: { kind: 'buttons' } as unknown as Msg['block'] }), BOTH)
    ).toBe(false)
    expect(canImproveAnswer(aiReply({ content: '   ' }), BOTH)).toBe(false)
  })
})

describe('answerText', () => {
  it('drops the [n] source markers and the space they leave', () => {
    expect(answerText('Refunds take 5 days [1]. Ask us [2] [3]!')).toBe(
      'Refunds take 5 days. Ask us!'
    )
  })

  it('drops bold markers, so the Q&A answer is plain text', () => {
    expect(answerText('Quote prefix **ZQ-77** for __warranty__ claims.')).toBe(
      'Quote prefix ZQ-77 for warranty claims.'
    )
    expect(answerText('2 ** 3 and snake__case stay')).toBe('2 ** 3 and snake__case stay')
  })

  it('keeps a bracketed number that is part of a word or an index', () => {
    expect(answerText('Use items[0] here')).toBe('Use items[0] here')
  })
})

describe('improveAnswerSeed', () => {
  it('asks what the customer sent before the reply, not a greeting before it, and answers with its text', () => {
    const thread = [
      msg({ id: 'v0', content: 'Old question' }),
      msg({ id: 'a0', senderType: 'agent', isAssistant: true, content: 'Old answer' }),
      msg({ id: 'v1', content: 'Hi' }),
      msg({ id: 'v2', content: 'How long do  refunds take?' }),
      msg({ id: 'n1', senderType: 'agent', isInternal: true, content: 'note' }),
      aiReply({ content: 'Refunds take 5 days [1].' }),
    ]
    expect(improveAnswerSeed(thread, 'r1')).toEqual({
      question: 'How long do refunds take?',
      answer: 'Refunds take 5 days.',
      snippetId: null,
    })
  })

  it('joins a question the customer split across messages since the reply before', () => {
    const thread = [
      msg({ id: 'v0', content: 'Old question' }),
      msg({ id: 'a0', senderType: 'agent', content: 'A teammate answered.' }),
      msg({ id: 'v1', content: 'Hello' }),
      msg({ id: 'v2', content: 'My order from last week' }),
      msg({ id: 's1', senderType: 'system', content: 'Assigned to Sam' }),
      msg({ id: 'v3', content: 'still has not arrived, where is it?' }),
      aiReply(),
    ]
    expect(improveAnswerSeed(thread, 'r1')?.question).toBe(
      'My order from last week still has not arrived, where is it?'
    )
  })

  it('keeps a short message that is the whole question, or is itself a question', () => {
    expect(
      improveAnswerSeed([msg({ id: 'v1', content: 'Refunds?' }), aiReply()], 'r1')?.question
    ).toBe('Refunds?')
    expect(
      improveAnswerSeed(
        [
          msg({ id: 'v1', content: 'Refunds?' }),
          msg({ id: 'v2', content: 'For annual plans' }),
          aiReply(),
        ],
        'r1'
      )?.question
    ).toBe('Refunds? For annual plans')
  })

  it('offers the first Q&A the reply cited', () => {
    const thread = [
      msg({ id: 'v1', content: 'Refunds?' }),
      aiReply({
        citations: [
          { type: 'article', id: 'post_1', title: 'Refunds', url: '/hc/refunds' },
          { type: 'snippet', id: 'assistant_snippet_9', title: 'Refund window', url: '' },
        ],
      }),
    ]
    expect(improveAnswerSeed(thread, 'r1')?.snippetId).toBe('assistant_snippet_9')
  })

  it('leaves the question empty when no customer message is loaded before it', () => {
    expect(improveAnswerSeed([aiReply()], 'r1')?.question).toBe('')
  })

  it('is null for a reply not in the thread', () => {
    expect(improveAnswerSeed([aiReply()], 'nope')).toBeNull()
  })
})
