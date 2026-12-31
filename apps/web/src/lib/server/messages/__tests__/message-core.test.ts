/**
 * toMessageDTO's block/blockReply projection (Phase C conversational block
 * layer, slice C-1) — mirrors the systemEvent precedent: metadata.block /
 * metadata.blockReply on the stored row project straight onto the DTO's
 * `block` / `blockReply` fields, defaulting to null when absent.
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/server/storage/s3', () => ({
  resignStoredAssetUrl: (src: string) =>
    src.includes('/api/storage/') && !src.includes('read=') ? `${src}?read=live` : src,
  getPublicUrlOrNull: vi.fn(),
}))
import type { ConversationMessage } from '@/lib/server/db'
import { preview, toMessageDTO } from '../message-core'

function message(overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id: 'conversation_msg_1',
    conversationId: 'conversation_1',
    ticketId: null,
    principalId: 'principal_quinn',
    senderType: 'agent',
    content: 'Hi Jane!',
    contentJson: null,
    isInternal: false,
    attachments: null,
    citations: null,
    metadata: null,
    createdAt: new Date('2026-07-10T10:00:00Z'),
    updatedAt: null,
    deletedAt: null,
    deletedByPrincipalId: null,
    ...overrides,
  } as ConversationMessage
}

describe('toMessageDTO — storage read tokens', () => {
  it('mints a current read token on a private storage image in contentJson', () => {
    const dto = toMessageDTO(
      message({
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'image',
              attrs: { src: 'https://old.example.com/api/storage/chat-images/a.png' },
            },
          ],
        },
      }),
      null
    )
    expect(dto.contentJson).toEqual({ type: 'doc', content: [] })
    expect(dto.attachments).toEqual([
      {
        url: 'https://old.example.com/api/storage/chat-images/a.png?read=live',
        name: 'a.png',
        contentType: 'image/png',
        size: 0,
      },
    ])
  })

  it('lifts a stored 500×500 resizableImage onto attachments', () => {
    const dto = toMessageDTO(
      message({
        content: '',
        contentJson: {
          type: 'doc',
          content: [
            {
              type: 'resizableImage',
              attrs: {
                src: 'https://cdn.example.com/wide.png',
                width: 500,
                height: 500,
                'data-keep-ratio': true,
              },
            },
          ],
        },
      }),
      null
    )
    expect(dto.attachments).toEqual([
      {
        url: 'https://cdn.example.com/wide.png',
        name: 'wide.png',
        contentType: 'image/png',
        size: 0,
      },
    ])
    expect(dto.contentJson).toEqual({ type: 'doc', content: [] })
  })
})

describe('toMessageDTO — block/blockReply projection', () => {
  it('projects metadata.block onto the DTO, null when absent', () => {
    expect(toMessageDTO(message(), null).block).toBeNull()

    const blockPayload = {
      v: 1 as const,
      runId: 'workflow_run_1',
      nodeId: 'n1',
      waiting: true,
      kind: 'buttons' as const,
      options: [{ key: 'yes', label: 'Yes' }],
      allowTyping: false,
    }
    const dto = toMessageDTO(message({ metadata: { block: blockPayload } }), null)
    expect(dto.block).toEqual(blockPayload)
  })

  it('projects metadata.blockReply onto the DTO, null when absent', () => {
    expect(toMessageDTO(message(), null).blockReply).toBeNull()

    const blockReply = {
      kind: 'buttons' as const,
      inReplyToMessageId: 'conversation_msg_block1',
      buttonKey: 'yes',
    }
    const dto = toMessageDTO(message({ senderType: 'visitor', metadata: { blockReply } }), null)
    expect(dto.blockReply).toEqual(blockReply)
  })

  it('isAssistant still derives independently of the block payload (same rule as an ordinary message)', () => {
    const blockPayload = {
      v: 1 as const,
      runId: 'workflow_run_1',
      nodeId: 'n1',
      waiting: false,
      kind: 'message' as const,
    }
    const dto = toMessageDTO(
      message({ principalId: 'principal_quinn', metadata: { block: blockPayload } }),
      null,
      'principal_quinn' as ConversationMessage['principalId']
    )
    expect(dto.isAssistant).toBe(true)
    expect(dto.block).toEqual(blockPayload)
  })
})

describe('preview: a teammate mention', () => {
  const ID = 'principal_01m98exay6e8h9qgfsgckp2crm'

  it('reads as @Label, never the directive or its principal id', () => {
    expect(preview(`Thanks [@ id="${ID}" label="Quinn Johnson"], on it`)).toBe(
      'Thanks @Quinn Johnson, on it'
    )
  })

  it('keeps no part of a directive the length limit would cut through', () => {
    const out = preview(`${'a'.repeat(100)} [@ id="${ID}" label="Quinn Johnson"] and more`)
    expect(out).not.toContain('principal_')
    expect(out).not.toContain('[@')
    expect(out).toContain('@Quinn Johnson')
  })

  it('keeps the id out when a typed, unterminated directive comes first', () => {
    const out = preview(`Probe \\[@ id="x" label="foo and [@ id="${ID}" label="Quinn Johnson"] ok`)
    expect(out).not.toContain('principal_')
    expect(out).toContain('@Quinn Johnson')
  })

  it.each([
    ['Sam [@ Ops', 'Sam [@ Ops'],
    ['A [@ id="x', 'A [@ id="x'],
    ['of 601 characters holding a quote', `${'a'.repeat(300)}"${'b'.repeat(300)}`],
  ])('keeps the principal id out for the name %s', (_name, label) => {
    const out = preview(`Thanks [@ id="${ID}" label="${label}"], on it`)
    expect(out).toMatch(/^Thanks @/)
    expect(out).not.toContain('principal_')
    expect(out).not.toContain('[@ id="')
  })

  it('stays fast on a 200k-character crafted email body', () => {
    const started = performance.now()
    preview(`[@ id="x" label="${'" a="'.repeat(40_000)}`)
    expect(performance.now() - started).toBeLessThan(500)
  })
})
