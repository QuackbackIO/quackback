/**
 * Pure unit coverage for resolveBlockReply (Phase C, slice C-1): the canonical
 * echo re-derivation per kind, and every degrade-to-plain-text path (invalid,
 * mismatched kind, stale/second). No DB — sendVisitorMessage does the lookups.
 */
import { describe, it, expect } from 'vitest'
import type { ConversationMessageId } from '@quackback/ids'
import { CSAT_FACES } from '@/lib/shared/db-types'
import {
  emailBlockReply,
  isSurveyTap,
  resolveBlockReply,
  type BlockMessageRef,
} from '../block-reply'

const blockId = 'conversation_msg_block1' as ConversationMessageId

function buttonsBlock(): BlockMessageRef {
  return {
    id: blockId,
    senderType: 'agent',
    metadata: {
      block: {
        v: 1,
        runId: 'workflow_run_1',
        nodeId: 'n1',
        waiting: true,
        kind: 'buttons',
        options: [
          { key: 'yes', label: 'Yes please' },
          { key: 'no', label: 'No thanks' },
        ],
        allowTyping: false,
      },
    },
  }
}

function collectBlock(fieldType: 'text' | 'number' | 'select' | 'date' = 'text'): BlockMessageRef {
  return {
    id: blockId,
    senderType: 'agent',
    metadata: {
      block: {
        v: 1,
        runId: 'workflow_run_1',
        nodeId: 'n1',
        waiting: true,
        kind: 'collect',
        attributeKey: 'email',
        fieldType,
        required: true,
        ...(fieldType === 'select'
          ? {
              options: [
                { id: 'opt_1', label: 'Billing' },
                { id: 'opt_2', label: 'Technical' },
              ],
            }
          : {}),
      },
    },
  }
}

function collectReplyBlock(): BlockMessageRef {
  return {
    id: blockId,
    senderType: 'agent',
    metadata: {
      block: {
        v: 1,
        runId: 'workflow_run_1',
        nodeId: 'n1',
        waiting: true,
        kind: 'collectReply',
        attributeKey: 'feedback',
      },
    },
  }
}

function csatBlock(): BlockMessageRef {
  return {
    id: blockId,
    senderType: 'agent',
    metadata: {
      block: {
        v: 1,
        runId: 'workflow_run_1',
        nodeId: 'n1',
        waiting: true,
        kind: 'csat',
        allowTypingInterrupt: true,
        commentPrompt: 'Add a comment',
      },
    },
  }
}

describe('resolveBlockReply — buttons', () => {
  it('echoes the matching option label, server-derived (never the client label)', () => {
    const resolved = resolveBlockReply(buttonsBlock(), false, {
      kind: 'buttons',
      inReplyToMessageId: blockId,
      buttonKey: 'no',
    })
    expect(resolved).toEqual({
      content: 'No thanks',
      metadata: { blockReply: { kind: 'buttons', inReplyToMessageId: blockId, buttonKey: 'no' } },
    })
  })

  it('degrades when the buttonKey does not match any declared option', () => {
    expect(
      resolveBlockReply(buttonsBlock(), false, {
        kind: 'buttons',
        inReplyToMessageId: blockId,
        buttonKey: 'maybe',
      })
    ).toBeNull()
  })
})

describe('resolveBlockReply — collect', () => {
  it('echoes a text/number/date value as its string form', () => {
    expect(
      resolveBlockReply(collectBlock('text'), false, {
        kind: 'collect',
        inReplyToMessageId: blockId,
        value: 'jane@example.com',
      })
    ).toEqual({
      content: 'jane@example.com',
      metadata: {
        blockReply: { kind: 'collect', inReplyToMessageId: blockId, value: 'jane@example.com' },
      },
    })

    expect(
      resolveBlockReply(collectBlock('number'), false, {
        kind: 'collect',
        inReplyToMessageId: blockId,
        value: 42,
      })
    ).toMatchObject({ content: '42' })
  })

  it('stores a typed number as a number, which is what the attribute accepts', () => {
    expect(
      resolveBlockReply(collectBlock('number'), false, {
        kind: 'collect',
        inReplyToMessageId: blockId,
        value: ' 10 ',
      })
    ).toEqual({
      content: '10',
      metadata: { blockReply: { kind: 'collect', inReplyToMessageId: blockId, value: 10 } },
    })
  })

  it.each([
    ['number', 'ten'],
    ['number', '   '],
    ['number', 'Infinity'],
    ['number', true],
    ['date', 'soon'],
    ['date', 5],
    ['text', '   '],
    ['text', false],
  ] as const)('degrades on a %s answer the attribute would refuse: %s', (fieldType, value) => {
    expect(
      resolveBlockReply(collectBlock(fieldType), false, {
        kind: 'collect',
        inReplyToMessageId: blockId,
        value,
      })
    ).toBeNull()
  })

  it('echoes a select value as its matching option label', () => {
    const resolved = resolveBlockReply(collectBlock('select'), false, {
      kind: 'collect',
      inReplyToMessageId: blockId,
      value: 'opt_2',
    })
    expect(resolved).toMatchObject({ content: 'Technical' })
  })

  it('degrades on an unknown select option or an empty value', () => {
    expect(
      resolveBlockReply(collectBlock('select'), false, {
        kind: 'collect',
        inReplyToMessageId: blockId,
        value: 'opt_bogus',
      })
    ).toBeNull()
    expect(
      resolveBlockReply(collectBlock('text'), false, {
        kind: 'collect',
        inReplyToMessageId: blockId,
        value: '',
      })
    ).toBeNull()
  })
})

describe('resolveBlockReply — collectReply', () => {
  it('echoes the trimmed free-text value verbatim', () => {
    expect(
      resolveBlockReply(collectReplyBlock(), false, {
        kind: 'collectReply',
        inReplyToMessageId: blockId,
        value: '  Loved the new dashboard!  ',
      })
    ).toEqual({
      content: 'Loved the new dashboard!',
      metadata: {
        blockReply: {
          kind: 'collectReply',
          inReplyToMessageId: blockId,
          value: 'Loved the new dashboard!',
        },
      },
    })
  })

  it('degrades on a blank reply', () => {
    expect(
      resolveBlockReply(collectReplyBlock(), false, {
        kind: 'collectReply',
        inReplyToMessageId: blockId,
        value: '   ',
      })
    ).toBeNull()
  })
})

describe('resolveBlockReply — csat', () => {
  it('echoes the matching face + optional comment, low-to-high row', () => {
    expect(
      resolveBlockReply(csatBlock(), false, {
        kind: 'csat',
        inReplyToMessageId: blockId,
        rating: 5,
        comment: 'Fantastic support!',
      })
    ).toEqual({
      content: '😄\nFantastic support!',
      metadata: {
        blockReply: {
          kind: 'csat',
          inReplyToMessageId: blockId,
          rating: 5,
          comment: 'Fantastic support!',
        },
      },
    })

    expect(
      resolveBlockReply(csatBlock(), false, {
        kind: 'csat',
        inReplyToMessageId: blockId,
        rating: 1,
      })
    ).toEqual({
      content: '😞',
      metadata: { blockReply: { kind: 'csat', inReplyToMessageId: blockId, rating: 1 } },
    })
  })

  it('degrades on an out-of-range or non-integer rating', () => {
    expect(
      resolveBlockReply(csatBlock(), false, {
        kind: 'csat',
        inReplyToMessageId: blockId,
        rating: 0,
      })
    ).toBeNull()
    expect(
      resolveBlockReply(csatBlock(), false, {
        kind: 'csat',
        inReplyToMessageId: blockId,
        rating: 6,
      })
    ).toBeNull()
  })
})

describe('resolveBlockReply — degrade to plain text (invalid / stale / second)', () => {
  it('degrades when the referenced message does not exist', () => {
    expect(
      resolveBlockReply(null, false, {
        kind: 'buttons',
        inReplyToMessageId: blockId,
        buttonKey: 'yes',
      })
    ).toBeNull()
  })

  it('degrades when the referenced message is not agent-authored (a visitor/system message id)', () => {
    const notAgent: BlockMessageRef = { ...buttonsBlock(), senderType: 'visitor' }
    expect(
      resolveBlockReply(notAgent, false, {
        kind: 'buttons',
        inReplyToMessageId: blockId,
        buttonKey: 'yes',
      })
    ).toBeNull()
  })

  it('degrades when the referenced message carries no block payload at all (an ordinary agent reply)', () => {
    const ordinary: BlockMessageRef = { id: blockId, senderType: 'agent', metadata: null }
    expect(
      resolveBlockReply(ordinary, false, {
        kind: 'buttons',
        inReplyToMessageId: blockId,
        buttonKey: 'yes',
      })
    ).toBeNull()
  })

  it('degrades when the reply kind does not match the block kind (a csat reply to a buttons block)', () => {
    expect(
      resolveBlockReply(buttonsBlock(), false, {
        kind: 'csat',
        inReplyToMessageId: blockId,
        rating: 5,
      })
    ).toBeNull()
  })

  it('degrades when the block has already been answered (stale / second reply)', () => {
    expect(
      resolveBlockReply(buttonsBlock(), true, {
        kind: 'buttons',
        inReplyToMessageId: blockId,
        buttonKey: 'yes',
      })
    ).toBeNull()
  })
})

describe('a rating receipt only covers the face itself', () => {
  const tap = { kind: 'csat', inReplyToMessageId: blockId, rating: 2 } as const
  const content = CSAT_FACES[1]

  it('accepts the face or server-derived text', () => {
    expect(isSurveyTap(tap, { content })).toBe(true)
    expect(isSurveyTap(tap, { content: '', attachments: [], contentJson: null })).toBe(true)
  })

  it('preserves other messages and files', () => {
    expect(isSurveyTap(tap, { content: 'Where is my refund?' })).toBe(false)
    expect(isSurveyTap(tap, { content: CSAT_FACES[4] })).toBe(false)
    expect(isSurveyTap(tap, { content, attachments: [{ name: 'receipt.pdf' }] })).toBe(false)
    expect(isSurveyTap(tap, { content, contentJson: { type: 'doc' } })).toBe(false)
    expect(isSurveyTap({ ...tap, comment: 'Still waiting' }, { content })).toBe(false)
    expect(
      isSurveyTap(
        { kind: 'buttons', inReplyToMessageId: blockId, buttonKey: 'billing' },
        { content }
      )
    ).toBe(false)
  })
})

describe('an email answer to a waiting question', () => {
  function answer(message: BlockMessageRef, text: string) {
    const input = emailBlockReply(message, text)
    return input && resolveBlockReply(message, false, input)?.metadata.blockReply
  }

  it('uses the label the customer saw and saves its key or id', () => {
    expect(answer(buttonsBlock(), '  “YES please!” ')).toMatchObject({ buttonKey: 'yes' })
    expect(answer(collectBlock('select'), '  (BILLING). ')).toMatchObject({ value: 'opt_1' })
  })
  it('keeps ambiguous labels, prefixes, keys and ratings as ordinary mail', () => {
    const message = buttonsBlock()
    const block = message.metadata?.block
    if (block?.kind === 'buttons') block.options.push({ key: 'again', label: 'Yes please!' })
    expect(answer(message, 'yes please')).toBeNull()
    expect(answer(buttonsBlock(), 'Yes')).toBeNull()
    expect(answer(collectBlock('select'), 'opt_1')).toBeNull()
    expect(answer(csatBlock(), '5')).toBeNull()
  })
  it('leaves type conversion and rejection to the block validator', () => {
    expect(answer(collectReplyBlock(), 'A\nB')).toMatchObject({ value: 'A\nB' })
    expect(answer(collectBlock(), ' a value ')).toMatchObject({ value: 'a value' })
    expect(answer(collectBlock('number'), '42')).toMatchObject({ value: 42 })
    expect(answer(collectBlock('number'), '42 seats')).toBeFalsy()
    expect(answer(collectBlock('date'), '2026-08-12')).toMatchObject({ value: '2026-08-12' })
    expect(answer(collectBlock('date'), 'later')).toBeFalsy()
  })
})
